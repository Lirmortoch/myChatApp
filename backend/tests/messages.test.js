import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, before, after, afterEach } from 'node:test';

import postgreSql from '../db.js';
import { cookie, createSession, createUserWithSession, trackUploads } from './utils/helpers.js';
import seed from './utils/seed.js';
import { createSocketTools, silence, waitFor } from './utils/socketClient.js';
import { startTestServer } from './utils/testServer.js';

const url = (path = '') => `/api/marazam/messages${path}`;
const NOT_A_MEMBER = 'Access denied: You are not a member of this chat';
const UNKNOWN_UUID = '018f0000-0000-7000-8000-000000000000';

describe('messages', () => {
  let server;
  let api;
  let ivan;
  let anna;
  let ivanSession;
  let annaSession;
  let privateChat;
  let seededMessages; // [ivan → anna, anna → ivan, ivan → группа]
  let outsider;

  const uploads = trackUploads();
  const sockets = createSocketTools(() => server);
  const as = (session) => cookie(session);

  // Свежий чат ivan (owner) + anna (user), чтобы тесты на изменение не зависели друг от друга
  const freshChat = async (name) => {
    const response = await api
      .post('/api/marazam/chats')
      .set(...as(ivanSession))
      .send({ type: 'public-group', name })
      .expect(201);
    const chat = response.body.chat;
    await postgreSql`
      INSERT INTO chat.chats_members (chat_id, user_id)
      SELECT id, ${anna.id} FROM chat.chats WHERE public_id = ${chat.chat_public_id}
    `;
    return chat.chat_public_id;
  };
  const send = (session, chatId, message) =>
    api.post(url(`/chat/${chatId}`)).set(...as(session)).send({ message });
  // Не async: возвращает сам запрос supertest, чтобы работали .expect() и await
  const sendFile = (session, chatId, text, ...names) => {
    const request = api.post(url(`/chat/${chatId}`)).set(...as(session));
    if (text !== undefined) request.field('message', text);
    names.forEach((name) => request.attach('files', Buffer.from(`content of ${name}`), name));
    return request;
  };
  const messageInDb = async (message_id) => {
    const [row] = await postgreSql`SELECT message, edited_at FROM chat.messages WHERE public_id = ${message_id}`;
    return row && { ...row };
  };

  before(async () => {
    const data = await seed();
    [ivan, anna] = data.users;
    [privateChat] = data.chats;
    seededMessages = data.messages;
    ivanSession = data.session.identifier;
    annaSession = await createSession(anna.id);
    outsider = await createUserWithSession('msg_outsider');

    server = await startTestServer();
    api = server.api;
  });

  afterEach(() => sockets.disconnectAll());

  after(async () => {
    await server.close();
    await postgreSql.end();
    uploads.cleanup();
  });

  describe('GET /messages', () => {
    test('owner gets public ids; regular users get 403', async () => {
      const response = await api.get(url()).set(...as(ivanSession)).expect(200);
      assert.strictEqual(response.body.length, seededMessages.length);

      await api.get(url()).set(...as(annaSession)).expect(403);
    });
  });

  describe('GET /messages/:public_id', () => {
    test('a chat member gets the message in the client format', async () => {
      const response = await api.get(url(`/${seededMessages[0].public_id}`)).set(...as(annaSession)).expect(200);

      assert.deepStrictEqual(
        {
          message_id: response.body.message_id,
          chat_id: response.body.chat_id,
          message: response.body.message,
          sender_id: response.body.sender_id,
          sender_name: response.body.sender_name,
          attachments: response.body.attachments,
          edited_at: response.body.edited_at,
        },
        {
          message_id: seededMessages[0].public_id,
          chat_id: privateChat.public_id,
          message: 'Привет, Анна!',
          sender_id: ivan.public_id,
          sender_name: 'Иван',
          attachments: [],
          edited_at: null,
        },
      );
      assert.strictEqual(response.body.id, undefined);
    });

    test('non-members get 404, so do unknown ids; a malformed id gets 400', async () => {
      const byOutsider = await api.get(url(`/${seededMessages[0].public_id}`)).set(...as(outsider.session)).expect(404);
      assert.strictEqual(byOutsider.body.message, 'Message not found');

      await api.get(url(`/${UNKNOWN_UUID}`)).set(...as(ivanSession)).expect(404);
      await api.get(url('/abc')).set(...as(ivanSession)).expect(400);
      await api.get(url(`/${seededMessages[0].public_id}`)).expect(401);
    });

    test('a message hidden by a user is not shown to them, but still shown to others', async () => {
      const chatId = await freshChat('Hidden');
      const { body: message } = await send(ivanSession, chatId, 'secret').expect(201);
      await postgreSql`
        INSERT INTO chat.messages_hidden (message_id, user_id)
        SELECT id, ${anna.id} FROM chat.messages WHERE public_id = ${message.message_id}
      `;

      await api.get(url(`/${message.message_id}`)).set(...as(annaSession)).expect(404);
      await api.get(url(`/${message.message_id}`)).set(...as(ivanSession)).expect(200);
      const history = await api.get(url(`/chat/${chatId}`)).set(...as(annaSession)).expect(200);
      assert.deepStrictEqual(history.body, { messages: [], has_more: false, next_cursor: null });
    });
  });

  describe('GET /messages/chat/:chat_public_id', () => {
    test('the history of this chat only, oldest first', async () => {
      const response = await api.get(url(`/chat/${privateChat.public_id}`)).set(...as(ivanSession)).expect(200);

      assert.deepStrictEqual(response.body.messages.map((message) => message.message), ['Привет, Анна!', 'Привет, Иван! Как дела?']);
      assert.ok(response.body.messages.every((message) => message.chat_id === privateChat.public_id));
      assert.strictEqual(response.body.has_more, false);
      assert.strictEqual(response.body.next_cursor, null);
    });

    test('opening the chat marks it as read', async () => {
      const peer = await createUserWithSession('msg_read_peer');
      const created = await api
        .post('/api/marazam/chats')
        .set(...as(peer.session))
        .send({ type: 'private-chat', recipient_public_id: ivan.public_id })
        .expect(201);
      const chatId = created.body.chat.chat_public_id;
      await send(peer.session, chatId, 'are you there?').expect(201);

      const unread = async () =>
        (await api.get(`/api/marazam/chats/user/${ivan.public_id}`).set(...as(ivanSession)).expect(200)).body
          .find((chat) => chat.chat_public_id === chatId).unread_count;

      assert.strictEqual(await unread(), 1);
      await api.get(url(`/chat/${chatId}`)).set(...as(ivanSession)).expect(200);
      assert.strictEqual(await unread(), 0);
    });

    test('a non-member gets 403 (also for an unknown chat); a malformed id gets 400', async () => {
      const byOutsider = await api.get(url(`/chat/${privateChat.public_id}`)).set(...as(outsider.session)).expect(403);
      assert.strictEqual(byOutsider.body.message, NOT_A_MEMBER);

      await api.get(url(`/chat/${UNKNOWN_UUID}`)).set(...as(ivanSession)).expect(403);
      await api.get(url('/chat/abc')).set(...as(ivanSession)).expect(400);
    });
  });

  describe('history pagination (?limit=&before=)', () => {
    let bigChat; // 120 сообщений, вставленных одним запросом: у всех одинаковое created_at
    const history = (query = '', session = ivanSession, chatId = bigChat) =>
      api.get(url(`/chat/${chatId}${query}`)).set(...as(session));
    const texts = (response) => response.body.messages.map((message) => message.message);
    const insertMessages = (chatId, prefix, count) =>
      postgreSql`
        INSERT INTO chat.messages (chat_id, sender_id, message)
        SELECT c.id, ${ivan.id}, ${prefix} || gs
        FROM chat.chats c, generate_series(1, ${count}::int) AS gs
        WHERE c.public_id = ${chatId}
        ORDER BY gs
      `;

    before(async () => {
      bigChat = await freshChat('Big history');
      await insertMessages(bigChat, 'm', 120);
    });

    test('by default: the latest 50, oldest first, with a cursor to the older ones', async () => {
      const response = await history().expect(200);

      assert.strictEqual(response.body.messages.length, 50);
      assert.strictEqual(texts(response)[0], 'm71');
      assert.strictEqual(texts(response)[49], 'm120');
      assert.strictEqual(response.body.has_more, true);
      assert.strictEqual(response.body.next_cursor, response.body.messages[0].message_id);
    });

    test('following next_cursor walks the whole history without gaps or duplicates', async () => {
      const collected = [];
      const sizes = [];
      let query = '';

      for (let guard = 0; guard < 10; guard += 1) {
        const response = await history(query).expect(200);
        collected.unshift(...texts(response));
        sizes.push(response.body.messages.length);

        if (!response.body.has_more) break;
        query = `?before=${response.body.next_cursor}`;
      }

      assert.deepStrictEqual(sizes, [50, 50, 20]);
      assert.deepStrictEqual(collected, Array.from({ length: 120 }, (_, index) => `m${index + 1}`));
    });

    test('limit is respected, from 1 to 100', async () => {
      assert.deepStrictEqual(texts(await history('?limit=3').expect(200)), ['m118', 'm119', 'm120']);
      assert.strictEqual((await history('?limit=100').expect(200)).body.messages.length, 100);
      assert.strictEqual((await history('?limit=1').expect(200)).body.messages.length, 1);
    });

    test('exactly limit messages left means there is nothing more', async () => {
      const chatId = await freshChat('Exact page');
      await insertMessages(chatId, 'e', 10);

      const response = await history('?limit=10', ivanSession, chatId).expect(200);

      assert.strictEqual(response.body.messages.length, 10);
      assert.strictEqual(response.body.has_more, false);
      assert.strictEqual(response.body.next_cursor, null);
    });

    test('an empty chat', async () => {
      const chatId = await freshChat('Empty history');

      const response = await history('', ivanSession, chatId).expect(200);

      assert.deepStrictEqual(response.body, { messages: [], has_more: false, next_cursor: null });
    });

    test('invalid parameters get 400', async () => {
      for (const query of ['?limit=0', '?limit=101', '?limit=-5', '?limit=abc', '?limit=2.5', '?offset=10', '?before=abc']) {
        const response = await history(query).expect(400);

        assert.strictEqual(response.body.message, 'Validation error', query);
      }
    });

    test('an unknown cursor, or a message from another chat, gets 404', async () => {
      const unknown = await history(`?before=${UNKNOWN_UUID}`).expect(404);
      assert.strictEqual(unknown.body.message, 'Message not found');

      await history(`?before=${seededMessages[0].public_id}`).expect(404);
    });

    test('hidden messages are skipped and do not eat into the limit', async () => {
      const chatId = await freshChat('Hidden pages');
      await insertMessages(chatId, 'h', 5);
      await postgreSql`
        INSERT INTO chat.messages_hidden (message_id, user_id)
        SELECT m.id, ${anna.id} FROM chat.messages m
        JOIN chat.chats c ON c.id = m.chat_id
        WHERE c.public_id = ${chatId} AND m.message IN ('h2', 'h4')
      `;

      const forAnna = await history('?limit=3', annaSession, chatId).expect(200);
      assert.deepStrictEqual(texts(forAnna), ['h1', 'h3', 'h5']);
      assert.strictEqual(forAnna.body.has_more, false);

      const forIvan = await history('?limit=3', ivanSession, chatId).expect(200);
      assert.deepStrictEqual(texts(forIvan), ['h3', 'h4', 'h5']);
      assert.strictEqual(forIvan.body.has_more, true);
    });

    test('only opening the chat marks it as read, scrolling up does not', async () => {
      const peer = await createUserWithSession('history_peer');
      const created = await api
        .post('/api/marazam/chats')
        .set(...as(peer.session))
        .send({ type: 'private-chat', recipient_public_id: ivan.public_id })
        .expect(201);
      const chatId = created.body.chat.chat_public_id;
      let lastId;
      for (const text of ['one', 'two', 'three']) lastId = (await send(peer.session, chatId, text).expect(201)).body.message_id;

      const unread = async () =>
        (await api.get(`/api/marazam/chats/user/${ivan.public_id}`).set(...as(ivanSession)).expect(200)).body
          .find((chat) => chat.chat_public_id === chatId).unread_count;

      const older = await history(`?before=${lastId}`, ivanSession, chatId).expect(200);
      assert.deepStrictEqual(texts(older), ['one', 'two']);
      assert.strictEqual(await unread(), 3);

      await history('', ivanSession, chatId).expect(200);
      assert.strictEqual(await unread(), 0);
    });

    test('non-members get 403, with or without a cursor', async () => {
      await history('', outsider.session).expect(403);
      await history(`?before=${seededMessages[0].public_id}`, outsider.session, privateChat.public_id).expect(403);
    });
  });

  describe('POST /messages/chat/:chat_public_id', () => {
    test('201 with the message; room members get it over the socket, outsiders do not', async () => {
      const chatId = await freshChat('Live');
      const ivanSocket = await sockets.login(ivanSession);
      const annaSocket = await sockets.login(annaSession);
      const outsiderSocket = await sockets.login(outsider.session);

      const ownCopy = waitFor(ivanSocket, 'message_received');
      const received = waitFor(annaSocket, 'message_received');
      const quiet = silence(outsiderSocket, 'message_received');
      const response = await send(ivanSession, chatId, 'hello everyone').expect(201);

      assert.strictEqual(response.body.message, 'hello everyone');
      assert.strictEqual(response.body.chat_id, chatId);
      assert.strictEqual(response.body.sender_id, ivan.public_id);
      assert.strictEqual(response.body.sender_name, 'Иван');
      assert.deepStrictEqual(response.body.attachments, []);
      assert.strictEqual(response.body.id, undefined);
      assert.deepStrictEqual(await received, response.body);
      assert.deepStrictEqual(await ownCopy, response.body);
      await quiet;

      assert.strictEqual((await messageInDb(response.body.message_id)).message, 'hello everyone');
    });

    test('text with files (multipart): attachments are stored and returned', async () => {
      const chatId = await freshChat('Files');

      const response = await sendFile(annaSession, chatId, 'see attached', 'one.txt', 'two.txt').expect(201);

      assert.strictEqual(response.body.message, 'see attached');
      assert.deepStrictEqual(response.body.attachments.map((file) => file.name), ['one.txt', 'two.txt']);
      assert.ok(response.body.attachments.every((file) => file.type === 'text/plain'));
      for (const file of response.body.attachments) {
        assert.match(file.url, /^\/uploads\/additionals\/files-\d+-\d+\.txt$/);
        assert.ok(fs.existsSync(path.join(process.cwd(), file.url)), `${file.url} exists`);
      }
    });

    test('files alone are enough (empty text)', async () => {
      const chatId = await freshChat('Files only');

      const response = await sendFile(ivanSession, chatId, '', 'only.txt').expect(201);

      assert.strictEqual(response.body.message, '');
      assert.strictEqual(response.body.attachments.length, 1);
    });

    test('empty or blank messages without files get 400', async () => {
      const chatId = await freshChat('Empty');

      for (const message of ['', '   ']) {
        const response = await send(ivanSession, chatId, message).expect(400);
        assert.strictEqual(response.body.message, 'Add text or files to messages');
      }
      await api.post(url(`/chat/${chatId}`)).set(...as(ivanSession)).send({}).expect(400);
      await send(ivanSession, chatId, 123).expect(400);
    });

    test('attachments can only be real uploads, not links from the body', async () => {
      const chatId = await freshChat('No links');

      for (const field of ['additionals', 'chat_id', 'sender_id']) {
        const response = await api
          .post(url(`/chat/${chatId}`))
          .set(...as(ivanSession))
          .send({ message: 'x', [field]: [{ file_url: 'http://evil.example/x.png' }] })
          .expect(400);

        assert.strictEqual(response.body.message, `Invalid field: ${field}`);
      }
    });

    test('a non-member gets 403 and anonymous gets 401, with no file left on disk', async () => {
      const chatId = await freshChat('Private');
      const filesBefore = uploads.added().length;

      const response = await sendFile(outsider.session, chatId, 'let me in', 'sneaky.txt').expect(403);
      assert.strictEqual(response.body.message, NOT_A_MEMBER);

      await api.post(url(`/chat/${chatId}`)).field('message', 'x').attach('files', Buffer.from('x'), 'a.txt').expect(401);

      assert.strictEqual(uploads.added().length, filesBefore);
    });

    test('a restricted member cannot write', async () => {
      const chatId = await freshChat('Restricted');
      await postgreSql`
        UPDATE chat.chats_members SET restricted = true
        WHERE user_id = ${anna.id} AND chat_id = (SELECT id FROM chat.chats WHERE public_id = ${chatId})
      `;

      await send(annaSession, chatId, 'muted').expect(403);
    });
  });

  describe('PUT /messages/:message_public_id', () => {
    const put = (session, id) => api.put(url(`/${id}`)).set(...as(session));

    test('the author edits the text; the room gets "message_edited"', async () => {
      const chatId = await freshChat('Edit');
      const { body: message } = await send(ivanSession, chatId, 'typo').expect(201);
      const annaSocket = await sockets.login(annaSession);

      const edited = waitFor(annaSocket, 'message_edited');
      const response = await put(ivanSession, message.message_id).send({ message: 'fixed' }).expect(200);

      assert.strictEqual(response.body.message, 'fixed');
      assert.ok(response.body.edited_at, 'edited_at is set');
      assert.deepStrictEqual(await edited, response.body);
      assert.strictEqual((await messageInDb(message.message_id)).message, 'fixed');
    });

    test('files alone are added to the message; the text stays', async () => {
      const chatId = await freshChat('Edit files');
      const { body: message } = await sendFile(ivanSession, chatId, 'with one file', 'first.txt').expect(201);

      const response = await put(ivanSession, message.message_id).attach('files', Buffer.from('more'), 'second.txt');

      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.body.message, 'with one file');
      assert.deepStrictEqual(response.body.attachments.map((file) => file.name), ['first.txt', 'second.txt']);
    });

    test('removing all content gets 400 and the message is unchanged', async () => {
      const chatId = await freshChat('Edit empty');
      const { body: message } = await send(ivanSession, chatId, 'keep me').expect(201);

      const response = await put(ivanSession, message.message_id).send({ message: '' }).expect(400);

      assert.strictEqual(response.body.message, 'Add text or files to messages');
      const row = await messageInDb(message.message_id);
      assert.deepStrictEqual({ message: row.message, edited_at: row.edited_at }, { message: 'keep me', edited_at: null });
    });

    test('someone else’s message and non-members get 403; unknown 404; malformed 400; empty body 400', async () => {
      const chatId = await freshChat('Edit access');
      const { body: message } = await send(ivanSession, chatId, 'mine').expect(201);

      const byMember = await put(annaSession, message.message_id).send({ message: 'hacked' }).expect(403);
      assert.strictEqual(byMember.body.message, 'Access denied');
      await put(outsider.session, message.message_id).send({ message: 'hacked' }).expect(403);
      await put(ivanSession, UNKNOWN_UUID).send({ message: 'x' }).expect(404);
      await put(ivanSession, 'abc').send({ message: 'x' }).expect(400);
      await put(ivanSession, message.message_id).send({}).expect(400);
      await put(ivanSession, message.message_id).send({ chat_id: 'x' }).expect(400);

      assert.strictEqual((await messageInDb(message.message_id)).message, 'mine');
    });

    test('an author who is no longer in the chat cannot edit', async () => {
      const chatId = await freshChat('Edit left');
      const { body: message } = await send(annaSession, chatId, 'before leaving').expect(201);
      await api.delete(`/api/marazam/chats/membership/chat/${chatId}`).set(...as(annaSession)).expect(200);

      await put(annaSession, message.message_id).send({ message: 'after leaving' }).expect(403);
    });
  });

  describe('DELETE /messages/message/:message_public_id', () => {
    const remove = (session, id) => api.delete(url(`/message/${id}`)).set(...as(session));

    test('the author deletes the message with its attachments; the room gets "message_deleted"', async () => {
      const chatId = await freshChat('Delete');
      const { body: message } = await sendFile(ivanSession, chatId, 'bye', 'gone.txt').expect(201);
      const { body: kept } = await send(ivanSession, chatId, 'stays').expect(201);
      const annaSocket = await sockets.login(annaSession);

      const deleted = waitFor(annaSocket, 'message_deleted');
      const response = await remove(ivanSession, message.message_id).expect(200);

      assert.deepStrictEqual(response.body, { message_id: message.message_id, chat_id: chatId });
      assert.deepStrictEqual(await deleted, response.body);
      assert.strictEqual(await messageInDb(message.message_id), undefined);
      assert.strictEqual((await postgreSql`SELECT 1 FROM chat.additionals WHERE file_name = 'gone.txt'`).length, 0);
      assert.ok(await messageInDb(kept.message_id), 'other messages are untouched');
    });

    test('someone else’s message, non-members and unknown ids are rejected', async () => {
      const chatId = await freshChat('Delete access');
      const { body: message } = await send(ivanSession, chatId, 'mine').expect(201);

      const byMember = await remove(annaSession, message.message_id).expect(403);
      assert.strictEqual(byMember.body.message, 'Access denied');
      await remove(outsider.session, message.message_id).expect(403);
      await remove(ivanSession, UNKNOWN_UUID).expect(404);
      await remove(ivanSession, 'abc').expect(400);
      await api.delete(url(`/message/${message.message_id}`)).expect(401);

      assert.ok(await messageInDb(message.message_id));
    });
  });
});

import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import { describe, test, before, after, afterEach } from 'node:test';

import postgreSql from '../db.js';
import { createSession, createUser } from './utils/helpers.js';
import seed from './utils/seed.js';
import { createSocketTools, emitAck, silence, waitFor } from './utils/socketClient.js';
import { startTestServer } from './utils/testServer.js';

describe('websocket', () => {
  let server;
  let ivan; // owner, участник обоих чатов
  let anna; // user, участник обоих чатов
  let outsider; // не состоит ни в одном чате
  let sessions; // identifier по имени
  let privateChat;
  let groupChat;

  const { connect, login, disconnectAll } = createSocketTools(() => server);

  before(async () => {
    const data = await seed();

    [ivan, anna] = data.users;
    [privateChat, groupChat] = data.chats;
    outsider = await createUser('socket_outsider');

    sessions = {
      ivan: data.session.identifier,
      anna: await createSession(anna.id),
      outsider: await createSession(outsider.id),
    };

    server = await startTestServer();
  });

  afterEach(disconnectAll);

  after(async () => {
    await server.close();
    await postgreSql.end();
  });

  describe('connection', () => {
    test('valid session connects', async () => {
      const socket = await connect(sessions.ivan);

      assert.strictEqual(socket.connected, true);
    });

    const rejected = [
      ['no cookie', () => undefined, 'Authentication error: No cookies found'],
      ['unknown session', () => randomUUID(), 'Authentication error: Session invalid'],
      ['malformed identifier', () => 'not-a-uuid', 'Authentication error: Session invalid'],
    ];
    for (const [name, getIdentifier, message] of rejected) {
      test(`rejects: ${name}`, async () => {
        await assert.rejects(connect(getIdentifier()), (err) => {
          assert.strictEqual(err.message, message);
          assert.strictEqual(err.data.type, 'auth-error');
          return true;
        });
      });
    }

    test('rejects: expired session', async () => {
      const expired = await createSession(ivan.id, '-1 hour');

      await assert.rejects(connect(expired), (err) => {
        assert.strictEqual(err.message, 'Authentication error: Session expired');
        return true;
      });
    });

    test('rejects: restricted and deleted users', async () => {
      for (const options of [{ restricted: true }, { deleted: true }]) {
        const user = await createUser(`blocked_${Object.keys(options)[0]}`, options);
        const identifier = await createSession(user.id);

        await assert.rejects(connect(identifier), (err) => {
          assert.strictEqual(err.message, 'Authentication error: Account suspended');
          return true;
        });
      }
    });
  });

  describe('setup_user', () => {
    test('joins the personal room and the rooms of all own chats (named by public_id)', async () => {
      const socket = await connect(sessions.ivan);

      assert.deepStrictEqual(await emitAck(socket, 'setup_user'), { ok: true, chats: 2 });

      // Так же, как это делают контроллеры: комната чата и личная комната — по public_id
      const chatEvent = waitFor(socket, 'message_received');
      const personalEvent = waitFor(socket, 'added_to_chat');
      server.io.to(privateChat.public_id).emit('message_received', { text: 'hi' });
      server.io.to(ivan.public_id).emit('added_to_chat', { chat: 1 });

      assert.deepStrictEqual(await chatEvent, { text: 'hi' });
      assert.deepStrictEqual(await personalEvent, { chat: 1 });
    });

    test('the personal room is joined on connect, before setup_user', async () => {
      const socket = await connect(sessions.ivan);

      const personal = waitFor(socket, 'added_to_chat');
      server.io.to(ivan.public_id).emit('added_to_chat', { chat: 2 });

      assert.deepStrictEqual(await personal, { chat: 2 });
    });

    test('does not join other people’s chats', async () => {
      const outsiderSocket = await connect(sessions.outsider);
      const memberSocket = await login(sessions.anna);

      assert.deepStrictEqual(await emitAck(outsiderSocket, 'setup_user'), { ok: true, chats: 0 });

      const delivered = waitFor(memberSocket, 'message_received');
      const quiet = silence(outsiderSocket, 'message_received');
      server.io.to(privateChat.public_id).emit('message_received', { text: 'secret' });

      await delivered;
      await quiet;
    });

    test('does not join chats the user was removed from', async () => {
      const removed = await createUser('socket_removed');
      await postgreSql`
        INSERT INTO chat.chats_members (chat_id, user_id, deleted)
        VALUES (${groupChat.id}, ${removed.id}, true)
      `;
      const socket = await connect(await createSession(removed.id));

      assert.deepStrictEqual(await emitAck(socket, 'setup_user'), { ok: true, chats: 0 });
    });

    test('announces "online" to others, but not to the sender', async () => {
      const watcher = await connect(sessions.anna);
      const socket = await connect(sessions.ivan);

      const announced = waitFor(watcher, 'user_status_changed', (payload) => payload.user_id === ivan.public_id);
      const quiet = silence(socket, 'user_status_changed', (payload) => payload.user_id === ivan.public_id);
      await emitAck(socket, 'setup_user');

      assert.deepStrictEqual(await announced, { user_id: ivan.public_id, status: 'online' });
      await quiet;
    });
  });

  describe('join_chat / leave_chat', () => {
    test('a member can join a chat by its public_id', async () => {
      const socket = await connect(sessions.anna);

      assert.deepStrictEqual(await emitAck(socket, 'join_chat', groupChat.public_id), { ok: true });

      const delivered = waitFor(socket, 'message_received');
      server.io.to(groupChat.public_id).emit('message_received', { text: 'group' });
      assert.deepStrictEqual(await delivered, { text: 'group' });
    });

    test('a non-member is denied', async () => {
      const socket = await connect(sessions.outsider);

      const result = await emitAck(socket, 'join_chat', privateChat.public_id);
      assert.deepStrictEqual(result, {
        ok: false,
        status: 403,
        message: 'You do not have access to this chat',
      });

      const quiet = silence(socket, 'message_received');
      server.io.to(privateChat.public_id).emit('message_received', { text: 'secret' });
      await quiet;
    });

    test('anything but a uuid string gets 400 — including internal numeric ids', async () => {
      const socket = await connect(sessions.anna);

      for (const badId of [privateChat.id, 'abc', '1', undefined, null, {}]) {
        const result = await emitAck(socket, 'join_chat', badId);

        assert.strictEqual(result.ok, false);
        assert.strictEqual(result.status, 400);
      }
    });

    test('an unknown but well-formed uuid is just "no access"', async () => {
      const socket = await connect(sessions.anna);

      const result = await emitAck(socket, 'join_chat', randomUUID());

      assert.strictEqual(result.status, 403);
    });

    test('without ack the error arrives as an "error" event', async () => {
      const socket = await connect(sessions.outsider);

      const failure = waitFor(socket, 'error');
      socket.emit('join_chat', privateChat.public_id);

      assert.deepStrictEqual(await failure, {
        status: 403,
        message: 'You do not have access to this chat',
      });
    });

    test('leave_chat stops delivery', async () => {
      const socket = await login(sessions.anna);
      const control = await login(sessions.ivan);

      await emitAck(socket, 'leave_chat', privateChat.public_id);

      const delivered = waitFor(control, 'message_received');
      const quiet = silence(socket, 'message_received');
      server.io.to(privateChat.public_id).emit('message_received', { text: 'after leave' });

      await delivered;
      await quiet;
    });
  });

  describe('events relayed to a chat', () => {
    test('typing reaches other members with the sender’s info, not the sender', async () => {
      const sender = await login(sessions.ivan);
      const receiver = await login(sessions.anna);

      const typing = waitFor(receiver, 'typing');
      const quiet = silence(sender, 'typing');
      sender.emit('chat_typing', privateChat.public_id);

      assert.deepStrictEqual(await typing, {
        chat_id: privateChat.public_id,
        user_name: 'Иван',
        user_id: ivan.public_id,
      });
      await quiet;
    });

    test('stop-typing carries who stopped', async () => {
      const sender = await login(sessions.ivan);
      const receiver = await login(sessions.anna);

      const stopped = waitFor(receiver, 'stop-typing');
      sender.emit('chat_stop-typing', privateChat.public_id);

      assert.deepStrictEqual(await stopped, { chat_id: privateChat.public_id, user_id: ivan.public_id });
    });

    test('new_message is gone: messages reach the room only through the REST API', async () => {
      const sender = await login(sessions.ivan);
      const receiver = await login(sessions.anna);

      const quiet = silence(receiver, 'message_received');
      sender.emit('new_message', { chat_id: groupChat.public_id, newMessage: { text: 'spoofed' } });
      await quiet;
    });

    test('message_read tells others who read up to which message', async () => {
      const reader = await login(sessions.anna);
      const watcher = await login(sessions.ivan);

      const read = waitFor(watcher, 'user_read_messages');
      reader.emit('message_read', { chat_id: privateChat.public_id, message_id: 'msg-1' });

      assert.deepStrictEqual(await read, {
        chat_id: privateChat.public_id,
        user_id: anna.public_id,
        last_read_message_id: 'msg-1',
      });
    });

    test('non-members cannot inject events into someone else’s chat', async () => {
      const intruder = await login(sessions.outsider);
      const member = await login(sessions.anna);

      const quiet = Promise.all([silence(member, 'typing'), silence(member, 'user_read_messages')]);
      intruder.emit('chat_typing', privateChat.public_id);
      intruder.emit('message_read', { chat_id: privateChat.public_id, message_id: 'x' });
      await quiet;

      // контроль: канал рабочий — легитимное событие доходит
      const sender = await login(sessions.ivan);
      const delivered = waitFor(member, 'typing');
      sender.emit('chat_typing', privateChat.public_id);
      await delivered;
    });

    test('malformed payloads do not break the connection', async () => {
      const bad = await login(sessions.ivan);
      const member = await login(sessions.anna);

      bad.emit('message_read');
      bad.emit('message_read', null);
      bad.emit('message_read', 'string');
      bad.emit('chat_typing');
      bad.emit('chat_typing', { nested: true });

      // после мусора сокет жив и работает
      const typing = waitFor(member, 'typing');
      bad.emit('chat_typing', privateChat.public_id);

      await typing;
      assert.strictEqual(bad.connected, true);
    });
  });

  describe('disconnect', () => {
    test('others are told the user went offline', async () => {
      const watcher = await connect(sessions.ivan);
      const leaving = await connect(sessions.anna);

      const offline = waitFor(
        watcher,
        'user_status_changed',
        (payload) => payload.user_id === anna.public_id && payload.status === 'offline',
      );
      leaving.disconnect();

      const payload = await offline;
      assert.ok(!Number.isNaN(Date.parse(payload.last_seen)), 'last_seen is a date');
    });
  });

  describe('update_data', () => {
    test('updates the profile, replies with new data and notifies everyone', async () => {
      const socket = await connect(sessions.anna);
      const watcher = await connect(sessions.ivan);

      const notified = waitFor(watcher, 'user_updated');
      const result = await emitAck(socket, 'update_data', {
        first_name: 'Annette',
        user_about: 'hello there',
      });

      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.data.first_name, 'Annette');
      assert.strictEqual(result.data.user_about, 'hello there');

      const event = await notified;
      assert.strictEqual(event.public_id, anna.public_id);
      assert.strictEqual(event.updatedUser.updatedUserData.first_name, 'Annette');

      const [row] = await postgreSql`SELECT first_name, user_about FROM chat.users WHERE id = ${anna.id}`;
      assert.strictEqual(row.first_name, 'Annette');
      assert.strictEqual(row.user_about, 'hello there');
    });

    test('fields outside the whitelist are ignored (no role escalation)', async () => {
      const socket = await connect(sessions.anna);

      const result = await emitAck(socket, 'update_data', { last_name: 'Petrova', role: 'owner' });
      assert.strictEqual(result.ok, true);

      const [row] = await postgreSql`SELECT role, last_name FROM chat.users WHERE id = ${anna.id}`;
      assert.strictEqual(row.role, 'user');
      assert.strictEqual(row.last_name, 'Petrova');
    });

    test('nothing to update gets 400', async () => {
      const socket = await connect(sessions.anna);

      for (const payload of [{ role: 'owner' }, {}, undefined, 'text']) {
        const result = await emitAck(socket, 'update_data', payload);

        assert.strictEqual(result.ok, false, JSON.stringify(payload));
        assert.strictEqual(result.status, 400, JSON.stringify(payload));
      }
    });

    test('invalid values get 400 and are not saved', async () => {
      const socket = await connect(sessions.ivan);

      const result = await emitAck(socket, 'update_data', { first_name: 'Ab' });
      assert.strictEqual(result.status, 400);

      const [row] = await postgreSql`SELECT first_name FROM chat.users WHERE id = ${ivan.id}`;
      assert.strictEqual(row.first_name, 'Иван');
    });
  });
});

import assert from 'node:assert';
import { describe, test, before, after, afterEach } from 'node:test';

import postgreSql from '../db.js';
import { cookie, createSession, createUserWithSession, png, trackUploads } from './utils/helpers.js';
import seed from './utils/seed.js';
import { createSocketTools, silence, waitFor } from './utils/socketClient.js';
import { startTestServer } from './utils/testServer.js';

const url = (path = '') => `/api/marazam/chats${path}`;
const NOT_A_MEMBER = 'Access denied: You are not a member of this chat';
const NOT_ENOUGH = 'Access denied: You do not have enough privileges';
const WRONG_WAY = 'Members of this chat cannot be changed this way';
const UNKNOWN_UUID = '018f0000-0000-7000-8000-000000000000';

describe('chats', () => {
  let server;
  let api;
  let ivan; // owner (из seed)
  let anna; // user (из seed)
  let ivanSession;
  let annaSession;
  let privateChat; // личная переписка ivan–anna (из seed)
  let groupChat; // public-group: ivan owner, anna user (из seed)

  const uploads = trackUploads();
  const sockets = createSocketTools(() => server);

  // ---------- хелперы ----------
  const as = (session) => cookie(session);
  const createChat = async (session, fields, expected = 201) => {
    const response = await api.post(url()).set(...as(session)).send(fields).expect(expected);
    return response.body.chat;
  };
  const postMessage = (session, chatPublicId, message) =>
    api.post(`/api/marazam/messages/chat/${chatPublicId}`).set(...as(session)).send({ message });
  const addMemberDb = (chatPublicId, user, role = 'user') =>
    postgreSql`
      INSERT INTO chat.chats_members (chat_id, user_id, role)
      SELECT id, ${user.id}, ${role} FROM chat.chats WHERE public_id = ${chatPublicId}
    `;
  const membersOf = async (chatPublicId) => {
    const rows = await postgreSql`
      SELECT u.username, cm.role
      FROM chat.chats_members cm
      JOIN chat.chats c ON c.id = cm.chat_id
      JOIN chat.users u ON u.id = cm.user_id
      WHERE c.public_id = ${chatPublicId}
      ORDER BY cm.user_id
    `;
    return rows.map((row) => ({ ...row }));
  };
  const roleOf = async (chatPublicId, user) => {
    const [row] = await postgreSql`
      SELECT cm.role FROM chat.chats_members cm
      JOIN chat.chats c ON c.id = cm.chat_id
      WHERE c.public_id = ${chatPublicId} AND cm.user_id = ${user.id}
    `;
    return row?.role;
  };
  const chatsOf = async (user) =>
    (await api.get(url(`/user/${user.public_id}`)).set(...as(user.session)).expect(200)).body;

  before(async () => {
    const data = await seed();
    [ivan, anna] = data.users;
    [privateChat, groupChat] = data.chats;
    ivanSession = data.session.identifier;
    annaSession = await createSession(anna.id);
    ivan.session = ivanSession;
    anna.session = annaSession;

    server = await startTestServer();
    api = server.api;
  });

  afterEach(() => sockets.disconnectAll());

  after(async () => {
    await server.close();
    await postgreSql.end();
    uploads.cleanup();
  });

  // ---------- чтение ----------
  describe('GET /chats', () => {
    test('owner gets public ids only', async () => {
      const response = await api.get(url()).set(...as(ivanSession)).expect(200);

      assert.ok(response.body.length >= 2);
      assert.deepStrictEqual(Object.keys(response.body[0]), ['public_id']);
    });

    test('regular users get 403', async () => {
      await api.get(url()).set(...as(annaSession)).expect(403);
    });
  });

  describe('GET /chats/private/:public_id', () => {
    test('a member gets the chat with members, without internal ids', async () => {
      const response = await api.get(url(`/private/${privateChat.public_id}`)).set(...as(annaSession)).expect(200);

      assert.strictEqual(response.body.public_id, privateChat.public_id);
      assert.strictEqual(response.body.type, 'private-chat');
      assert.strictEqual(response.body.id, undefined);
      assert.deepStrictEqual(response.body.members.map((member) => member.username).sort(), ['anna_s', 'ivanov']);
    });

    test('a non-member gets 403', async () => {
      const outsider = await createUserWithSession('chat_outsider');

      const response = await api.get(url(`/private/${privateChat.public_id}`)).set(...as(outsider.session)).expect(403);

      assert.strictEqual(response.body.message, NOT_A_MEMBER);
    });

    test('a public chat id on the private route gets 404; a malformed id gets 400', async () => {
      await api.get(url(`/private/${groupChat.public_id}`)).set(...as(ivanSession)).expect(404);

      const malformed = await api.get(url('/private/abc')).set(...as(ivanSession)).expect(400);
      assert.strictEqual(malformed.body.message, 'Invalid input format');
    });

    test('anonymous gets 401', async () => {
      await api.get(url(`/private/${privateChat.public_id}`)).expect(401);
    });
  });

  describe('GET /chats/public/:public_id', () => {
    test('any signed-in user can read a public chat', async () => {
      const outsider = await createUserWithSession('public_reader');

      const response = await api.get(url(`/public/${groupChat.public_id}`)).set(...as(outsider.session)).expect(200);

      assert.strictEqual(response.body.type, 'public-group');
      assert.strictEqual(response.body.members.length, 2);
      assert.match(response.body.chat_avatar_url, /group\.jpg$/);
      assert.strictEqual(response.body.id, undefined);
    });

    test('a private chat id gets 404', async () => {
      await api.get(url(`/public/${privateChat.public_id}`)).set(...as(ivanSession)).expect(404);
    });
  });

  describe('GET /chats/user/:public_id', () => {
    test('the chat list: names, avatars, last message, unread counters', async () => {
      const chats = await chatsOf(ivan);

      assert.strictEqual(chats.length, 2);
      const direct = chats.find((chat) => chat.chat_public_id === privateChat.public_id);
      const group = chats.find((chat) => chat.chat_public_id === groupChat.public_id);

      assert.strictEqual(direct.chat_type, 'private-chat');
      assert.strictEqual(direct.display_name, 'Анна Смирнова');
      assert.match(direct.avatar_url, /user2\.jpg$/);
      assert.strictEqual(direct.last_message, 'Привет, Иван! Как дела?');
      assert.strictEqual(direct.unread_count, 1);

      assert.strictEqual(group.display_name, 'Work group');
      assert.match(group.avatar_url, /group\.jpg$/);
      assert.strictEqual(group.last_message, 'Коллеги, начинаем работу над проектом.');
      assert.strictEqual(group.unread_count, 0);

      assert.ok(chats.every((chat) => chat.id === undefined));
    });

    test('someone else’s id gets 403; a user without chats gets []', async () => {
      await api.get(url(`/user/${anna.public_id}`)).set(...as(ivanSession)).expect(403);

      const lonely = await createUserWithSession('chat_lonely');
      assert.deepStrictEqual(await chatsOf(lonely), []);
    });
  });

  // ---------- создание ----------
  describe('POST /chats', () => {
    test('a private chat: 201, roles owner/user, repeated creation returns the same chat', async () => {
      const peer = await createUserWithSession('chat_peer');

      const chat = await createChat(ivanSession, { type: 'private-chat', recipient_public_id: peer.public_id });

      assert.strictEqual(chat.chat_type, 'private-chat');
      assert.strictEqual(chat.display_name, 'Test chat_peer User');
      assert.strictEqual(chat.unread_count, 0);
      assert.deepStrictEqual(await membersOf(chat.chat_public_id), [
        { username: 'ivanov', role: 'owner' },
        { username: 'chat_peer', role: 'user' },
      ]);

      const again = await createChat(ivanSession, { type: 'private-chat', recipient_public_id: peer.public_id }, 200);
      const reverse = await createChat(peer.session, { type: 'private-chat', recipient_public_id: ivan.public_id }, 200);

      assert.strictEqual(again.chat_public_id, chat.chat_public_id);
      assert.strictEqual(reverse.chat_public_id, chat.chat_public_id);
      assert.strictEqual(reverse.display_name, 'Иван Иванов');
    });

    test('a group: only the creator is a member (owner); the url is generated', async () => {
      const chat = await createChat(ivanSession, { type: 'public-group', name: 'My group', description: 'hello' });

      assert.strictEqual(chat.display_name, 'My group');
      assert.strictEqual(chat.chat_url.length, 35);
      assert.deepStrictEqual(await membersOf(chat.chat_public_id), [{ username: 'ivanov', role: 'owner' }]);

      const info = await api.get(url(`/public/${chat.chat_public_id}`)).set(...as(ivanSession)).expect(200);
      assert.strictEqual(info.body.description, 'hello');
    });

    test('a group with an avatar (multipart)', async () => {
      const response = await api
        .post(url())
        .set(...as(ivanSession))
        .field('type', 'private-group')
        .field('name', 'With avatar')
        .attach('avatar', await png(), 'chat.png')
        .expect(201);

      assert.match(response.body.chat.avatar_url, /avatar-\d+-\d+\.png$/);
    });

    test('a taken url gets 409 and the uploaded file is cleaned up', async () => {
      await createChat(ivanSession, { type: 'public-group', name: 'First', url: 'my-unique-url' });
      const filesBefore = uploads.added().length;

      const response = await api
        .post(url())
        .set(...as(ivanSession))
        .field('type', 'public-group')
        .field('name', 'Second')
        .field('url', 'my-unique-url')
        .attach('avatar', await png(), 'chat.png')
        .expect(409);

      assert.strictEqual(response.body.message, 'Chat URL already taken');
      assert.strictEqual(uploads.added().length, filesBefore);
    });

    test('validation and lookup errors', async () => {
      const peer = await createUserWithSession('chat_validation_peer');
      const restricted = await createUserWithSession('chat_restricted_peer', { restricted: true });
      const post = (body) => api.post(url()).set(...as(ivanSession)).send(body);

      assert.strictEqual((await post({ name: 'No type' }).expect(400)).body.message, 'Missing required field');
      assert.strictEqual((await post({ type: 'public-group' }).expect(400)).body.message, 'Missing required field');
      assert.strictEqual((await post({ type: 'private-chat' }).expect(400)).body.message, 'recipient_public_id is required for a private chat');
      assert.strictEqual((await post({ type: 'private-chat', recipient_public_id: ivan.public_id }).expect(400)).body.message, 'You cannot create a chat with yourself');
      assert.strictEqual((await post({ type: 'private-chat', recipient_public_id: UNKNOWN_UUID }).expect(404)).body.message, 'User not found');
      assert.strictEqual((await post({ type: 'private-chat', recipient_public_id: restricted.public_id }).expect(404)).body.message, 'User not found');
      assert.strictEqual((await post({ type: 'private-chat', recipient_public_id: 'abc' }).expect(400)).body.message, 'Invalid input format');
      assert.strictEqual((await post({ type: 'secret-chat', name: 'x' }).expect(400)).body.message, 'Validation error');
      assert.strictEqual((await post({ type: 'public-group', name: 'x', members: [peer.public_id] }).expect(400)).body.message, 'Invalid field: members');
      await api.post(url()).send({ type: 'public-group', name: 'x' }).expect(401);
    });

    test('both sides get "added_to_chat" and are put into the new room without reconnecting', async () => {
      const peer = await createUserWithSession('chat_live_peer');
      const ivanSocket = await sockets.login(ivanSession);
      const peerSocket = await sockets.login(peer.session);

      const ivanGot = waitFor(ivanSocket, 'added_to_chat');
      const peerGot = waitFor(peerSocket, 'added_to_chat');
      const chat = await createChat(ivanSession, { type: 'private-chat', recipient_public_id: peer.public_id });

      assert.strictEqual((await ivanGot).chat_public_id, chat.chat_public_id);
      const forPeer = await peerGot;
      assert.strictEqual(forPeer.chat_public_id, chat.chat_public_id);
      assert.strictEqual(forPeer.display_name, 'Иван Иванов'); // у каждого своё имя собеседника

      const ivanMessage = waitFor(ivanSocket, 'message_received');
      const peerMessage = waitFor(peerSocket, 'message_received');
      await postMessage(ivanSession, chat.chat_public_id, 'first!').expect(201);

      assert.strictEqual((await ivanMessage).chat_id, chat.chat_public_id);
      assert.strictEqual((await peerMessage).message, 'first!');
    });
  });

  // ---------- изменение ----------
  describe('PUT /chats/:public_id', () => {
    let chat;
    let member;

    before(async () => {
      member = await createUserWithSession('chat_update_member');
      chat = await createChat(ivanSession, { type: 'public-group', name: 'Before', description: 'old' });
      await addMemberDb(chat.chat_public_id, member);
    });

    test('the owner updates name and description; members are told over the socket', async () => {
      const memberSocket = await sockets.login(member.session);

      const changed = waitFor(memberSocket, 'chat_updated');
      const response = await api
        .put(url(`/${chat.chat_public_id}`))
        .set(...as(ivanSession))
        .send({ name: 'After', description: 'new' })
        .expect(200);

      assert.deepStrictEqual(
        { name: response.body.name, description: response.body.description, public_id: response.body.public_id },
        { name: 'After', description: 'new', public_id: chat.chat_public_id },
      );
      assert.deepStrictEqual(await changed, {
        chat_id: chat.chat_public_id,
        name: 'After',
        description: 'new',
        chat_avatar_url: null,
      });
    });

    test('a new avatar (multipart with just a file)', async () => {
      const response = await api
        .put(url(`/${chat.chat_public_id}`))
        .set(...as(ivanSession))
        .attach('avatar', await png(), 'chat.png')
        .expect(200);

      assert.match(response.body.chat_avatar_url, /avatar-\d+-\d+\.png$/);
    });

    test('a regular member and a non-member get 403', async () => {
      const outsider = await createUserWithSession('chat_update_outsider');

      const byMember = await api.put(url(`/${chat.chat_public_id}`)).set(...as(member.session)).send({ name: 'Hack' }).expect(403);
      assert.strictEqual(byMember.body.message, NOT_ENOUGH);

      const byOutsider = await api.put(url(`/${chat.chat_public_id}`)).set(...as(outsider.session)).send({ name: 'Hack' }).expect(403);
      assert.strictEqual(byOutsider.body.message, NOT_A_MEMBER);
    });

    test('invalid input gets 400', async () => {
      const put = (body) => api.put(url(`/${chat.chat_public_id}`)).set(...as(ivanSession)).send(body);

      assert.strictEqual((await put({ type: 'private-chat' }).expect(400)).body.message, 'Invalid field: type');
      assert.strictEqual((await put({ name: '' }).expect(400)).body.message, 'Validation error');
      assert.strictEqual((await put({}).expect(400)).body.message, 'No valid fields to update or insert');
    });
  });

  describe('PUT /chats/chat/read/:public_id', () => {
    test('marks the chat as read for any member role, no body needed', async () => {
      const peer = await createUserWithSession('chat_read_peer');
      const chat = await createChat(ivanSession, { type: 'private-chat', recipient_public_id: peer.public_id });
      await postMessage(peer.session, chat.chat_public_id, 'one').expect(201);
      await postMessage(peer.session, chat.chat_public_id, 'two').expect(201);

      const unread = async (user) =>
        (await chatsOf(user)).find((item) => item.chat_public_id === chat.chat_public_id).unread_count;
      assert.strictEqual(await unread(ivan), 2);

      // ivan — owner чата, peer — user: раньше роут пускал только роль user
      const first = await api.put(url(`/chat/read/${chat.chat_public_id}`)).set(...as(ivanSession)).expect(200);
      assert.ok(!Number.isNaN(Date.parse(first.body.last_read_at)));
      assert.strictEqual(await unread(ivan), 0);

      await postMessage(ivanSession, chat.chat_public_id, 'reply').expect(201);
      assert.strictEqual(await unread(peer), 1);

      const second = await api.put(url(`/chat/read/${chat.chat_public_id}`)).set(...as(peer.session)).expect(200);
      assert.ok(Date.parse(second.body.last_read_at) >= Date.parse(first.body.last_read_at));
      assert.strictEqual(await unread(peer), 0);
    });

    test('a non-member gets 403, anonymous gets 401', async () => {
      const outsider = await createUserWithSession('chat_read_outsider');

      await api.put(url(`/chat/read/${privateChat.public_id}`)).set(...as(outsider.session)).expect(403);
      await api.put(url(`/chat/read/${privateChat.public_id}`)).expect(401);
    });
  });

  // ---------- участники ----------
  describe('membership of public chats', () => {
    let chat;
    let first;
    let second;
    let outsider;

    before(async () => {
      [first, second, outsider] = await Promise.all(
        ['pub_member_1', 'pub_member_2', 'pub_outsider'].map((name) => createUserWithSession(name)),
      );
      chat = await createChat(ivanSession, { type: 'public-group', name: 'Public club' });
    });

    const add = (session, target, chatId = chat.chat_public_id) =>
      api.post(url(`/membership/chat/${chatId}/${target.public_id}`)).set(...as(session));
    const leave = (session, chatId = chat.chat_public_id) =>
      api.delete(url(`/membership/chat/${chatId}`)).set(...as(session));

    test('any member can add someone: the newcomer is told, the room is told, rooms are joined live', async () => {
      const ivanSocket = await sockets.login(ivanSession);
      const newcomerSocket = await sockets.login(first.session);

      const joined = waitFor(ivanSocket, 'member_joined');
      const announced = waitFor(newcomerSocket, 'added_to_chat');
      const response = await add(ivanSession, first).expect(201);

      assert.deepStrictEqual(Object.keys(response.body.user).sort(), ['first_name', 'last_name', 'public_id', 'username']);
      assert.strictEqual(response.body.chat_id, chat.chat_public_id);
      assert.strictEqual((await joined).user.public_id, first.public_id);
      assert.strictEqual((await announced).chat_public_id, chat.chat_public_id);
      assert.strictEqual(await roleOf(chat.chat_public_id, first), 'user');

      const message = waitFor(newcomerSocket, 'message_received');
      await postMessage(ivanSession, chat.chat_public_id, 'welcome').expect(201);
      assert.strictEqual((await message).message, 'welcome');

      // и сам участник (роль user) может добавлять в публичный чат
      await add(first.session, second).expect(201);
    });

    test('errors: duplicate, unknown / malformed / restricted target, non-member caller', async () => {
      const duplicate = await add(ivanSession, first).expect(409);
      assert.strictEqual(duplicate.body.message, 'User is already a member of this chat');

      const unknown = await api.post(url(`/membership/chat/${chat.chat_public_id}/${UNKNOWN_UUID}`)).set(...as(ivanSession)).expect(404);
      assert.strictEqual(unknown.body.message, 'User not found');

      await api.post(url(`/membership/chat/${chat.chat_public_id}/abc`)).set(...as(ivanSession)).expect(400);

      const banned = await createUserWithSession('pub_banned', { restricted: true });
      await add(ivanSession, banned).expect(404);

      const byOutsider = await add(outsider.session, outsider).expect(403);
      assert.strictEqual(byOutsider.body.message, NOT_A_MEMBER);
    });

    test('a closed group cannot be changed through the public route', async () => {
      const closed = await createChat(ivanSession, { type: 'private-group', name: 'Closed' });

      const response = await add(ivanSession, first, closed.chat_public_id).expect(403);

      assert.strictEqual(response.body.message, WRONG_WAY);
    });

    test('a member can leave: the room, the member and live sockets are updated', async () => {
      const ivanSocket = await sockets.login(ivanSession);
      const leaverSocket = await sockets.login(second.session);

      const left = waitFor(ivanSocket, 'member_left');
      const removed = waitFor(leaverSocket, 'removed_from_chat');
      const response = await leave(second.session).expect(200);

      assert.deepStrictEqual(response.body, { chat_id: chat.chat_public_id, user_id: second.public_id });
      assert.strictEqual((await left).user_id, second.public_id);
      assert.strictEqual((await removed).chat_id, chat.chat_public_id);
      assert.strictEqual(await roleOf(chat.chat_public_id, second), undefined);

      const quiet = silence(leaverSocket, 'message_received');
      const delivered = waitFor(ivanSocket, 'message_received');
      await postMessage(ivanSession, chat.chat_public_id, 'after leaving').expect(201);
      await delivered;
      await quiet;

      assert.ok(!(await chatsOf(second)).some((item) => item.chat_public_id === chat.chat_public_id));
    });

    test('the owner cannot leave; a non-member and a closed group get 403', async () => {
      assert.strictEqual((await leave(ivanSession).expect(403)).body.message, 'The owner cannot leave the chat');
      assert.strictEqual((await leave(outsider.session).expect(403)).body.message, NOT_A_MEMBER);

      const closed = await createChat(ivanSession, { type: 'private-group', name: 'Closed 2' });
      assert.strictEqual((await leave(ivanSession, closed.chat_public_id).expect(403)).body.message, WRONG_WAY);
    });
  });

  describe('membership of closed chats', () => {
    let chat;
    let plain;
    let other;

    const add = (session, target, chatId = chat.chat_public_id) =>
      api.post(url(`/membership/chat/private/${chatId}/${target.public_id}`)).set(...as(session));
    const remove = (session, target, chatId = chat.chat_public_id) =>
      api.delete(url(`/membership/chat/private/${chatId}/${target.public_id}`)).set(...as(session));
    const setRole = (session, target, role, chatId = chat.chat_public_id) =>
      api.put(url(`/permissions/private_chat/${chatId}/${target.public_id}`)).set(...as(session)).send({ role });

    before(async () => {
      [plain, other] = await Promise.all(['closed_plain', 'closed_other'].map((name) => createUserWithSession(name)));
      chat = await createChat(ivanSession, { type: 'private-group', name: 'Closed group' });
    });

    test('admins add and remove members; the removed user is told', async () => {
      const added = await add(ivanSession, plain).expect(201);
      assert.strictEqual(added.body.user.public_id, plain.public_id);
      assert.strictEqual(await roleOf(chat.chat_public_id, plain), 'user');

      const plainSocket = await sockets.login(plain.session);
      const removed = waitFor(plainSocket, 'removed_from_chat');
      await remove(ivanSession, plain).expect(200);
      assert.strictEqual((await removed).chat_id, chat.chat_public_id);
      assert.strictEqual(await roleOf(chat.chat_public_id, plain), undefined);

      const missing = await remove(ivanSession, plain).expect(404);
      assert.strictEqual(missing.body.message, 'Member not found');

      await add(ivanSession, plain).expect(201);
      assert.strictEqual((await add(ivanSession, plain).expect(409)).body.message, 'User is already a member of this chat');
    });

    test('a regular member cannot change the membership', async () => {
      const response = await add(plain.session, other).expect(403);

      assert.strictEqual(response.body.message, NOT_ENOUGH);
    });

    test('personal chats and public chats cannot be changed through the closed route', async () => {
      assert.strictEqual((await add(ivanSession, other, privateChat.public_id).expect(403)).body.message, WRONG_WAY);
      assert.strictEqual((await add(ivanSession, other, groupChat.public_id).expect(403)).body.message, WRONG_WAY);
      assert.strictEqual((await remove(ivanSession, anna, privateChat.public_id).expect(403)).body.message, WRONG_WAY);
    });

    test('ranks: a med-admin works below their rank only', async () => {
      await setRole(ivanSession, plain, 'med-admin').expect(200);
      const peerAdmin = await createUserWithSession('closed_peer_admin');
      await addMemberDb(chat.chat_public_id, peerAdmin, 'med-admin');

      // plain теперь med-admin: может добавить участника…
      await add(plain.session, other).expect(201);

      // …но не убрать владельца, равного по рангу или самого себя
      for (const target of [{ public_id: ivan.public_id }, peerAdmin, plain]) {
        const response = await remove(plain.session, target).expect(403);
        assert.strictEqual(response.body.message, 'Access denied: You cannot manage this member');
      }
      await remove(plain.session, other).expect(200);
    });
  });

  describe('PUT /chats/permissions/private_chat/:public_id/:user_public_id', () => {
    let chat;
    let admin;
    let victim;
    let bystander;

    const put = (session, target, body, chatId = chat.chat_public_id) =>
      api.put(url(`/permissions/private_chat/${chatId}/${target.public_id}`)).set(...as(session)).send(body);

    before(async () => {
      [admin, victim, bystander] = await Promise.all(['perm_admin', 'perm_victim', 'perm_bystander'].map((name) => createUserWithSession(name)));
      chat = await createChat(ivanSession, { type: 'public-group', name: 'Permissions' });
      await addMemberDb(chat.chat_public_id, admin, 'med-admin');
      await addMemberDb(chat.chat_public_id, victim);
      await addMemberDb(chat.chat_public_id, bystander);
    });

    test('the owner changes a member’s role', async () => {
      const response = await put(ivanSession, bystander, { role: 'low-admin' }).expect(200);

      assert.deepStrictEqual({ ...response.body }, { role: 'low-admin' });
      assert.strictEqual(await roleOf(chat.chat_public_id, bystander), 'low-admin');

      await put(ivanSession, bystander, { role: 'user' }).expect(200);
    });

    test('a regular member gets 403', async () => {
      const response = await put(victim.session, bystander, { restricted: true }).expect(403);

      assert.strictEqual(response.body.message, NOT_ENOUGH);
    });

    test('a med-admin restricts a member: no more messages, no access to the history', async () => {
      const victimSocket = await sockets.login(victim.session);
      const ivanSocket = await sockets.login(ivanSession);

      await put(admin.session, victim, { restricted: true, restrict_reason: 'spam' }).expect(200);

      const quiet = silence(victimSocket, 'message_received');
      const delivered = waitFor(ivanSocket, 'message_received');
      await postMessage(ivanSession, chat.chat_public_id, 'for the rest').expect(201);
      await delivered;
      await quiet;

      const history = await api.get(`/api/marazam/messages/chat/${chat.chat_public_id}`).set(...as(victim.session)).expect(403);
      assert.strictEqual(history.body.message, NOT_A_MEMBER);

      await put(admin.session, victim, { restricted: false }).expect(200);
      await api.get(`/api/marazam/messages/chat/${chat.chat_public_id}`).set(...as(victim.session)).expect(200);
    });

    test('a med-admin cannot touch the owner, a peer or themselves, nor hand out equal or higher roles', async () => {
      const peerAdmin = await createUserWithSession('perm_peer_admin');
      await addMemberDb(chat.chat_public_id, peerAdmin, 'med-admin');

      for (const [target, body] of [
        [{ public_id: ivan.public_id }, { restricted: true }],
        [peerAdmin, { restricted: true }],
        [admin, { role: 'owner' }],
        [victim, { role: 'owner' }],
        [victim, { role: 'med-admin' }],
      ]) {
        const response = await put(admin.session, target, body).expect(403);
        assert.strictEqual(response.body.message, 'Access denied: You cannot manage this member');
      }
      assert.strictEqual(await roleOf(chat.chat_public_id, admin), 'med-admin');
    });

    test('input errors: unknown member, unknown role, unknown field, empty body', async () => {
      const outsider = await createUserWithSession('perm_outsider');

      assert.strictEqual((await put(ivanSession, outsider, { restricted: true }).expect(404)).body.message, 'Member not found');
      assert.strictEqual((await put(ivanSession, victim, { role: 'god' }).expect(400)).body.message, 'Validation error');
      assert.strictEqual((await put(ivanSession, victim, { chat_id: 1 }).expect(400)).body.message, 'Invalid field: chat_id');
      assert.strictEqual((await put(ivanSession, victim, {}).expect(400)).body.message, 'No valid fields to update or insert');
    });
  });

  // ---------- удаление ----------
  describe('DELETE /chats/:public_id', () => {
    test('the owner deletes the chat with its members, messages and attachments; the room is told', async () => {
      const member = await createUserWithSession('del_member');
      const chat = await createChat(ivanSession, { type: 'public-group', name: 'To delete' });
      const [{ id: chatId }] = await postgreSql`SELECT id FROM chat.chats WHERE public_id = ${chat.chat_public_id}`;
      await addMemberDb(chat.chat_public_id, member);
      await postMessage(ivanSession, chat.chat_public_id, 'bye').expect(201);
      await api
        .post(`/api/marazam/messages/chat/${chat.chat_public_id}`)
        .set(...as(ivanSession))
        .attach('files', Buffer.from('attachment'), 'note.txt')
        .expect(201);

      const memberSocket = await sockets.login(member.session);
      const told = waitFor(memberSocket, 'chat_deleted');
      const response = await api.delete(url(`/${chat.chat_public_id}`)).set(...as(ivanSession)).expect(200);

      assert.deepStrictEqual(Object.keys(response.body).sort(), ['name', 'public_id', 'url']);
      assert.deepStrictEqual(await told, { chat_id: chat.chat_public_id });

      await api.get(url(`/public/${chat.chat_public_id}`)).set(...as(ivanSession)).expect(404);

      const [left] = await postgreSql`
        SELECT
          (SELECT count(*) FROM chat.chats_members WHERE chat_id = ${chatId}) AS members,
          (SELECT count(*) FROM chat.messages WHERE chat_id = ${chatId}) AS messages,
          (SELECT count(*) FROM chat.additionals WHERE file_name = 'note.txt') AS attachments
      `;
      assert.deepStrictEqual(
        { members: Number(left.members), messages: Number(left.messages), attachments: Number(left.attachments) },
        { members: 0, messages: 0, attachments: 0 },
      );
    });

    test('a non-owner member and a non-member get 403', async () => {
      const outsider = await createUserWithSession('del_outsider');

      const byMember = await api.delete(url(`/${groupChat.public_id}`)).set(...as(annaSession)).expect(403);
      assert.strictEqual(byMember.body.message, NOT_ENOUGH);

      const byOutsider = await api.delete(url(`/${groupChat.public_id}`)).set(...as(outsider.session)).expect(403);
      assert.strictEqual(byOutsider.body.message, NOT_A_MEMBER);

      await api.get(url(`/public/${groupChat.public_id}`)).set(...as(ivanSession)).expect(200);
    });
  });
});

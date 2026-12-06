import assert from 'node:assert';
import { describe, test, before, after, afterEach } from 'node:test';

import postgreSql from '../db.js';
import { PASSWORD, cookie, createSession, createUserWithSession, png, trackUploads } from './utils/helpers.js';
import seed from './utils/seed.js';
import { createSocketTools, emitAck, silence, waitFor } from './utils/socketClient.js';
import { startTestServer } from './utils/testServer.js';

const url = (path = '') => `/api/marazam/users${path}`;

describe('users', () => {
  let server;
  let api;
  let ivan; // owner (из seed)
  let anna; // user (из seed)
  let ivanSession;
  let annaSession;
  let seeded;

  const uploads = trackUploads();
  const sockets = createSocketTools(() => server);

  const signup = (fields, avatar) => {
    const request = api.post(url('/signup'));
    for (const [name, value] of Object.entries(fields)) request.field(name, value);
    return avatar ? request.attach('avatar', avatar, 'avatar.png') : request;
  };
  const newUserFields = (username, extra = {}) => ({
    first_name: 'Roberto',
    username,
    email: `${username}@example.com`,
    password: PASSWORD,
    ...extra,
  });
  const countUsers = async () => Number((await postgreSql`SELECT count(*) FROM chat.users`)[0].count);

  before(async () => {
    seeded = await seed();
    [ivan, anna] = seeded.users;
    ivanSession = seeded.session.identifier;
    annaSession = await createSession(anna.id);

    server = await startTestServer();
    api = server.api;
  });

  afterEach(() => sockets.disconnectAll());

  after(async () => {
    await server.close();
    await postgreSql.end();
    uploads.cleanup();
  });

  describe('GET /users', () => {
    test('owner gets the list of public ids', async () => {
      const response = await api.get(url()).set(...cookie(ivanSession)).expect(200);

      assert.ok(response.body.length >= 2);
      assert.deepStrictEqual(Object.keys(response.body[0]), ['public_id']);
    });

    test('regular users get 403, anonymous get 401', async () => {
      await api.get(url()).set(...cookie(annaSession)).expect(403);
      await api.get(url()).expect(401);
    });
  });

  describe('GET /users/:public_id', () => {
    test('self sees the full profile, including the main avatar', async () => {
      const response = await api.get(url(`/${ivan.public_id}`)).set(...cookie(ivanSession)).expect(200);

      assert.strictEqual(response.body.username, 'ivanov');
      assert.strictEqual(response.body.public_id, ivan.public_id);
      assert.strictEqual(response.body.email, 'ivan@example.com');
      assert.strictEqual(response.body.role, 'owner');
      assert.match(response.body.avatar.url, /user1\.jpg$/);
      assert.strictEqual(response.body.password_hash, undefined);
    });

    test('a regular user sees only the public part of someone else’s profile', async () => {
      const viewer = await createUserWithSession('profile_viewer');

      const response = await api.get(url(`/${ivan.public_id}`)).set(...cookie(viewer.session)).expect(200);

      assert.strictEqual(response.body.username, 'ivanov');
      for (const hidden of ['email', 'phone_number', 'role', 'deleted', 'restricted', 'password_hash']) {
        assert.strictEqual(response.body[hidden], undefined, hidden);
      }
    });

    test('admins see the private part of any profile', async () => {
      const response = await api.get(url(`/${anna.public_id}`)).set(...cookie(ivanSession)).expect(200);

      assert.strictEqual(response.body.email, 'anna@example.com');
    });

    test('deleted users are hidden from regular users', async () => {
      const gone = await createUserWithSession('gone_user');
      await postgreSql`UPDATE chat.users SET deleted = true WHERE id = ${gone.id}`;

      await api.get(url(`/${gone.public_id}`)).set(...cookie(annaSession)).expect(404);
      await api.get(url(`/${gone.public_id}`)).set(...cookie(ivanSession)).expect(200);
    });

    test('404 for an unknown id, 400 for a malformed one, 401 without a session', async () => {
      await api.get(url('/018f0000-0000-7000-8000-000000000000')).set(...cookie(ivanSession)).expect(404);

      const malformed = await api.get(url('/abc')).set(...cookie(ivanSession)).expect(400);
      assert.strictEqual(malformed.body.message, 'Invalid input format');

      await api.get(url(`/${ivan.public_id}`)).expect(401);
    });
  });

  describe('POST /users/signup', () => {
    test('without a photo: 201, password is hashed, public data is returned', async () => {
      const before = await countUsers();

      const response = await signup(newUserFields('signup_plain')).expect(201);

      assert.strictEqual(response.body.usersData.username, 'signup_plain');
      assert.strictEqual(response.body.usersData.password, undefined);
      assert.strictEqual(response.body.usersData.id, undefined);
      assert.strictEqual(response.body.usersAvatar, null);
      assert.strictEqual(await countUsers(), before + 1);

      const [row] = await postgreSql`SELECT password_hash FROM chat.users WHERE public_id = ${response.body.usersData.public_id}`;
      assert.match(row.password_hash, /^\$2[aby]\$/);
    });

    test('with a photo: the avatar is saved as the main one and shown in the profile', async () => {
      const response = await signup(newUserFields('signup_photo'), await png()).expect(201);

      assert.strictEqual(response.body.usersAvatar.is_main, true);
      assert.strictEqual(response.body.usersAvatar.photo.width, 600);
      assert.strictEqual(response.body.usersAvatar.photo.file_type, 'image/png');

      const profile = await api
        .get(url(`/${response.body.usersData.public_id}`))
        .set(...cookie(ivanSession))
        .expect(200);
      assert.ok(profile.body.avatar, 'avatar exists');
      assert.strictEqual(profile.body.avatar.is_main, true);
    });

    test('works with a JSON body too', async () => {
      await api.post(url('/signup')).send(newUserFields('signup_json')).expect(201);
    });

    test('the new user can log in right away', async () => {
      await signup(newUserFields('signup_login')).expect(201);

      await api
        .post('/api/marazam/auth/user/login')
        .send({ username: 'signup_login', password: PASSWORD })
        .expect(200);
    });

    test('invalid data gets 400 and the uploaded file is not left on disk', async () => {
      const before = await countUsers();
      const filesBefore = uploads.added().length;

      const response = await signup(
        { first_name: 'R', username: 'li', email: 'email12.com', password: '54' },
        await png(),
      ).expect(400);

      assert.strictEqual(response.body.message, 'Validation error');
      assert.ok(response.body.details.length >= 4);
      assert.strictEqual(await countUsers(), before);
      assert.strictEqual(uploads.added().length, filesBefore);
    });

    test('missing required fields get 400', async () => {
      const { email, ...withoutEmail } = newUserFields('signup_noemail');

      const response = await signup(withoutEmail).expect(400);

      assert.strictEqual(response.body.message, 'Missing required field');
    });

    test('fields outside the signup list are rejected (no role escalation)', async () => {
      const response = await signup(newUserFields('signup_role', { role: 'owner' })).expect(400);

      assert.strictEqual(response.body.message, 'Invalid field: role');
    });

    test('duplicate username and email get 409 and the file is cleaned up', async () => {
      await signup(newUserFields('signup_dup')).expect(201);
      const filesBefore = uploads.added().length;

      const sameUsername = await signup(newUserFields('signup_dup', { email: 'other@example.com' }), await png()).expect(409);
      assert.strictEqual(sameUsername.body.message, 'Username already taken');

      const sameEmail = await signup(newUserFields('signup_dup_2', { email: 'signup_dup@example.com' }), await png()).expect(409);
      assert.strictEqual(sameEmail.body.message, 'Email already registered');

      assert.strictEqual(uploads.added().length, filesBefore);
    });

    test('a non-image avatar gets 400', async () => {
      const response = await signup(newUserFields('signup_text'), Buffer.from('definitely not an image')).expect(400);

      assert.strictEqual(response.body.message, 'Avatar must be an image');
      const [row] = await postgreSql`SELECT 1 FROM chat.users WHERE username = 'signup_text'`;
      assert.strictEqual(row, undefined);
    });
  });

  describe('PUT /users/:public_id', () => {
    test('self: updates the allowed columns', async () => {
      const user = await createUserWithSession('update_self');

      const response = await api
        .put(url(`/${user.public_id}`))
        .set(...cookie(user.session))
        .send({ first_name: 'Updated', user_about: 'about me' })
        .expect(200);

      assert.strictEqual(response.body.updatedUserData.first_name, 'Updated');
      assert.strictEqual(response.body.updatedUserData.user_about, 'about me');
      assert.strictEqual(response.body.updatedUserAvatar, null);

      const [row] = await postgreSql`SELECT first_name, user_about FROM chat.users WHERE id = ${user.id}`;
      assert.deepStrictEqual({ ...row }, { first_name: 'Updated', user_about: 'about me' });
    });

    test('user_about can be cleared with an empty string', async () => {
      const user = await createUserWithSession('update_clear');
      await postgreSql`UPDATE chat.users SET user_about = 'something' WHERE id = ${user.id}`;

      await api.put(url(`/${user.public_id}`)).set(...cookie(user.session)).send({ user_about: '' }).expect(200);

      const [row] = await postgreSql`SELECT user_about FROM chat.users WHERE id = ${user.id}`;
      assert.strictEqual(row.user_about, '');
    });

    test('a new avatar becomes the only main one (multipart with just a file)', async () => {
      const user = await createUserWithSession('update_avatar');
      const put = async (color) =>
        api.put(url(`/${user.public_id}`)).set(...cookie(user.session)).attach('avatar', await png(600, 600, color), 'a.png');

      const first = await put('#ff0000');
      assert.strictEqual(first.status, 200);
      assert.strictEqual(first.body.updatedUserData, null);
      assert.strictEqual(first.body.updatedUserAvatar.is_main, true);

      const second = await put('#00ff00');
      assert.strictEqual(second.status, 200);

      const photos = await postgreSql`SELECT is_main FROM chat.user_profile_photos WHERE user_id = ${user.id} ORDER BY id`;
      assert.deepStrictEqual(photos.map((photo) => photo.is_main), [false, true]);
    });

    test('someone else’s id gets 403 and nothing changes', async () => {
      const victim = await createUserWithSession('update_victim');
      const attacker = await createUserWithSession('update_attacker');

      await api.put(url(`/${victim.public_id}`)).set(...cookie(attacker.session)).send({ first_name: 'Hacked' }).expect(403);

      const [row] = await postgreSql`SELECT first_name FROM chat.users WHERE id = ${victim.id}`;
      assert.strictEqual(row.first_name, 'Test update_victim');
    });

    test('fields outside the list get 400 (role, password)', async () => {
      const user = await createUserWithSession('update_forbidden');

      for (const field of ['role', 'password', 'deleted']) {
        const response = await api
          .put(url(`/${user.public_id}`))
          .set(...cookie(user.session))
          .send({ [field]: 'owner' })
          .expect(400);

        assert.strictEqual(response.body.message, `Invalid field: ${field}`);
      }
    });

    test('duplicate username gets 409', async () => {
      const user = await createUserWithSession('update_dup');

      const response = await api.put(url(`/${user.public_id}`)).set(...cookie(user.session)).send({ username: 'ivanov' }).expect(409);

      assert.strictEqual(response.body.message, 'Username already taken');
    });

    test('an anonymous upload gets 401 and leaves no file on disk', async () => {
      const filesBefore = uploads.added().length;

      await api.put(url(`/${anna.public_id}`)).attach('avatar', await png(), 'a.png').expect(401);

      assert.strictEqual(uploads.added().length, filesBefore);
    });

    test('connected clients get the public part of the update, without e-mail or phone', async () => {
      const user = await createUserWithSession('update_live');
      const watcher = await sockets.login(ivanSession);

      const updated = waitFor(watcher, 'user_updated', (payload) => payload.public_id === user.public_id);
      await api
        .put(url(`/${user.public_id}`))
        .set(...cookie(user.session))
        .send({ first_name: 'Livewire', email: 'private@example.com' })
        .expect(200);

      const payload = await updated;
      assert.strictEqual(payload.first_name, 'Livewire');
      assert.strictEqual(payload.email, undefined);
      assert.strictEqual(payload.phone_number, undefined);
    });
  });

  describe('PUT /users/password/user/:public_id', () => {
    const NEW_PASSWORD = 'BrandNewPassw0rd!';
    const change = (user, body, session = user.session) =>
      api.put(url(`/password/user/${user.public_id}`)).set(...cookie(session)).send(body);
    const login = (username, password) =>
      api.post('/api/marazam/auth/user/login').send({ username, password });
    const sessionCount = async (user) =>
      Number((await postgreSql`SELECT count(*) FROM chat.sessions WHERE user_id = ${user.id}`)[0].count);

    test('changes the password after checking the current one, and only this user’s', async () => {
      const user = await createUserWithSession('pw_user', { password: PASSWORD });
      await createUserWithSession('pw_bystander', { password: PASSWORD });
      const hashesBefore = await postgreSql`SELECT id, password_hash FROM chat.users WHERE id != ${user.id} ORDER BY id`;

      const response = await change(user, {
        current_password: PASSWORD,
        password: NEW_PASSWORD,
        repeated_password: NEW_PASSWORD,
      }).expect(200);
      assert.strictEqual(response.body.message, 'Password was updated');

      // чужие хеши не тронуты (раньше UPDATE был без WHERE и менял пароль всем)
      const hashesAfter = await postgreSql`SELECT id, password_hash FROM chat.users WHERE id != ${user.id} ORDER BY id`;
      assert.deepStrictEqual(hashesAfter.map((row) => ({ ...row })), hashesBefore.map((row) => ({ ...row })));

      await login(user.username, NEW_PASSWORD).expect(200);
      await login(user.username, PASSWORD).expect(401);
    });

    test('closes every other session and its sockets, keeps the current one', async () => {
      const user = await createUserWithSession('pw_sessions', { password: PASSWORD });
      const secondSession = await createSession(user.id);
      const thirdSession = await createSession(user.id);
      // сокеты без setup_user: личная комната нужна уже при подключении
      const currentSocket = await sockets.connect(user.session);
      const secondSocket = await sockets.connect(secondSession);

      const dropped = waitFor(secondSocket, 'disconnect');
      const response = await change(user, { current_password: PASSWORD, password: NEW_PASSWORD }).expect(200);

      assert.strictEqual(response.body.revoked_sessions, 2);
      await dropped;
      assert.strictEqual(currentSocket.connected, true);
      assert.strictEqual(await sessionCount(user), 1);

      await api.get(url(`/${user.public_id}`)).set(...cookie(user.session)).expect(200);
      for (const closed of [secondSession, thirdSession]) {
        await api.get(url(`/${user.public_id}`)).set(...cookie(closed)).expect(401);
      }
    });

    test('a wrong current password gets 400 and changes nothing', async () => {
      const user = await createUserWithSession('pw_wrong', { password: PASSWORD });
      await createSession(user.id);

      const response = await change(user, { current_password: 'WrongPassword123!', password: NEW_PASSWORD }).expect(400);

      assert.strictEqual(response.body.message, 'Current password is incorrect');
      assert.strictEqual(await sessionCount(user), 2);
      await login(user.username, PASSWORD).expect(200);
    });

    test('missing fields, the same password, a weak one or a mismatching repeat get 400', async () => {
      const user = await createUserWithSession('pw_invalid', { password: PASSWORD });

      assert.strictEqual((await change(user, { password: NEW_PASSWORD }).expect(400)).body.message, 'Missing required field');
      assert.strictEqual((await change(user, { current_password: PASSWORD }).expect(400)).body.message, 'Missing required field');
      assert.strictEqual(
        (await change(user, { current_password: PASSWORD, password: PASSWORD }).expect(400)).body.message,
        'New password must differ from the current one',
      );
      for (const weak of ['short', 'has spaces in it 123']) {
        assert.strictEqual((await change(user, { current_password: PASSWORD, password: weak }).expect(400)).body.message, 'Validation error');
      }
      const mismatch = await change(user, { current_password: PASSWORD, password: NEW_PASSWORD, repeated_password: 'Different1234567!' }).expect(400);
      assert.strictEqual(mismatch.body.message, 'Validation error');
      assert.strictEqual((await change(user, {}).expect(400)).body.message, 'No valid fields to update or insert');

      await login(user.username, PASSWORD).expect(200); // ничего не изменилось
    });

    test('someone else’s id gets 403', async () => {
      const victim = await createUserWithSession('pw_victim', { password: PASSWORD });
      const attacker = await createUserWithSession('pw_attacker', { password: PASSWORD });

      await change(victim, { current_password: PASSWORD, password: NEW_PASSWORD }, attacker.session).expect(403);

      await login(victim.username, PASSWORD).expect(200);
    });
  });

  describe('PUT /users/access/user/:public_id', () => {
    const put = (target, session, body) =>
      api.put(url(`/access/user/${target.public_id}`)).set(...cookie(session)).send(body);

    test('the owner can restrict a user: 200, the account is blocked and live sockets are dropped', async () => {
      const target = await createUserWithSession('access_target');
      const socket = await sockets.login(target.session);

      const dropped = waitFor(socket, 'disconnect');
      const response = await put(target, ivanSession, { restricted: true, restrict_reason: 'spam' }).expect(200);
      assert.strictEqual(response.body.restricted, true);
      assert.strictEqual(response.body.public_id, target.public_id);

      await dropped;
      const blocked = await api.get(url(`/${target.public_id}`)).set(...cookie(target.session)).expect(403);
      assert.strictEqual(blocked.body.message, 'Account suspended');

      await put(target, ivanSession, { restricted: false }).expect(200);
      await api.get(url(`/${target.public_id}`)).set(...cookie(target.session)).expect(200);
    });

    test('regular users cannot use it', async () => {
      const target = await createUserWithSession('access_denied_target');

      const response = await put(target, annaSession, { restricted: true }).expect(403);

      assert.strictEqual(response.body.message, 'Access denied: You do not have enough privileges');
    });

    test('a med-admin manages users below their rank only', async () => {
      const admin = await createUserWithSession('access_med', { role: 'med-admin' });
      const peer = await createUserWithSession('access_peer', { role: 'med-admin' });
      const regular = await createUserWithSession('access_regular');

      // обычного пользователя можно ограничить и повысить до low-admin
      await put(regular, admin.session, { restricted: true }).expect(200);
      await put(regular, admin.session, { restricted: false, role: 'low-admin' }).expect(200);

      // но не равного, не владельца, не себя, и нельзя выдать роль не ниже своей
      for (const [target, body] of [
        [peer, { restricted: true }],
        [{ public_id: ivan.public_id }, { restricted: true }],
        [admin, { role: 'owner' }],
        [regular, { role: 'owner' }],
        [regular, { role: 'med-admin' }],
      ]) {
        const response = await put(target, admin.session, body).expect(403);
        assert.strictEqual(response.body.message, 'Access denied: You cannot manage this user');
      }
    });

    test('validation: unknown role 400, unknown field 400, unknown user 404', async () => {
      const target = await createUserWithSession('access_validation');

      await put(target, ivanSession, { role: 'god' }).expect(400);

      const field = await put(target, ivanSession, { username: 'x' }).expect(400);
      assert.strictEqual(field.body.message, 'Invalid field: username');

      await put({ public_id: '018f0000-0000-7000-8000-000000000000' }, ivanSession, { restricted: true }).expect(404);
    });
  });

  describe('DELETE /users/delete_self/:public_id', () => {
    test('soft-deletes the user even if they have chats and contacts, and closes their sessions', async () => {
      const user = await createUserWithSession('delete_me');
      const bystander = await createUserWithSession('delete_bystander');

      // у пользователя есть участие в чате и свой контакт — жёсткое удаление упало бы на внешних ключах
      await postgreSql`INSERT INTO chat.chats_members (chat_id, user_id) VALUES (${seeded.chats[1].id}, ${user.id})`;
      await postgreSql`
        INSERT INTO chat.contacts (owner_id, user_id, first_name, email)
        VALUES (${user.id}, ${bystander.id}, 'Someone', 'someone@example.com')
      `;
      const socket = await sockets.login(user.session);

      const dropped = waitFor(socket, 'disconnect');
      const response = await api.delete(url(`/delete_self/${user.public_id}`)).set(...cookie(user.session)).expect(200);

      assert.strictEqual(response.body.message, 'User was deleted (temporary)');
      assert.strictEqual(response.body.deletedUser.deleted, true);
      assert.strictEqual(response.body.deletedUser.password_hash, undefined);
      await dropped;

      const [row] = await postgreSql`SELECT deleted FROM chat.users WHERE id = ${user.id}`;
      assert.strictEqual(row.deleted, true);
      assert.strictEqual((await postgreSql`SELECT 1 FROM chat.sessions WHERE user_id = ${user.id}`).length, 0);

      const after = await api.get(url(`/${bystander.public_id}`)).set(...cookie(user.session)).expect(401);
      assert.strictEqual(after.body.message, 'Session invalid');
      await api.get(url(`/${bystander.public_id}`)).set(...cookie(bystander.session)).expect(200);
    });

    test('someone else’s id gets 403', async () => {
      const victim = await createUserWithSession('delete_victim');

      await api.delete(url(`/delete_self/${victim.public_id}`)).set(...cookie(annaSession)).expect(403);

      const [row] = await postgreSql`SELECT deleted FROM chat.users WHERE id = ${victim.id}`;
      assert.strictEqual(row.deleted, false);
    });
  });
});

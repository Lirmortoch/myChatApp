import assert from 'node:assert';
import { describe, test, before, after } from 'node:test';

import app from '../app.js';
import postgreSql from '../db.js';
import { PASSWORD, cookie, createUser } from './utils/helpers.js';
import seed from './utils/seed.js';
import { startTestServer } from './utils/testServer.js';

describe('auth', () => {
  let server;
  let api;
  let user;

  const login = (body) => api.post('/api/marazam/auth/user/login').send(body);
  const sessionsOf = async (user_id) =>
    postgreSql`SELECT identifier FROM chat.sessions WHERE user_id = ${user_id}`;

  before(async () => {
    await seed();
    server = await startTestServer();
    api = server.api;

    user = await createUser('login_user', { password: PASSWORD });
  });

  after(async () => {
    await server.close();
    await postgreSql.end();
  });

  describe('POST /auth/user/login', () => {
    test('valid credentials: 200, user in the body, session cookie and a session row', async () => {
      const response = await login({ username: user.username, password: PASSWORD }).expect(200);

      assert.deepStrictEqual(response.body, {
        message: 'Login successful',
        user: { public_id: user.public_id, username: user.username },
      });

      const setCookie = response.headers['set-cookie'].find((value) => value.startsWith('identifier='));
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Strict/);

      const identifier = setCookie.split(';')[0].split('=')[1];
      const sessions = await sessionsOf(user.id);
      assert.ok(sessions.some((session) => session.identifier === identifier));

      // кука рабочая: по ней проходит защищённый роут
      await api.get(`/api/marazam/users/${user.public_id}`).set(...cookie(identifier)).expect(200);
    });

    test('wrong password and unknown user get the same 401', async () => {
      const wrongPassword = await login({ username: user.username, password: 'WrongPassword123!' }).expect(401);
      const unknownUser = await login({ username: 'nobody_here', password: PASSWORD }).expect(401);

      assert.strictEqual(wrongPassword.body.message, 'Invalid username or password');
      assert.deepStrictEqual(unknownUser.body, wrongPassword.body);
      assert.strictEqual(wrongPassword.headers['set-cookie'], undefined);
    });

    test('restricted and deleted accounts get 403 and no session', async () => {
      for (const options of [{ restricted: true }, { deleted: true }]) {
        const blocked = await createUser(`blocked_${Object.keys(options)[0]}`, { ...options, password: PASSWORD });

        const response = await login({ username: blocked.username, password: PASSWORD }).expect(403);

        assert.strictEqual(response.body.message, 'Account suspended');
        assert.strictEqual((await sessionsOf(blocked.id)).length, 0);
      }
    });

    test('validation errors get 400 with details', async () => {
      const shortPassword = await login({ username: user.username, password: 'short' }).expect(400);

      assert.strictEqual(shortPassword.body.message, 'Validation error');
      assert.ok(shortPassword.body.details.length > 0);
    });

    test('missing or unexpected fields get 400', async () => {
      const extra = await login({ username: user.username, password: PASSWORD, role: 'owner' }).expect(400);
      assert.strictEqual(extra.body.message, 'Invalid field: role');

      await login({}).expect(400);
      await api.post('/api/marazam/auth/user/login').expect(400);

      const noUsername = await login({ password: PASSWORD }).expect(400);
      assert.strictEqual(noUsername.body.message, 'Missing required field');
    });

    test('the session IP and User-Agent come from the request, not from the body', async () => {
      // клиент больше не присылает sessionData: поле отвергается, а не принимается на веру
      const spoofed = await login({
        username: user.username,
        password: PASSWORD,
        sessionData: { ip_address: '6.6.6.6', user_agent: 'forged' },
      }).expect(400);
      assert.strictEqual(spoofed.body.message, 'Invalid field: sessionData');

      const response = await login({ username: user.username, password: PASSWORD })
        .set('User-Agent', 'MyBrowser/1.0')
        .expect(200);
      const identifier = response.headers['set-cookie'][0].split(';')[0].split('=')[1];

      const [row] = await postgreSql`SELECT host(ip_address) AS ip, user_agent FROM chat.sessions WHERE identifier = ${identifier}`;
      assert.match(row.ip, /127\.0\.0\.1$/);
      assert.strictEqual(row.user_agent, 'MyBrowser/1.0');
    });

    test('X-Forwarded-For is ignored unless the proxy is trusted', async () => {
      const ipOf = async (response) => {
        const identifier = response.headers['set-cookie'][0].split(';')[0].split('=')[1];
        const [row] = await postgreSql`SELECT host(ip_address) AS ip FROM chat.sessions WHERE identifier = ${identifier}`;
        return row.ip;
      };
      const loginVia = () =>
        login({ username: user.username, password: PASSWORD }).set('X-Forwarded-For', '203.0.113.7').expect(200);

      assert.match(await ipOf(await loginVia()), /127\.0\.0\.1$/); // подделка заголовка не проходит

      app.set('trust proxy', true); // как при TRUST_PROXY=true за nginx
      try {
        assert.strictEqual(await ipOf(await loginVia()), '203.0.113.7');
      } finally {
        app.set('trust proxy', false);
      }
    });
  });

  describe('DELETE /auth/user/logout', () => {
    test('removes the session and clears the cookie', async () => {
      const loggedIn = await login({ username: user.username, password: PASSWORD }).expect(200);
      const identifier = loggedIn.headers['set-cookie'][0].split(';')[0].split('=')[1];

      const response = await api.delete('/api/marazam/auth/user/logout').set(...cookie(identifier)).expect(200);
      assert.deepStrictEqual(response.body, { message: 'Logged out' });
      assert.match(response.headers['set-cookie'][0], /^identifier=;/);

      const sessions = await sessionsOf(user.id);
      assert.ok(!sessions.some((session) => session.identifier === identifier));

      const after = await api.get(`/api/marazam/users/${user.public_id}`).set(...cookie(identifier)).expect(401);
      assert.strictEqual(after.body.message, 'Session invalid');
    });

    test('requires a session', async () => {
      await api.delete('/api/marazam/auth/user/logout').expect(401);
    });
  });

  test('unknown routes get a JSON 404', async () => {
    const response = await api.get('/api/marazam/nothing-here').expect(404);

    assert.deepStrictEqual(response.body, { message: 'Route not found' });
  });
});

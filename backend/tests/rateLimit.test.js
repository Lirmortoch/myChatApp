import assert from 'node:assert';
import { describe, test, before, after } from 'node:test';
import express from 'express';
import supertest from 'supertest';

import postgreSql from '../db.js';
import { errorHandler } from '../utils/errorHandler.js';
import { createLimiter } from '../utils/rateLimiters.js';
import { PASSWORD, cookie, createUser, createUserWithSession } from './utils/helpers.js';
import seed from './utils/seed.js';
import { startTestServer } from './utils/testServer.js';

describe('rate limits', () => {
  let server;
  let api;
  let user;

  const login = (password) =>
    api.post('/api/marazam/auth/user/login').send({ username: user.username, password });
  const signup = (name) =>
    api.post('/api/marazam/users/signup').send({
      first_name: 'Roberto',
      username: name,
      email: `${name}@example.com`,
      password: PASSWORD,
    });

  before(async () => {
    await seed();
    process.env.ENABLE_RATE_LIMIT = '1'; // в тестах лимиты по умолчанию выключены
    server = await startTestServer();
    api = server.api;
    user = await createUser('limited_user', { password: PASSWORD });
  });

  after(async () => {
    delete process.env.ENABLE_RATE_LIMIT;
    await server.close();
    await postgreSql.end();
  });

  test('a limiter answers 429 in the common error format with Retry-After', async () => {
    const app = express();
    app.use(createLimiter({ limit: 3, skip: () => false }));
    app.get('/', (req, res) => res.json({ ok: true }));
    app.use(errorHandler);
    const small = supertest(app);

    for (let i = 0; i < 3; i += 1) await small.get('/').expect(200);

    const blocked = await small.get('/').expect(429);
    assert.deepStrictEqual(blocked.body, { message: 'Too many requests, please try again later' });
    assert.ok(Number(blocked.headers['retry-after']) > 0, 'Retry-After is set');
  });

  test('login: only failed attempts count, the 11th failure in a window is blocked — even with the right password', async () => {
    for (let i = 0; i < 12; i += 1) await login(PASSWORD).expect(200); // удачные входы лимит не тратят

    for (let i = 0; i < 10; i += 1) await login('WrongPassword123!').expect(401);

    const blocked = await login(PASSWORD).expect(429);
    assert.strictEqual(blocked.body.message, 'Too many requests, please try again later');
  });

  test('signup: at most 10 accounts per hour from one address', async () => {
    for (let i = 0; i < 10; i += 1) await signup(`limited_signup_${i}`).expect(201);

    await signup('limited_signup_11').expect(429);
    const [row] = await postgreSql`SELECT 1 FROM chat.users WHERE username = 'limited_signup_11'`;
    assert.strictEqual(row, undefined);
  });

  test('changing the password: 10 failed attempts per window, then 429', async () => {
    const owner = await createUserWithSession('limited_pw', { password: PASSWORD });
    const change = (current) =>
      api
        .put(`/api/marazam/users/password/user/${owner.public_id}`)
        .set(...cookie(owner.session))
        .send({ current_password: current, password: 'BrandNewPassw0rd!' });

    for (let i = 0; i < 10; i += 1) await change('WrongPassword123!').expect(400);

    const blocked = await change(PASSWORD).expect(429);
    assert.strictEqual(blocked.body.message, 'Too many requests, please try again later');
  });

  // Последним: после него весь /api с этого адреса заблокирован
  test('the whole API has a generous overall limit (600 per 10 minutes)', async () => {
    let blocked;
    let requests = 0;

    while (!blocked && requests < 700) {
      const batch = await Promise.all(Array.from({ length: 50 }, () => api.get('/api/marazam/nothing-here')));
      requests += batch.length;
      blocked = batch.find((response) => response.status === 429);
    }

    assert.ok(blocked, 'the limit kicks in');
    assert.ok(requests > 500, `not before ~600 requests (blocked within ${requests})`);
    assert.strictEqual(blocked.body.message, 'Too many requests, please try again later');
  });
});

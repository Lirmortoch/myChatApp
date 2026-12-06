import assert from 'node:assert';
import { describe, test, before, after } from 'node:test';

import postgreSql from '../db.js';
import { allowedOrigins } from '../utils/cors.js';
import { cookie, png } from './utils/helpers.js';
import seed from './utils/seed.js';
import { startTestServer } from './utils/testServer.js';

const ALLOWED = allowedOrigins[0];
const FOREIGN = 'http://evil.example';

describe('CORS', () => {
  let server;
  let api;
  let ivanSession;

  before(async () => {
    const data = await seed();
    ivanSession = data.session.identifier;
    server = await startTestServer();
    api = server.api;
  });

  after(async () => {
    await server.close();
    await postgreSql.end();
  });

  test('an allowed origin gets its own origin back, with credentials allowed', async () => {
    const response = await api.get('/api/marazam/users').set('Origin', ALLOWED).set(...cookie(ivanSession)).expect(200);

    assert.strictEqual(response.headers['access-control-allow-origin'], ALLOWED);
    assert.strictEqual(response.headers['access-control-allow-credentials'], 'true');
    assert.match(response.headers.vary, /Origin/);
  });

  test('the headers fetch() needs to read are exposed', async () => {
    const response = await api.get('/api/marazam/users').set('Origin', ALLOWED).set(...cookie(ivanSession));

    const exposed = response.headers['access-control-expose-headers'];
    for (const header of ['Content-Disposition', 'Retry-After']) assert.match(exposed, new RegExp(header));
  });

  test('a foreign origin gets no CORS headers, so the browser blocks the response', async () => {
    const response = await api.get('/api/marazam/users').set('Origin', FOREIGN).set(...cookie(ivanSession));

    assert.strictEqual(response.headers['access-control-allow-origin'], undefined);
    assert.strictEqual(response.headers['access-control-allow-credentials'], undefined);
  });

  test('requests without an Origin (curl, same-origin) are not affected', async () => {
    const response = await api.get('/api/marazam/users').set(...cookie(ivanSession)).expect(200);

    assert.strictEqual(response.headers['access-control-allow-origin'], undefined);
  });

  test('a preflight for a write request is answered with 204 and the allowed methods, headers and cache time', async () => {
    const response = await api
      .options('/api/marazam/chats/some-id')
      .set('Origin', ALLOWED)
      .set('Access-Control-Request-Method', 'PUT')
      .set('Access-Control-Request-Headers', 'content-type')
      .expect(204);

    assert.strictEqual(response.headers['access-control-allow-origin'], ALLOWED);
    assert.strictEqual(response.headers['access-control-allow-credentials'], 'true');
    assert.match(response.headers['access-control-allow-methods'], /PUT/);
    assert.match(response.headers['access-control-allow-methods'], /DELETE/);
    assert.match(response.headers['access-control-allow-headers'], /content-type/i);
    assert.strictEqual(response.headers['access-control-max-age'], '600');
  });

  test('a preflight from a foreign origin gets no allow headers', async () => {
    const response = await api
      .options('/api/marazam/chats/some-id')
      .set('Origin', FOREIGN)
      .set('Access-Control-Request-Method', 'DELETE');

    assert.strictEqual(response.headers['access-control-allow-origin'], undefined);
    assert.strictEqual(response.headers['access-control-allow-methods'], undefined);
  });

  test('errors carry CORS headers too, so the frontend can read them', async () => {
    const unauthorized = await api.get('/api/marazam/users').set('Origin', ALLOWED).expect(401);
    assert.strictEqual(unauthorized.headers['access-control-allow-origin'], ALLOWED);
    assert.strictEqual(unauthorized.body.message, 'Authentication required');

    const missing = await api.get('/api/marazam/nothing-here').set('Origin', ALLOWED).expect(404);
    assert.strictEqual(missing.headers['access-control-allow-origin'], ALLOWED);
  });

  test('uploaded files can be fetched cross-origin too', async () => {
    const signup = await api
      .post('/api/marazam/users/signup')
      .field('first_name', 'Roberto')
      .field('username', 'cors_avatar')
      .field('email', 'cors_avatar@example.com')
      .field('password', 'CorrectHorse123!')
      .attach('avatar', await png(), 'a.png')
      .expect(201);

    const response = await api.get(signup.body.usersAvatar.photo.file_url).set('Origin', ALLOWED).expect(200);

    assert.strictEqual(response.headers['access-control-allow-origin'], ALLOWED);
    assert.strictEqual(response.headers['cross-origin-resource-policy'], 'cross-origin');
  });

  test('the socket.io handshake follows the same rules (credentials allowed for the frontend)', async () => {
    const handshake = (origin) => api.get('/socket.io/').query({ EIO: 4, transport: 'polling' }).set('Origin', origin);

    const allowed = await handshake(ALLOWED).expect(200);
    assert.strictEqual(allowed.headers['access-control-allow-origin'], ALLOWED);
    assert.strictEqual(allowed.headers['access-control-allow-credentials'], 'true');

    const foreign = await handshake(FOREIGN);
    assert.strictEqual(foreign.headers['access-control-allow-origin'], undefined);
  });
});

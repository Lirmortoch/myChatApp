import assert from 'node:assert';
import { describe, test, before, after } from 'node:test';
import express from 'express';
import Joi from 'joi';
import supertest from 'supertest';

import postgreSql from '../db.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { errorHandler, normalizeError, notFoundHandler } from '../utils/errorHandler.js';
import seed from './utils/seed.js';

const buildApp = () => {
  const app = express();
  app.use(express.json());

  app.get('/not-found', () => {
    throw new NotFoundError('Chat not found');
  });
  app.get('/forbidden-async', async () => {
    throw new ForbiddenError('Nope');
  });
  app.get('/conflict', () => {
    throw new ConflictError('Already done');
  });
  app.get('/validation', () => {
    throw new ValidationError('Bad data', ['"name" is required']);
  });
  app.get('/joi', () => {
    const { error } = Joi.object({ name: Joi.string().required() }).validate({}, { abortEarly: false });
    throw error;
  });
  app.get('/postgres/:code', (req) => {
    throw Object.assign(new Error('pg error with internal details'), {
      code: req.params.code,
      constraint_name: req.query.constraint,
    });
  });
  app.get('/unexpected', () => {
    throw new Error('relation "chat.secret_table" does not exist');
  });
  app.post('/echo', (req, res) => res.json(req.body));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

describe('errorHandler (express)', () => {
  const api = supertest(buildApp());

  test('AppError keeps its status and message', async () => {
    const response = await api.get('/not-found').expect(404);

    assert.deepStrictEqual(response.body, { message: 'Chat not found' });
  });

  test('errors from async handlers are caught (Express 5)', async () => {
    const response = await api.get('/forbidden-async').expect(403);

    assert.strictEqual(response.body.message, 'Nope');
  });

  test('409 for ConflictError', async () => {
    await api.get('/conflict').expect(409);
  });

  test('validation details are returned', async () => {
    const response = await api.get('/validation').expect(400);

    assert.deepStrictEqual(response.body, { message: 'Bad data', details: ['"name" is required'] });
  });

  test('Joi errors become 400 with details', async () => {
    const response = await api.get('/joi').expect(400);

    assert.strictEqual(response.body.message, 'Validation failed');
    assert.deepStrictEqual(response.body.details, ['"name" is required']);
  });

  test('unknown errors become 500 and do not leak details', async () => {
    const response = await api.get('/unexpected').expect(500);

    assert.deepStrictEqual(response.body, { message: 'Internal server error' });
  });

  test('postgres errors are mapped to HTTP statuses', async () => {
    const cases = [
      ['23505', 409, 'Resource already exists'],
      ['23503', 409, 'Related resource conflict'],
      ['23502', 400, 'Missing required field'],
      ['22P02', 400, 'Invalid input format'],
      ['22001', 400, 'Value is too long'],
    ];

    for (const [code, status, message] of cases) {
      const response = await api.get(`/postgres/${code}`).expect(status);

      assert.strictEqual(response.body.message, message, `pg code ${code}`);
    }
  });

  test('known constraints get a specific message', async () => {
    const response = await api.get('/postgres/23505?constraint=users_unique_1').expect(409);

    assert.strictEqual(response.body.message, 'Email already registered');
  });

  test('invalid JSON body gets 400', async () => {
    const response = await api
      .post('/echo')
      .set('Content-Type', 'application/json')
      .send('{"broken":')
      .expect(400);

    assert.strictEqual(response.body.message, 'Invalid JSON');
  });

  test('unknown route gets JSON 404', async () => {
    const response = await api.get('/no-such-route').expect(404);

    assert.deepStrictEqual(response.body, { message: 'Route not found' });
  });
});

// Настоящие ошибки postgres.js: проверяем, что маппинг опирается на реальные поля
describe('errorHandler (real postgres errors)', () => {
  let users;

  before(async () => {
    ({ users } = await seed());
  });

  after(async () => {
    await postgreSql.end();
  });

  const catchError = async (query) => {
    try {
      await query;
    } catch (err) {
      return err;
    }

    return assert.fail('query was expected to fail');
  };

  test('duplicate username → 409 "Username already taken"', async () => {
    const err = await catchError(postgreSql`
      INSERT INTO chat.users (first_name, username, password_hash, email)
      VALUES ('Dup', ${users[0].username}, 'x', 'dup1@example.com')
    `);
    const normalized = normalizeError(err);

    assert.strictEqual(normalized.statusCode, 409);
    assert.strictEqual(normalized.message, 'Username already taken');
  });

  test('duplicate email → 409 "Email already registered"', async () => {
    const err = await catchError(postgreSql`
      INSERT INTO chat.users (first_name, username, password_hash, email)
      VALUES ('Dup', 'dup_user', 'x', 'ivan@example.com')
    `);
    const normalized = normalizeError(err);

    assert.strictEqual(normalized.statusCode, 409);
    assert.strictEqual(normalized.message, 'Email already registered');
  });

  test('already a chat member → 409', async () => {
    const [member] = await postgreSql`SELECT chat_id, user_id FROM chat.chats_members LIMIT 1`;
    const err = await catchError(postgreSql`
      INSERT INTO chat.chats_members (chat_id, user_id) VALUES (${member.chat_id}, ${member.user_id})
    `);
    const normalized = normalizeError(err);

    assert.strictEqual(normalized.statusCode, 409);
    assert.strictEqual(normalized.message, 'User is already a member of this chat');
  });

  test('foreign key violation → 409', async () => {
    const err = await catchError(postgreSql`
      INSERT INTO chat.chats_members (chat_id, user_id) VALUES (999999, ${users[0].id})
    `);

    assert.strictEqual(normalizeError(err).statusCode, 409);
  });

  test('not null violation → 400', async () => {
    const err = await catchError(postgreSql`
      INSERT INTO chat.users (first_name, password_hash, email) VALUES ('NoName', 'x', 'nn@example.com')
    `);

    assert.strictEqual(normalizeError(err).statusCode, 400);
    assert.strictEqual(normalizeError(err).message, 'Missing required field');
  });

  test('malformed uuid → 400', async () => {
    const err = await catchError(postgreSql`SELECT 1 FROM chat.chats WHERE public_id = ${'abc'}`);

    assert.strictEqual(normalizeError(err).statusCode, 400);
    assert.strictEqual(normalizeError(err).message, 'Invalid input format');
  });

  test('value longer than the column → 400', async () => {
    const err = await catchError(postgreSql`
      INSERT INTO chat.photos (file_url, file_type, file_name, width, height)
      VALUES ('/x.png', 'image/png', ${'a'.repeat(51)}, 800, 800)
    `);

    assert.strictEqual(normalizeError(err).statusCode, 400);
    assert.strictEqual(normalizeError(err).message, 'Value is too long');
  });

  test('undefined parameter is treated as a server bug (500)', async () => {
    const err = await catchError(postgreSql`SELECT ${undefined}::text`);

    assert.strictEqual(normalizeError(err).statusCode, 500);
  });
});

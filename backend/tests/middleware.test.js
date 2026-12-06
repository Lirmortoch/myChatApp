import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import { describe, test, before, after } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import supertest from 'supertest';

import postgreSql from '../db.js';
import { errorHandler, notFoundHandler } from '../utils/errorHandler.js';
import {
  checkUserAccess,
  checkUserPrivileges,
  checkChatAccess,
  checkMessageAccess,
  checkSelf,
  fieldWhiteList,
  userList,
} from '../utils/middleware.js';
import { createSession, createUser } from './utils/helpers.js';
import seed from './utils/seed.js';

// Мини-приложение: настоящие миддлвары + настоящая БД, без твоих роутеров
const buildApp = () => {
  const app = express();
  app.use(cookieParser());

  app.get('/me', checkUserAccess, (req, res) => res.json({ username: req.user.username }));
  app.get('/whoami', checkUserAccess, (req, res) => res.json(Object.keys(req.user)));
  app.get('/admin', checkUserAccess, checkUserPrivileges('owner', 'high-admin'), (req, res) =>
    res.json({ ok: true }),
  );
  app.get('/any-role', checkUserAccess, checkUserPrivileges(), (req, res) => res.json({ ok: true }));
  app.get('/chats/:public_id', checkUserAccess, checkChatAccess(), (req, res) =>
    res.json({ chat_id: req.chatInternalId, chat_public_id: req.chat_public_id }),
  );
  app.get('/chats/:public_id/owner', checkUserAccess, checkChatAccess('owner'), (req, res) =>
    res.json({ ok: true }),
  );
  app.get('/messages/:message_public_id', checkUserAccess, checkMessageAccess, (req, res) =>
    res.json({
      message_id: req.messageInternalId,
      chat_id: req.chatInternalId,
      chat_public_id: req.chat_public_id,
    }),
  );
  app.get('/self/:public_id', checkUserAccess, checkSelf, (req, res) => res.json({ ok: true }));
  app.put('/fields', express.json(), fieldWhiteList(userList), (req, res) =>
    res.json({ fields: req.fields }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

describe('auth and permission middleware', () => {
  const api = supertest(buildApp());
  const as = (identifier) => ['Cookie', `identifier=${identifier}`];

  let ivan; // owner, участник обоих чатов
  let anna; // user, в групповом чате с ролью user
  let privateChat;
  let groupChat;
  let messages;
  let ivanSession;
  let annaSession;

  before(async () => {
    const data = await seed();

    [ivan, anna] = data.users;
    [privateChat, groupChat] = data.chats;
    messages = data.messages;

    ivanSession = data.session.identifier;
    annaSession = await createSession(anna.id);
  });

  after(async () => {
    await postgreSql.end();
  });

  describe('checkUserAccess', () => {
    test('401 without cookie', async () => {
      const response = await api.get('/me').expect(401);

      assert.strictEqual(response.body.message, 'Authentication required');
    });

    test('401 for unknown session', async () => {
      const response = await api
        .get('/me')
        .set(...as(randomUUID()))
        .expect(401);

      assert.strictEqual(response.body.message, 'Session invalid');
    });

    test('401 (not 500) for a malformed identifier', async () => {
      const response = await api
        .get('/me')
        .set(...as('not-a-uuid'))
        .expect(401);

      assert.strictEqual(response.body.message, 'Session invalid');
    });

    test('401 for expired session', async () => {
      const expired = await createSession(ivan.id, '-1 hour');

      const response = await api.get('/me').set(...as(expired)).expect(401);

      assert.strictEqual(response.body.message, 'Session expired');
    });

    test('403 for restricted and deleted users', async () => {
      const restricted = await createUser('restricted_user', { restricted: true });
      const deleted = await createUser('deleted_user', { deleted: true });

      for (const user of [restricted, deleted]) {
        const identifier = await createSession(user.id);
        const response = await api.get('/me').set(...as(identifier)).expect(403);

        assert.strictEqual(response.body.message, 'Account suspended');
      }
    });

    test('request.user never carries the password hash', async () => {
      const response = await api.get('/whoami').set(...as(ivanSession)).expect(200);

      assert.ok(response.body.includes('public_id'));
      assert.ok(!response.body.includes('password_hash'));
    });

    test('200 and request.user for a valid session', async () => {
      const response = await api.get('/me').set(...as(ivanSession)).expect(200);

      assert.strictEqual(response.body.username, ivan.username);
    });
  });

  describe('checkUserPrivileges', () => {
    test('role from the list passes', async () => {
      await api.get('/admin').set(...as(ivanSession)).expect(200);
    });

    test('role outside the list gets 403', async () => {
      const response = await api.get('/admin').set(...as(annaSession)).expect(403);

      assert.strictEqual(
        response.body.message,
        'Access denied: You do not have enough privileges',
      );
    });

    test('without roles any active user passes', async () => {
      await api.get('/any-role').set(...as(annaSession)).expect(200);
    });
  });

  describe('checkChatAccess', () => {
    test('member passes and gets internal id on the request', async () => {
      const response = await api
        .get(`/chats/${privateChat.public_id}`)
        .set(...as(annaSession))
        .expect(200);

      assert.strictEqual(response.body.chat_id, privateChat.id);
      assert.strictEqual(response.body.chat_public_id, privateChat.public_id);
    });

    test('non-member gets 403', async () => {
      const outsider = await createUser('chat_outsider');
      const identifier = await createSession(outsider.id);

      const response = await api
        .get(`/chats/${privateChat.public_id}`)
        .set(...as(identifier))
        .expect(403);

      assert.strictEqual(response.body.message, 'Access denied: You are not a member of this chat');
    });

    test('400 for a malformed chat id in the url', async () => {
      const response = await api.get('/chats/123').set(...as(ivanSession)).expect(400);

      assert.strictEqual(response.body.message, 'Invalid input format');
    });

    test('chat role is checked', async () => {
      await api.get(`/chats/${groupChat.public_id}/owner`).set(...as(ivanSession)).expect(200);

      const response = await api
        .get(`/chats/${groupChat.public_id}/owner`)
        .set(...as(annaSession))
        .expect(403);

      assert.strictEqual(
        response.body.message,
        'Access denied: You do not have enough privileges',
      );
    });

    test('restricted chat member gets 403', async () => {
      await postgreSql`
        UPDATE chat.chats_members SET restricted = true
        WHERE chat_id = ${privateChat.id} AND user_id = ${anna.id}
      `;

      try {
        await api.get(`/chats/${privateChat.public_id}`).set(...as(annaSession)).expect(403);
      } finally {
        await postgreSql`
          UPDATE chat.chats_members SET restricted = false
          WHERE chat_id = ${privateChat.id} AND user_id = ${anna.id}
        `;
      }
    });
  });

  describe('checkMessageAccess', () => {
    test('author passes; message and chat ids are put on the request', async () => {
      const response = await api
        .get(`/messages/${messages[0].public_id}`)
        .set(...as(ivanSession))
        .expect(200);

      assert.deepStrictEqual(response.body, {
        message_id: messages[0].id,
        chat_id: privateChat.id,
        chat_public_id: privateChat.public_id,
      });
    });

    test('an author who is no longer a member of the chat gets 403', async () => {
      const writer = await createUser('removed_writer');
      const identifier = await createSession(writer.id);
      await postgreSql`INSERT INTO chat.chats_members (chat_id, user_id) VALUES (${groupChat.id}, ${writer.id})`;
      const [message] = await postgreSql`
        INSERT INTO chat.messages (chat_id, sender_id, message) VALUES (${groupChat.id}, ${writer.id}, 'old') RETURNING public_id
      `;
      await postgreSql`DELETE FROM chat.chats_members WHERE chat_id = ${groupChat.id} AND user_id = ${writer.id}`;

      const response = await api.get(`/messages/${message.public_id}`).set(...as(identifier)).expect(403);

      assert.strictEqual(response.body.message, 'Access denied');
    });

    test('someone else’s message gets 403', async () => {
      const response = await api
        .get(`/messages/${messages[1].public_id}`)
        .set(...as(ivanSession))
        .expect(403);

      assert.strictEqual(response.body.message, 'Access denied');
    });

    test('unknown message gets 404', async () => {
      const response = await api
        .get(`/messages/${randomUUID()}`)
        .set(...as(ivanSession))
        .expect(404);

      assert.strictEqual(response.body.message, 'Message not found');
    });

    test('malformed message id gets 400', async () => {
      await api.get('/messages/abc').set(...as(ivanSession)).expect(400);
    });
  });

  describe('checkSelf', () => {
    test('passes only for the user’s own public_id', async () => {
      await api.get(`/self/${ivan.public_id}`).set(...as(ivanSession)).expect(200);

      const response = await api.get(`/self/${anna.public_id}`).set(...as(ivanSession)).expect(403);
      assert.strictEqual(response.body.message, 'Access denied');
    });
  });

  describe('fieldWhiteList', () => {
    test('allowed fields pass and are stored on the request', async () => {
      const response = await api
        .put('/fields')
        .send({ first_name: 'Roberto', user_about: 'hi' })
        .expect(200);

      assert.deepStrictEqual(response.body.fields, ['first_name', 'user_about']);
    });

    test('unknown field gets 400', async () => {
      const response = await api.put('/fields').send({ first_name: 'Roberto', role: 'owner' }).expect(400);

      assert.strictEqual(response.body.message, 'Invalid field: role');
    });

    test('empty body gets 400', async () => {
      const response = await api.put('/fields').send({}).expect(400);

      assert.strictEqual(response.body.message, 'No valid fields to update or insert');
    });

    test('missing body gets 400', async () => {
      const response = await api.put('/fields').expect(400);

      assert.strictEqual(response.body.message, 'Request body is missing or invalid');
    });
  });
});

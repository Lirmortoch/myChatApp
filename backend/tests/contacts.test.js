import assert from 'node:assert';
import { describe, test, before, after } from 'node:test';

import postgreSql from '../db.js';
import { cookie, createSession, createUserWithSession, png, trackUploads } from './utils/helpers.js';
import seed from './utils/seed.js';
import { startTestServer } from './utils/testServer.js';

const url = (path = '') => `/api/marazam/contacts${path}`;
const UNKNOWN_UUID = '018f0000-0000-7000-8000-000000000000';

describe('contacts', () => {
  let server;
  let api;
  let ivan;
  let anna;
  let ivanSession;
  let annaSession;
  let seededContacts; // ivan → anna, anna → ivan

  const uploads = trackUploads();
  const as = (session) => cookie(session);

  const addContact = (session, fields) => api.post(url()).set(...as(session)).send(fields);
  const contactRow = async (public_id) => {
    const [row] = await postgreSql`SELECT first_name, last_name, phone_number, email FROM chat.contacts WHERE public_id = ${public_id}`;
    return row && { ...row };
  };
  const mainAvatars = async (public_id) =>
    (await postgreSql`
      SELECT ca.is_main FROM chat.contact_avatars ca
      JOIN chat.contacts c ON c.id = ca.contact_id
      WHERE c.public_id = ${public_id} ORDER BY ca.id
    `).map((row) => row.is_main);

  before(async () => {
    const data = await seed();
    [ivan, anna] = data.users;
    seededContacts = data.contacts;
    ivanSession = data.session.identifier;
    annaSession = await createSession(anna.id);

    server = await startTestServer();
    api = server.api;
  });

  after(async () => {
    await server.close();
    await postgreSql.end();
    uploads.cleanup();
  });

  describe('GET /contacts', () => {
    test('owner gets public ids; regular users get 403', async () => {
      const response = await api.get(url()).set(...as(ivanSession)).expect(200);
      assert.ok(response.body.length >= 2);
      assert.deepStrictEqual(Object.keys(response.body[0]), ['public_id']);

      await api.get(url()).set(...as(annaSession)).expect(403);
    });
  });

  describe('GET /contacts/user/:public_id', () => {
    test('own contacts with the referenced user and the avatar', async () => {
      const response = await api.get(url(`/user/${ivan.public_id}`)).set(...as(ivanSession)).expect(200);

      assert.strictEqual(response.body.length, 1);
      const [contact] = response.body;
      assert.strictEqual(contact.first_name, 'Анна');
      assert.strictEqual(contact.user_public_id, anna.public_id);
      assert.match(contact.avatar.url, /user2\.jpg$/);
    });

    test('someone else’s id gets 403', async () => {
      await api.get(url(`/user/${anna.public_id}`)).set(...as(ivanSession)).expect(403);
    });
  });

  describe('GET /contacts/:public_id', () => {
    test('the owner of the contact sees it with avatar histories', async () => {
      const response = await api.get(url(`/${seededContacts[0].public_id}`)).set(...as(ivanSession)).expect(200);

      assert.strictEqual(response.body.public_id, seededContacts[0].public_id);
      assert.strictEqual(response.body.user_public_id, anna.public_id);
      assert.strictEqual(response.body.custom_avatars_history.length, 1);
    });

    test('someone else’s contact is 404 — even for the owner role', async () => {
      await api.get(url(`/${seededContacts[1].public_id}`)).set(...as(ivanSession)).expect(404);
      await api.get(url(`/${seededContacts[0].public_id}`)).set(...as(annaSession)).expect(404);
    });

    test('404 for an unknown id, 400 for a malformed one', async () => {
      await api.get(url(`/${UNKNOWN_UUID}`)).set(...as(ivanSession)).expect(404);
      await api.get(url('/abc')).set(...as(ivanSession)).expect(400);
    });
  });

  describe('POST /contacts', () => {
    test('creates a contact; without a custom avatar the avatar is null', async () => {
      const target = await createUserWithSession('contact_target');

      const response = await addContact(ivanSession, {
        first_name: 'Target',
        last_name: 'Person',
        email: 'target@example.com',
        phone_number: '+12025550123',
        user_public_id: target.public_id,
      }).expect(201);

      const { insertedContactData, insertedContactAvatar } = response.body;
      assert.strictEqual(insertedContactData.first_name, 'Target');
      assert.strictEqual(insertedContactData.user_public_id, target.public_id);
      assert.strictEqual(insertedContactData.id, undefined);
      assert.strictEqual(insertedContactAvatar, null);
      assert.strictEqual((await contactRow(insertedContactData.public_id)).email, 'target@example.com');
    });

    test('optional fields may be omitted; the avatar falls back to the user’s own', async () => {
      // у ivan есть аватарка из seed
      const stranger = await createUserWithSession('contact_stranger');

      const response = await addContact(stranger.session, {
        first_name: 'Ivan',
        email: 'ivan@example.com',
        user_public_id: ivan.public_id,
      }).expect(201);

      assert.strictEqual(response.body.insertedContactData.last_name, '');
      assert.match(response.body.insertedContactAvatar.url, /user1\.jpg$/);
    });

    test('with a custom avatar (multipart)', async () => {
      const target = await createUserWithSession('contact_with_avatar');

      const response = await api
        .post(url())
        .set(...as(ivanSession))
        .field('first_name', 'Pictured')
        .field('email', 'pictured@example.com')
        .field('user_public_id', target.public_id)
        .attach('avatar', await png(), 'face.png')
        .expect(201);

      assert.match(response.body.insertedContactAvatar.url, /avatar-\d+-\d+\.png$/);
      assert.strictEqual(response.body.insertedContactAvatar.is_main, true);
    });

    test('a duplicate gets 409 and the uploaded file is cleaned up', async () => {
      const target = await createUserWithSession('contact_dup');
      const fields = { first_name: 'Dup', email: 'dup@example.com', user_public_id: target.public_id };
      await addContact(ivanSession, fields).expect(201);
      const filesBefore = uploads.added().length;

      const response = await api
        .post(url())
        .set(...as(ivanSession))
        .field('first_name', 'Dup')
        .field('email', 'dup@example.com')
        .field('user_public_id', target.public_id)
        .attach('avatar', await png(), 'face.png')
        .expect(409);

      assert.strictEqual(response.body.message, 'Contact already exists');
      assert.strictEqual(uploads.added().length, filesBefore);
    });

    test('validation and lookup errors', async () => {
      const target = await createUserWithSession('contact_errors');
      const valid = { first_name: 'Valid', email: 'valid@example.com', user_public_id: target.public_id };
      const post = (body) => addContact(ivanSession, body);

      const { email, ...withoutEmail } = valid;
      assert.strictEqual((await post(withoutEmail).expect(400)).body.message, 'Missing required field');

      const badEmail = await post({ ...valid, email: 'not-an-email' }).expect(400);
      assert.strictEqual(badEmail.body.message, 'Validation error');
      assert.ok(badEmail.body.details.length > 0);

      assert.strictEqual((await post({ ...valid, user_public_id: UNKNOWN_UUID }).expect(404)).body.message, 'User not found');
      assert.strictEqual((await post({ ...valid, user_public_id: 'abc' }).expect(400)).body.message, 'Invalid input format');
      assert.strictEqual((await post({ ...valid, user_public_id: ivan.public_id }).expect(400)).body.message, 'You cannot add yourself as a contact');
      assert.strictEqual((await post({ ...valid, owner_id: 1 }).expect(400)).body.message, 'Invalid field: owner_id');
      await api.post(url()).send(valid).expect(401);
    });
  });

  describe('PUT /contacts/:public_id', () => {
    let owner;
    let contact;

    before(async () => {
      owner = await createUserWithSession('contact_owner');
      const target = await createUserWithSession('contact_owner_target');
      const response = await addContact(owner.session, {
        first_name: 'Before',
        email: 'before@example.com',
        user_public_id: target.public_id,
      }).expect(201);
      contact = response.body.insertedContactData;
    });

    test('the owner updates the contact', async () => {
      const response = await api
        .put(url(`/${contact.public_id}`))
        .set(...as(owner.session))
        .send({ first_name: 'After', phone_number: '+12025550123' })
        .expect(200);

      assert.deepStrictEqual({ ...response.body }, {
        first_name: 'After',
        phone_number: '+12025550123',
        public_id: contact.public_id,
      });
      assert.strictEqual((await contactRow(contact.public_id)).first_name, 'After');
    });

    test('someone else’s contact gets 404 and stays unchanged', async () => {
      await api.put(url(`/${contact.public_id}`)).set(...as(annaSession)).send({ first_name: 'Hacked' }).expect(404);

      assert.strictEqual((await contactRow(contact.public_id)).first_name, 'After');
    });

    test('invalid input gets 400 (user_public_id cannot be changed)', async () => {
      const put = (body) => api.put(url(`/${contact.public_id}`)).set(...as(owner.session)).send(body);

      assert.strictEqual((await put({ user_public_id: ivan.public_id }).expect(400)).body.message, 'Invalid field: user_public_id');
      assert.strictEqual((await put({ email: 'nope' }).expect(400)).body.message, 'Validation error');
      assert.strictEqual((await put({}).expect(400)).body.message, 'No valid fields to update or insert');
      await put({ first_name: 'ab' }).expect(400);
    });
  });

  describe('PUT /contacts/contact/avatar/:public_id', () => {
    let owner;
    let contact;

    before(async () => {
      owner = await createUserWithSession('avatar_owner');
      const target = await createUserWithSession('avatar_target');
      const response = await addContact(owner.session, {
        first_name: 'Avatar',
        email: 'avatar@example.com',
        user_public_id: target.public_id,
      }).expect(201);
      contact = response.body.insertedContactData;
    });

    const upload = async (session, color = '#ff0000', id = contact.public_id) =>
      api.put(url(`/contact/avatar/${id}`)).set(...as(session)).attach('avatar', await png(600, 600, color), 'a.png');

    test('a new avatar becomes the only main one', async () => {
      const first = await upload(owner.session, '#ff0000');
      assert.strictEqual(first.status, 200);
      assert.strictEqual(first.body.is_main, true);
      assert.strictEqual(first.body.photo.width, 600);

      const second = await upload(owner.session, '#00ff00');
      assert.strictEqual(second.status, 200);

      assert.deepStrictEqual(await mainAvatars(contact.public_id), [false, true]);
    });

    test('a non-image, no file and someone else’s contact are rejected, with nothing left on disk', async () => {
      const filesBefore = uploads.added().length;

      const notImage = await api
        .put(url(`/contact/avatar/${contact.public_id}`))
        .set(...as(owner.session))
        .attach('avatar', Buffer.from('plain text'), 'a.png');
      assert.strictEqual(notImage.status, 400);
      assert.strictEqual(notImage.body.message, 'Avatar must be an image');

      await api.put(url(`/contact/avatar/${contact.public_id}`)).set(...as(owner.session)).expect(400);

      const foreign = await upload(annaSession);
      assert.strictEqual(foreign.status, 404);

      assert.strictEqual(uploads.added().length, filesBefore);
      assert.deepStrictEqual(await mainAvatars(contact.public_id), [false, true]);
    });
  });

  describe('DELETE /contacts/:public_id', () => {
    test('the owner deletes the contact; someone else cannot', async () => {
      const owner = await createUserWithSession('delete_owner');
      const target = await createUserWithSession('delete_target');
      const created = await addContact(owner.session, {
        first_name: 'Doomed',
        email: 'doomed@example.com',
        user_public_id: target.public_id,
      }).expect(201);
      const { public_id } = created.body.insertedContactData;

      await api.delete(url(`/${public_id}`)).set(...as(annaSession)).expect(404);
      assert.ok(await contactRow(public_id));

      const response = await api.delete(url(`/${public_id}`)).set(...as(owner.session)).expect(200);
      assert.strictEqual(response.body.first_name, 'Doomed');
      assert.strictEqual(await contactRow(public_id), undefined);

      await api.delete(url(`/${public_id}`)).set(...as(owner.session)).expect(404);
    });
  });
});

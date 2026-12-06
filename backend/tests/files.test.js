import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, before, after } from 'node:test';

import postgreSql from '../db.js';
import { AVATAR_MAX_SIZE, FILES_MAX_COUNT } from '../utils/multer.js';
import { PASSWORD, cookie, createSession, createUserWithSession, png, trackUploads } from './utils/helpers.js';
import seed from './utils/seed.js';
import { startTestServer } from './utils/testServer.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

describe('uploaded files', () => {
  let server;
  let api;
  let ivanSession;
  let annaSession;
  let anna;
  let chatId;
  let outsider;

  const uploads = trackUploads();
  const as = (session) => cookie(session);

  // Не async: нужен сам запрос supertest, чтобы работали .expect() и await
  const signupWithAvatar = (username, avatar, options = 'avatar.png') =>
    api
      .post('/api/marazam/users/signup')
      .field('first_name', 'Roberto')
      .field('username', username)
      .field('email', `${username}@example.com`)
      .field('password', PASSWORD)
      .attach('avatar', avatar, options);

  // сообщение с вложениями; files — [{ name, type, content }]
  const sendFiles = (session, files) => {
    const request = api.post(`/api/marazam/messages/chat/${chatId}`).set(...as(session));
    files.forEach(({ name, type, content }) => request.attach('files', content, { filename: name, contentType: type }));
    return request;
  };

  before(async () => {
    const data = await seed();
    anna = data.users[1];
    ivanSession = data.session.identifier;
    annaSession = await createSession(anna.id);
    outsider = await createUserWithSession('files_outsider');

    server = await startTestServer();
    api = server.api;

    const created = await api.post('/api/marazam/chats').set(...as(ivanSession)).send({ type: 'public-group', name: 'Files' });
    chatId = created.body.chat.chat_public_id;
    await postgreSql`
      INSERT INTO chat.chats_members (chat_id, user_id)
      SELECT id, ${anna.id} FROM chat.chats WHERE public_id = ${chatId}
    `;
  });

  after(async () => {
    await server.close();
    await postgreSql.end();
    uploads.cleanup();
  });

  describe('avatars', () => {
    test('the stored url is a web path and the file is served without a session', async () => {
      const image = await png();
      const signup = await signupWithAvatar('files_avatar', image).expect(201);

      const { file_url } = signup.body.usersAvatar.photo;
      assert.match(file_url, /^\/uploads\/avatars\/avatar-\d+-\d+\.png$/);

      const response = await api.get(file_url).expect(200);
      assert.match(response.headers['content-type'], /image\/png/);
      assert.strictEqual(response.headers['cross-origin-resource-policy'], 'cross-origin');
      assert.ok(response.body.equals(image), 'the same bytes come back');
    });

    test('the file extension comes from the validated type, not from the client’s file name', async () => {
      const signup = await signupWithAvatar('files_weird', await png(), { filename: 'weird.html', contentType: 'image/png' }).expect(201);

      assert.match(signup.body.usersAvatar.photo.file_url, /\.png$/);
    });

    test('only images are accepted, and nothing is left on disk otherwise', async () => {
      const filesBefore = uploads.added().length;

      const notImage = await signupWithAvatar('files_text', Buffer.from('hello'), { filename: 'a.txt', contentType: 'text/plain' }).expect(400);
      assert.strictEqual(notImage.body.message, 'Only JPEG, PNG, WebP and GIF images are allowed');

      const svg = await signupWithAvatar('files_svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { filename: 'a.svg', contentType: 'image/svg+xml' }).expect(400);
      assert.strictEqual(svg.body.message, 'Only JPEG, PNG, WebP and GIF images are allowed');

      assert.strictEqual(uploads.added().length, filesBefore);
    });

    test('a file over the size limit gets 413 and is not kept', async () => {
      const filesBefore = uploads.added().length;

      const response = await signupWithAvatar('files_big', Buffer.alloc(AVATAR_MAX_SIZE + 1), 'big.png');

      assert.strictEqual(response.status, 413);
      assert.strictEqual(response.body.message, 'File too large');
      assert.strictEqual(uploads.added().length, filesBefore);
    });

    test('path traversal does not reach other files', async () => {
      for (const attempt of ['..%2F..%2Fpackage.json', '%2e%2e%2f%2e%2e%2fpackage.json']) {
        const response = await api.get(`/uploads/avatars/${attempt}`);

        assert.notStrictEqual(response.status, 200, attempt);
        assert.ok(!JSON.stringify(response.body).includes('"scripts"'), attempt);
      }
    });
  });

  describe('attachments', () => {
    let message;

    before(async () => {
      const response = await sendFiles(ivanSession, [
        { name: 'note.txt', type: 'text/plain', content: Buffer.from('plain text') },
        { name: 'picture.png', type: 'image/png', content: await png(300, 300) },
        { name: 'page.html', type: 'text/html', content: Buffer.from('<script>alert(1)</script>') },
      ]).expect(201);
      message = response.body;
    });

    const urlOf = (name) => message.attachments.find((file) => file.name === name).url;

    test('members download files; the url from the message works as is', async () => {
      const response = await api.get(urlOf('note.txt')).set(...as(annaSession)).expect(200);

      assert.strictEqual(response.text, 'plain text');
      assert.match(response.headers['content-disposition'], /^attachment; filename="?note\.txt"?$/);
      assert.match(response.headers['cache-control'], /private/);
    });

    test('images are shown inline', async () => {
      const response = await api.get(urlOf('picture.png')).set(...as(annaSession)).expect(200);

      assert.match(response.headers['content-type'], /image\/png/);
      assert.strictEqual(response.headers['content-disposition'], undefined);
    });

    test('anything that is not an image is forced to download (an uploaded .html must not run)', async () => {
      const response = await api.get(urlOf('page.html')).set(...as(annaSession)).expect(200);

      assert.match(response.headers['content-disposition'], /^attachment/);
      assert.strictEqual(response.headers['x-content-type-options'], 'nosniff');
    });

    test('non-members, anonymous users and restricted members get nothing', async () => {
      const url = urlOf('note.txt');

      const byOutsider = await api.get(url).set(...as(outsider.session)).expect(404);
      assert.strictEqual(byOutsider.body.message, 'File not found');

      await api.get(url).expect(401);

      await postgreSql`
        UPDATE chat.chats_members SET restricted = true
        WHERE user_id = ${anna.id} AND chat_id = (SELECT id FROM chat.chats WHERE public_id = ${chatId})
      `;
      await api.get(url).set(...as(annaSession)).expect(404);
      await postgreSql`
        UPDATE chat.chats_members SET restricted = false
        WHERE user_id = ${anna.id} AND chat_id = (SELECT id FROM chat.chats WHERE public_id = ${chatId})
      `;
      await api.get(url).set(...as(annaSession)).expect(200);
    });

    test('unknown names and path traversal get 404, never someone else’s file', async () => {
      await api.get('/uploads/additionals/files-1-1.txt').set(...as(ivanSession)).expect(404);

      for (const attempt of ['..%2F..%2Fpackage.json', '..%2Favatars%2Fx.png']) {
        const response = await api.get(`/uploads/additionals/${attempt}`).set(...as(ivanSession));

        assert.strictEqual(response.status, 404, attempt);
      }
    });

    test('a hidden or deleted message takes its files away', async () => {
      const url = urlOf('note.txt');

      await postgreSql`
        INSERT INTO chat.messages_hidden (message_id, user_id)
        SELECT id, ${anna.id} FROM chat.messages WHERE public_id = ${message.message_id}
      `;
      await api.get(url).set(...as(annaSession)).expect(404);
      await api.get(url).set(...as(ivanSession)).expect(200);

      await api.delete(`/api/marazam/messages/message/${message.message_id}`).set(...as(ivanSession)).expect(200);
      await api.get(url).set(...as(ivanSession)).expect(404);
    });

    test('long MIME types fit (a .docx type is over 70 characters)', async () => {
      const response = await sendFiles(ivanSession, [{ name: 'report.docx', type: DOCX, content: Buffer.from('docx') }]).expect(201);

      assert.strictEqual(response.body.attachments[0].type, DOCX);
    });

    test('too many files get 400 and none is kept', async () => {
      const filesBefore = uploads.added().length;
      const files = Array.from({ length: FILES_MAX_COUNT + 1 }, (_, index) => ({
        name: `f${index}.txt`,
        type: 'text/plain',
        content: Buffer.from(`file ${index}`),
      }));

      const response = await sendFiles(ivanSession, files).expect(400);

      assert.strictEqual(response.body.message, 'Too many files');
      assert.strictEqual(uploads.added().length, filesBefore);
    });

    test('files are stored under uploads/additionals on disk', async () => {
      const onDisk = path.join(process.cwd(), urlOf('picture.png'));

      // сообщение удалено в тесте выше, но сам файл остаётся на диске до чистки uploads/
      assert.ok(fs.existsSync(onDisk));
    });
  });
});

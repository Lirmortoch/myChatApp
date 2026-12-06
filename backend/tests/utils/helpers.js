import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcrypt';
import sharp from 'sharp';

import postgreSql from '../../db.js';

export const PASSWORD = 'CorrectHorse123!';

// password — если нужен вход через /auth/user/login (в seed у пользователей фиктивные хеши)
export const createUser = async (
  username,
  { restricted = false, deleted = false, role = 'user', password } = {},
) => {
  const passwordHash = password ? await bcrypt.hash(password, 4) : 'dummy_hash';

  const [user] = await postgreSql`
    INSERT INTO chat.users (first_name, last_name, username, password_hash, email, restricted, deleted, role)
    VALUES (
      ${`Test ${username}`}, 'User', ${username}, ${passwordHash}, ${`${username}@example.com`},
      ${restricted}, ${deleted}, ${role}
    )
    RETURNING id, public_id, username
  `;

  return user;
};

// interval — любая строка Postgres: '2 days', '-1 hour'
export const createSession = async (user_id, interval = '2 days') => {
  const [{ identifier }] = await postgreSql`
    INSERT INTO chat.sessions (user_id, created_at, expired_at, last_seen_at, ip_address, user_agent)
    VALUES (${user_id}, NOW(), NOW() + ${interval}::interval, NOW(), '127.0.0.1', 'node:test')
    RETURNING identifier
  `;

  return identifier;
};

export const createUserWithSession = async (username, options) => {
  const user = await createUser(username, options);

  return { ...user, session: await createSession(user.id) };
};

// .set(...cookie(identifier))
export const cookie = (identifier) => ['Cookie', `identifier=${identifier}`];

export const png = (width = 600, height = 600, color = '#336699') =>
  sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();

// Запоминает, какие файлы уже лежат в uploads/, чтобы искать «лишние» и убирать за тестами
export const trackUploads = () => {
  const dirs = ['uploads/avatars', 'uploads/additionals'].map((dir) => path.resolve(dir));
  const list = () =>
    dirs.flatMap((dir) =>
      fs.existsSync(dir) ? fs.readdirSync(dir).map((file) => path.join(dir, file)) : [],
    );
  const known = new Set(list());

  return {
    added: () => list().filter((file) => !known.has(file)),
    cleanup: () =>
      list()
        .filter((file) => !known.has(file))
        .forEach((file) => fs.rmSync(file, { force: true })),
  };
};

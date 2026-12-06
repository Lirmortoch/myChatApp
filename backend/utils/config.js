import dotenv from 'dotenv';

if (process.env.NODE_ENV !== 'production') {
  dotenv.config();
}

const SERVER_PORT = process.env.SERVER_PORT;
const POSTGRE_DB_URI = process.env.POSTGRE_DB_URI;
const POSTGRE_DB_USERNAME = process.env.POSTGRE_DB_USERNAME;
const POSTGRE_DB_PASSWORD = process.env.POSTGRE_DB_PASSWORD;
const SALT_ROUNDS = process.env.SALT_ROUNDS;
// Адреса фронта через запятую: CORS_ORIGIN=http://localhost:5173,https://chat.example.com
const CORS_ORIGIN = process.env.CORS_ORIGIN;
// Если сервер за nginx/Cloudflare: число прокси (1), 'loopback', 'true'
const TRUST_PROXY = process.env.TRUST_PROXY;

export {
  SERVER_PORT,
  POSTGRE_DB_URI,
  POSTGRE_DB_USERNAME,
  POSTGRE_DB_PASSWORD,
  SALT_ROUNDS,
  CORS_ORIGIN,
  TRUST_PROXY,
};

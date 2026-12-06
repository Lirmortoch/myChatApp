import cors from 'cors';

import { CORS_ORIGIN } from './config.js';

// Разрешённые origin'ы фронта. По умолчанию — dev-сервер Vite.
export const allowedOrigins = (CORS_ORIGIN ?? 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

// Разрешённый origin получает в ответ самого себя (не '*'): иначе браузер не отдаст фронту
// ответ запроса с cookie (credentials). Чужой origin и запросы без заголовка Origin
// (curl, тесты, тот же origin) не получают CORS-заголовков вообще.
export const corsMiddleware = cors({
  origin: (origin, callback) => callback(null, Boolean(origin) && allowedOrigins.includes(origin)),
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  // фронт читает эти заголовки через fetch: имя скачиваемого файла и время ожидания при 429
  exposedHeaders: ['Content-Disposition', 'Retry-After', 'RateLimit', 'RateLimit-Policy'],
  maxAge: 600, // браузер кэширует preflight на 10 минут
});

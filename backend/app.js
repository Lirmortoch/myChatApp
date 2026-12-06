import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';

import { TRUST_PROXY } from './utils/config.js';
import { corsMiddleware } from './utils/cors.js';
import { errorHandler, notFoundHandler } from './utils/errorHandler.js';
import { checkUserAccess } from './utils/middleware.js';
import { apiLimiter, loginLimiter, passwordLimiter, signupLimiter } from './utils/rateLimiters.js';

import AuthRouter from './routers/authRouter.js';
import ChatsRouter from './routers/chatsRouter.js';
import ContactsRouter from './routers/contactsRouter.js';
import FilesRouter from './routers/filesRouter.js';
import MessagesRouter from './routers/messagesRouter.js';
import UsersRouter from './routers/usersRouter.js';

const app = express();

// Если сервер стоит за nginx/Cloudflare, задай TRUST_PROXY: число прокси (1), 'loopback' и т.п.
// Без этого request.ip — адрес прокси: в сессии окажется он, а лимиты запросов будут общими на всех.
const parseTrustProxy = (value) => {
  if (value === 'true') return true;

  return /^\d+$/.test(value) ? Number(value) : value;
};
if (TRUST_PROXY) app.set('trust proxy', parseTrustProxy(TRUST_PROXY));

app.use(helmet());
// CORS раньше лимитов и роутеров: ответ на preflight и ошибки (401, 429) тоже должны нести CORS-заголовки,
// иначе фронт не сможет прочитать тело ошибки
app.use(corsMiddleware);
app.use(cookieParser());
app.use(express.json());

app.use('/api/', apiLimiter);
app.post('/api/marazam/auth/user/login', loginLimiter);
app.post('/api/marazam/users/signup', signupLimiter);
app.put('/api/marazam/users/password/user/:public_id', passwordLimiter);

app.use('/uploads', FilesRouter);

app.use('/api/marazam/auth', AuthRouter);

app.use('/api/marazam/chats', checkUserAccess, ChatsRouter);
app.use('/api/marazam/contacts', checkUserAccess, ContactsRouter);
app.use('/api/marazam/messages', checkUserAccess, MessagesRouter);
app.use('/api/marazam/users', UsersRouter);

// Строго после всех роутов
app.use(notFoundHandler);
app.use(errorHandler);

export default app;

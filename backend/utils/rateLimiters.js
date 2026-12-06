import { rateLimit } from 'express-rate-limit';

import { AppError } from './errors.js';

// В тестах лимиты выключены, чтобы набор не упирался в них (ENABLE_RATE_LIMIT=1 включает обратно)
const skipInTests = () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT !== '1';

export const createLimiter = (options) =>
  rateLimit({
    windowMs: 10 * 60 * 1000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    ipv6Subnet: 60,
    skip: skipInTests,
    // Ответ в общем формате { message }; заголовок Retry-After выставляет сама библиотека
    handler: (request, response, next) => {
      next(new AppError('Too many requests, please try again later', 429));
    },
    ...options,
  });

// Общий лимит на API: около одного запроса в секунду с адреса — чату хватает с запасом
export const apiLimiter = createLimiter({ limit: 600 });

// Перебор пароля: считаются только неудачные попытки входа
export const loginLimiter = createLimiter({ limit: 10, skipSuccessfulRequests: true });

// Массовое создание аккаунтов
export const signupLimiter = createLimiter({ windowMs: 60 * 60 * 1000, limit: 10 });

// Подбор текущего пароля по украденной сессии: считаются только неудачные попытки
export const passwordLimiter = createLimiter({ limit: 10, skipSuccessfulRequests: true });

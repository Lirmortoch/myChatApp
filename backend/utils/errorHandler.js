import fs from 'node:fs/promises';

import { AppError, NotFoundError, ValidationError } from './errors.js';
import { error as logError } from './logger.js';

// Коды ошибок Postgres (SQLSTATE) → [HTTP-статус, сообщение клиенту]
const PG_ERRORS = {
  '23505': [409, 'Resource already exists'], // unique_violation
  '23503': [409, 'Related resource conflict'], // foreign_key_violation
  '23502': [400, 'Missing required field'], // not_null_violation
  '23514': [400, 'Value does not meet constraint'], // check_violation
  '22P02': [400, 'Invalid input format'], // invalid_text_representation (например, битый uuid)
  '22001': [400, 'Value is too long'], // string_data_right_truncation
  '22003': [400, 'Numeric value out of range'], // numeric_value_out_of_range
};

// Более точные сообщения для ограничений из схемы chat (имя ограничения → сообщение)
const CONSTRAINT_MESSAGES = {
  users_unique: 'Username already taken',
  users_unique_1: 'Email already registered',
  chats_url: 'Chat URL already taken',
  chats_members_pk: 'User is already a member of this chat',
  user_photos_one_main_per_user: 'Main avatar already exists',
  contact_avatars_one_main_per_contact: 'Main avatar already exists for this contact',
};

// Любую ошибку превращает в AppError. Общая часть для Express и сокетов.
// postgres.js кладёт имя ограничения в constraint_name (node-postgres — в constraint).
export const normalizeError = (err, context = '') => {
  if (err instanceof AppError) return err;

  const pgRule = PG_ERRORS[err?.code];
  if (pgRule) {
    const [status, message] = pgRule;
    const constraint = err.constraint_name ?? err.constraint;
    return new AppError(CONSTRAINT_MESSAGES[constraint] ?? message, status, { cause: err });
  }

  if (err?.isJoi) {
    return new ValidationError('Validation failed', err.details.map((detail) => detail.message));
  }
  if (err?.type === 'entity.parse.failed') return new AppError('Invalid JSON', 400, { cause: err });
  if (err?.name === 'MulterError') {
    return new AppError(err.message, err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, { cause: err });
  }

  // Ошибки самого Express/body-parser (http-errors): 4xx можно показывать как есть
  const status = err?.status ?? err?.statusCode;
  if (status >= 400 && status < 500 && err.expose) {
    return new AppError(err.message, status, { cause: err });
  }

  // Всё остальное — наш баг или падение БД: логируем, клиенту ничего лишнего
  logError(`${context ? `[${context}] ` : ''}${err?.stack ?? err}`);
  return new AppError('Internal server error', 500, { cause: err });
};

// multer пишет файл на диск ещё до валидации; если запрос завершился ошибкой — файл никому не нужен
const removeUploadedFiles = async (request) => {
  const files = [request.file, ...(Array.isArray(request.files) ? request.files : [])];

  await Promise.allSettled(files.filter((file) => file?.path).map((file) => fs.unlink(file.path)));
};

// Подключать последним: app.use(notFoundHandler); app.use(errorHandler);
// Четыре аргумента обязательны — по ним Express понимает, что это обработчик ошибок.
export const errorHandler = async (err, request, response, next) => {
  if (response.headersSent) return next(err);

  const { statusCode, message, details } = normalizeError(
    err,
    `${request.method} ${request.originalUrl}`,
  );

  await removeUploadedFiles(request);

  response.status(statusCode).json(details ? { message, details } : { message });
};

export const notFoundHandler = (request, response, next) => {
  next(new NotFoundError('Route not found'));
};

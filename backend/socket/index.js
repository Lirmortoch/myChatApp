import Joi from 'joi';

import { getUserChats, getUserChatAccess } from '../services/middlewareService.js';
import { updateUserInfo } from '../services/usersService.js';
import { normalizeError } from '../utils/errorHandler.js';
import { ForbiddenError, ValidationError } from '../utils/errors.js';
import { info, error } from '../utils/logger.js';

import { checkSocketUserAccess } from './utils/middleware.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Что пользователь может менять через сокет (role и т.п. — только не отсюда)
const updateDataSchema = Joi.object({
  first_name: Joi.string().min(3).max(125),
  last_name: Joi.string().min(3).max(125),
  user_about: Joi.string().max(125).allow(''),
})
  .min(1)
  .required();

const initializeSocket = (io) => {
  io.use(checkSocketUserAccess);

  io.on('connection', (socket) => {
    info(`User ${socket.user.username} authorized via socket`);

    // Личная комната — сразу при подключении, а не после setup_user: по ней закрываются
    // сокеты заблокированного пользователя или после смены пароля
    socket.join(socket.user.public_id);

    // Обёртка над обработчиком события:
    // - необработанная ошибка в хендлере не должна валить процесс (иначе любой клиент
    //   может уронить сервер кривым payload);
    // - результат уходит в ack, если клиент его передал, иначе ошибка — событием 'error'.
    const on = (event, handler) => {
      socket.on(event, async (...args) => {
        const callback = typeof args.at(-1) === 'function' ? args.pop() : undefined;

        try {
          const result = await handler(...args);
          if (callback) callback({ ok: true, ...result });
        } catch (err) {
          const { statusCode, message } = normalizeError(err, `socket ${event}`);

          if (callback) callback({ ok: false, status: statusCode, message });
          else socket.emit('error', { status: statusCode, message });
        }
      });
    };

    // Слать события в чат может только тот, кто в него вошёл (setup_user / join_chat)
    const relay = (chat_id, event, payload) => {
      if (socket.rooms.has(chat_id)) socket.to(chat_id).emit(event, payload);
    };

    on('setup_user', async () => {
      socket.join(socket.user.public_id);

      const userChats = await getUserChats(socket.user.id);
      // Комната чата называется его public_id: клиент знает только его
      userChats.forEach((chat) => socket.join(chat.chat_public_id));

      info(`User - ${socket.user.public_id} initialized and joined ${userChats.length} chats`);

      socket.broadcast.emit('user_status_changed', {
        user_id: socket.user.public_id,
        status: 'online',
      });

      return { chats: userChats.length };
    });

    on('join_chat', async (chat_public_id) => {
      if (typeof chat_public_id !== 'string' || !UUID_REGEX.test(chat_public_id)) {
        throw new ValidationError('Invalid chat id');
      }

      const isAllowed = await getUserChatAccess(socket.user.id, chat_public_id);
      if (!isAllowed) throw new ForbiddenError('You do not have access to this chat');

      socket.join(chat_public_id);
      info(`User ${socket.user.username} joined chat ${chat_public_id}`);
    });

    on('leave_chat', (chat_id) => {
      socket.leave(chat_id);
      info(`User ${socket.user.username} leave chat ${chat_id}`);
    });

    on('chat_typing', (chat_id) => {
      relay(chat_id, 'typing', {
        chat_id,
        user_name: socket.user.first_name,
        user_id: socket.user.public_id,
      });
    });
    on('chat_stop-typing', (chat_id) => {
      relay(chat_id, 'stop-typing', { chat_id, user_id: socket.user.public_id });
    });

    on('message_read', (data) => {
      relay(data?.chat_id, 'user_read_messages', {
        chat_id: data?.chat_id,
        user_id: socket.user.public_id,
        last_read_message_id: data?.message_id,
      });
    });

    on('update_data', async (data) => {
      const { error: validationError, value } = updateDataSchema.validate(data, {
        stripUnknown: true,
      });
      if (validationError) throw new ValidationError(validationError.message);

      const updatedUser = await updateUserInfo(value, Object.keys(value), socket.user.id, null);

      io.emit('user_updated', { public_id: socket.user.public_id, updatedUser });

      return { data: updatedUser.updatedUserData };
    });

    socket.on('disconnect', () => {
      info(`User ${socket.user.username} disconnect`);

      socket.broadcast.emit('user_status_changed', {
        user_id: socket.user.public_id,
        status: 'offline',
        last_seen: new Date(),
      });
    });

    socket.on('error', (err) => {
      error(`Error: ${err}`);
    });
  });
};

export default initializeSocket;

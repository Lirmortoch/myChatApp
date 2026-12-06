import {
  getSessionData,
  getUserRole,
  getChatUserRole,
  getMessageOwner,
} from '../services/middlewareService.js';
import { ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from './errors.js';

// В Express 5 отклонённый промис из async-миддлвара сам попадает в errorHandler,
// поэтому try/catch здесь не нужен: просто бросаем ошибку.

const checkUserAccess = async (request, response, next) => {
  const identifier = request.cookies?.identifier;

  if (!identifier) throw new UnauthorizedError('Authentication required');

  const user = await getSessionData(identifier);

  if (!user) throw new UnauthorizedError('Session invalid');
  if (new Date(user.expired_at) < new Date()) throw new UnauthorizedError('Session expired');
  if (user.restricted || user.deleted) throw new ForbiddenError('Account suspended');

  request.user = user;
  next();
};

// Без ролей — достаточно быть активным пользователем (как в checkChatAccess)
const checkUserPrivileges = (...allowedRoles) => {
  return async (request, response, next) => {
    const access = await getUserRole(request.user.id);

    if (!access || (allowedRoles.length !== 0 && !allowedRoles.includes(access.role))) {
      throw new ForbiddenError('Access denied: You do not have enough privileges');
    }

    next();
  };
};

const checkChatAccess = (...allowedChatRoles) => {
  return async (request, response, next) => {
    const chat_public_id = request.params.chat_public_id || request.params.public_id;

    const access = await getChatUserRole(chat_public_id, request.user.id);

    if (!access) throw new ForbiddenError('Access denied: You are not a member of this chat');

    if (!allowedChatRoles.includes(access.role) && allowedChatRoles.length !== 0) {
      throw new ForbiddenError('Access denied: You do not have enough privileges');
    }

    request.chatInternalId = access.chat_id;
    request.chat_public_id = access.public_id;
    request.chatRole = access.role;

    next();
  };
};

// Автор сообщения, который всё ещё состоит в его чате.
// Заодно кладёт на request данные чата: из них контроллеры берут комнату для socket.io.
// Любой участник чата (то же, что checkChatAccess() без ролей)
const checkChatRestrictions = checkChatAccess();

const checkMessageAccess = async (request, response, next) => {
  const { message_public_id } = request.params;

  const message = await getMessageOwner(message_public_id, request.user.id);

  if (!message) throw new NotFoundError('Message not found');
  if (!message.is_member || message.sender_id !== request.user.id) {
    throw new ForbiddenError('Access denied');
  }

  request.messageInternalId = message.id;
  request.chatInternalId = message.chat_id;
  request.chat_public_id = message.chat_public_id;

  next();
};

// Только сам пользователь (в пути — его public_id)
const checkSelf = (request, response, next) => {
  if (request.params.public_id !== request.user.public_id) throw new ForbiddenError('Access denied');

  next();
};

const adminList = ['restrict_reason', 'delete_reason', 'restricted', 'deleted', 'role'];
const userList = [
  'name',
  'message',
  'email',
  'phone_number',
  'first_name',
  'last_name',
  'avatar',
  'additionals',
  'user_about',
  'description',
  'username',
  'password',
  'avatar_is_main',
  'sessionData',
];
const membershipChatList = ['chat_id', 'user_id'];

// Белые списки полей по эндпоинтам (userList оставлен для совместимости)
const loginList = ['username', 'password'];
const signupList = [
  'first_name',
  'last_name',
  'username',
  'email',
  'phone_number',
  'user_about',
  'password',
  'repeated_password',
];
const userUpdateList = [
  'first_name',
  'last_name',
  'username',
  'email',
  'phone_number',
  'user_about',
  'avatar_is_main',
];
const passwordList = ['current_password', 'password', 'repeated_password'];
const chatCreateList = ['type', 'name', 'description', 'url', 'recipient_public_id'];
const chatUpdateList = ['name', 'description', 'url'];
const contactCreateList = ['first_name', 'last_name', 'email', 'phone_number', 'user_public_id'];
const contactUpdateList = ['first_name', 'last_name', 'email', 'phone_number'];
const contactAvatarList = ['avatar_is_main'];
const messageList = ['message'];

// Файл, загруженный через multer, тоже считается содержимым запроса (обновление только аватарки)
const hasUploads = (request) => Boolean(request.file) || (request.files?.length ?? 0) > 0;

const fieldWhiteList = (list, isSessionData = false) => {
  return (request, response, next) => {
    const body = !isSessionData ? request.body : request.body?.sessionData;

    if (!body) throw new ValidationError('Request body is missing or invalid');

    const fields = Object.keys(body);
    if (fields.length === 0 && !hasUploads(request)) {
      throw new ValidationError('No valid fields to update or insert');
    }

    for (const field of fields) {
      if (!list.includes(field)) throw new ValidationError(`Invalid field: ${field}`);
    }

    request.fields = fields;
    request.cols = fields;

    next();
  };
};
const fieldObjectChecking = (object) => {
  if (Boolean(object) === false || Object.keys(object).length === 0) return false;

  for (const f in object) {
    if (f === undefined) return false;
  }

  return true;
};

export {
  checkSelf,
  checkUserAccess,
  checkUserPrivileges,
  checkChatAccess,
  checkMessageAccess,
  fieldWhiteList,
  userList,
  adminList,
  fieldObjectChecking,
  membershipChatList,
  loginList,
  signupList,
  userUpdateList,
  passwordList,
  chatCreateList,
  chatUpdateList,
  contactCreateList,
  contactUpdateList,
  contactAvatarList,
  messageList,
  checkChatRestrictions,
};

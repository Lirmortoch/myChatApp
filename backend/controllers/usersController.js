import bcrypt from 'bcrypt';

import {
  getAllUsers,
  getUser as _getUser,
  getUserAccessInfo,
  getPasswordHash,
  insertUser,
  updateUserInfo as _updateUserInfo,
  updateUserPassword as _updateUserPassword,
  updateUserAccess,
  deleteUser as _deleteUser,
} from '../services/usersService.js';
import { SALT_ROUNDS } from '../utils/config.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { buildAvatar, toBool } from '../utils/files.js';
import { disconnectOtherSessions, disconnectUser, emitToAll } from '../utils/realtime.js';
import { canManage, isAdmin } from '../utils/roles.js';

const USER_COLUMNS = ['first_name', 'last_name', 'username', 'email', 'phone_number', 'user_about'];
const PRIVATE_FIELDS = ['email', 'phone_number', 'role', 'deleted', 'restricted'];

const hashPassword = (password) => bcrypt.hash(password, Number.parseInt(SALT_ROUNDS) || 10);

const getUsers = async (request, response) => {
  const users = await getAllUsers();

  response.json(users);
};
// Почту, телефон, роль и флаги видят только сам пользователь и админы
const getUser = async (request, response) => {
  const user = await _getUser(request.params.public_id);

  const seesPrivate =
    request.user.public_id === request.params.public_id || isAdmin(request.user.role);

  if (!user || (user.deleted && !seesPrivate)) throw new NotFoundError('User not found');

  if (!seesPrivate) PRIVATE_FIELDS.forEach((field) => delete user[field]);

  response.json(user);
};

const signupUser = async (request, response) => {
  const { first_name, username, password, email } = request.body;

  if (!first_name || !username || !password || !email) {
    throw new ValidationError('Missing required field');
  }

  const avatar = await buildAvatar(request.file, true);
  const password_hash = await hashPassword(password);

  const insertedUser = await insertUser(request.body, avatar, password_hash);

  response.status(201).json(insertedUser);
};

const updateUserInfo = async (request, response) => {
  const cols = request.cols.filter((field) => USER_COLUMNS.includes(field));
  const avatar = await buildAvatar(request.file, toBool(request.body.avatar_is_main, true));

  const updatedUser = await _updateUserInfo(request.body, cols, request.user.id, avatar);

  // По сокету уходит только публичная часть профиля (без почты и телефона)
  const { first_name, last_name, username, user_about } = updatedUser.updatedUserData ?? {};
  emitToAll(request, 'user_updated', {
    public_id: request.user.public_id,
    first_name,
    last_name,
    username,
    user_about,
    avatar: updatedUser.updatedUserAvatar?.photo ?? null,
  });

  response.status(200).json(updatedUser);
};
// Нужен текущий пароль (иначе по украденной сессии пароль можно сменить насовсем).
// После смены все остальные сессии и их сокеты закрываются, текущая остаётся.
const updateUserPassword = async (request, response) => {
  const { current_password, password } = request.body;

  if (!current_password || !password) throw new ValidationError('Missing required field');
  if (current_password === password) {
    throw new ValidationError('New password must differ from the current one');
  }

  const passwordHash = await getPasswordHash(request.user.id);
  if (!(await bcrypt.compare(current_password, passwordHash))) {
    // 400, а не 401: фронт на 401 обычно разлогинивает пользователя
    throw new ValidationError('Current password is incorrect');
  }

  const currentSession = request.cookies.identifier;
  const revokedSessions = await _updateUserPassword(
    await hashPassword(password),
    request.user.id,
    currentSession,
  );
  await disconnectOtherSessions(request, request.user.public_id, currentSession);

  response.status(200).json({ message: 'Password was updated', revoked_sessions: revokedSessions });
};
const updateUserPrivileges = async (request, response) => {
  const target = await getUserAccessInfo(request.params.public_id);

  if (!target) throw new NotFoundError('User not found');

  if (!canManage(request.user.role, target.role, request.body.role)) {
    throw new ForbiddenError('Access denied: You cannot manage this user');
  }

  const newAccess = await updateUserAccess(request.body, request.cols, request.params.public_id);

  // У заблокированного не должно остаться живых соединений
  if (toBool(request.body.restricted, false) || toBool(request.body.deleted, false)) {
    disconnectUser(request, request.params.public_id);
  }

  response.status(200).json(newAccess);
};

const deleteUser = async (request, response) => {
  const deletedUser = await _deleteUser(request.user.id);

  disconnectUser(request, request.user.public_id);

  response.status(200).json({ message: 'User was deleted (temporary)', deletedUser });
};

export {
  getUsers,
  getUser,

  signupUser,

  updateUserInfo,
  updateUserPassword,
  updateUserPrivileges,

  deleteUser,
};

import cookie from 'cookie';

import { getSessionData } from '../../services/middlewareService.js';
import { error } from '../../utils/logger.js';

// Клиент увидит это в событии connect_error: err.message и err.data.type
const socketError = (message, type) => {
  const err = new Error(message);
  err.data = { type };
  return err;
};
const authError = (reason) => socketError(`Authentication error: ${reason}`, 'auth-error');

// В middleware socket.io ошибку нужно передать в next(err), а не return/throw —
// иначе клиент так и не получит ни connect, ни connect_error.
const checkSocketUserAccess = async (socket, next) => {
  try {
    const headerCookie = socket.handshake.headers.cookie;
    if (!headerCookie) return next(authError('No cookies found'));

    const { identifier } = cookie.parse(headerCookie);
    if (!identifier) return next(authError('No identifier'));

    const user = await getSessionData(identifier);

    if (!user) return next(authError('Session invalid'));
    if (new Date(user.expired_at) < new Date()) return next(authError('Session expired'));
    if (user.restricted || user.deleted) return next(authError('Account suspended'));

    socket.user = user;
    socket.data.identifier = identifier; // по нему при смене пароля отличаем текущую сессию от остальных
    next();
  } catch (err) {
    error('Socket Auth Error:', err);
    next(socketError('Internal server error', 'server-error'));
  }
};

export {
  checkSocketUserAccess,
};

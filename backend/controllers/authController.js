import bcrypt from 'bcrypt';

import { insertSession, deleteSession as _deleteSession } from '../services/authService.js';
import { getUserByUsername } from '../services/usersService.js';
import { ForbiddenError, UnauthorizedError, ValidationError } from '../utils/errors.js';

const addSession = async (request, response) => {
  const { username, password } = request.body;

  if (!username || !password) throw new ValidationError('Missing required field');

  const user = await getUserByUsername(username);

  // Одно сообщение на «нет такого пользователя» и «неверный пароль»,
  // иначе по ответу можно перебирать существующие логины
  const passwordCorrect = user && (await bcrypt.compare(password, user.password_hash));
  if (!passwordCorrect) throw new UnauthorizedError('Invalid username or password');

  if (user.deleted || user.restricted) throw new ForbiddenError('Account suspended');

  const daysToExpire = 2;
  const msTimeInDay = 24 * 60 * 60 * 1000;

  const currentDate = new Date();
  const expireDate = new Date(currentDate.getTime() + daysToExpire * msTimeInDay);

  // IP и User-Agent берём из самого запроса: то, что прислал бы клиент, можно подделать
  const sessionData = { ip_address: request.ip ?? '0.0.0.0', user_agent: request.get('user-agent') ?? '' };

  const session = await insertSession(user.id, sessionData, expireDate, currentDate);

  response.cookie('identifier', session.identifier, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    expires: expireDate,
  });

  // public_id нужен клиенту: почти все эндпоинты принимают его в пути
  response.status(200).json({
    message: 'Login successful',
    user: { public_id: user.public_id, username: user.username },
  });
};
const deleteSession = async (request, response) => {
  await _deleteSession(request.cookies.identifier);

  response.clearCookie('identifier');
  response.status(200).json({ message: 'Logged out' });
};

export {
  addSession,
  deleteSession,
};

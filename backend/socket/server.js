import { Server } from 'socket.io';

import { allowedOrigins } from '../utils/cors.js';

// Сокет-сервер с теми же правилами CORS, что и у REST.
// Клиент подключается с { withCredentials: true }, иначе cookie сессии не уйдёт.
export const createSocketServer = (httpServer) =>
  new Server(httpServer, {
    cors: { origin: allowedOrigins, credentials: true },
  });

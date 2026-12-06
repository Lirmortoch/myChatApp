import { Server } from 'socket.io';

import { allowedOrigins } from '../utils/cors.js';



export const createSocketServer = (httpServer) =>
  new Server(httpServer, {
    cors: { origin: allowedOrigins, credentials: true },
  });

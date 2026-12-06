import { createServer } from 'node:http';
import supertest from 'supertest';

import app from '../../app.js';
import initializeSocket from '../../socket/index.js';
import { createSocketServer } from '../../socket/server.js';


export const startTestServer = async () => {
  const httpServer = createServer(app);
  const io = createSocketServer(httpServer); 

  initializeSocket(io);
  app.set('ws', io);

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();

  return {
    io,
    port,
    api: supertest(`http://127.0.0.1:${port}`),
    close: () => new Promise((resolve) => io.close(resolve)),
  };
};

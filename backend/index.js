import { createServer } from 'node:http';

import app from './app.js'; // the actual Express application
import initializeSocket from './socket/index.js';
import { createSocketServer } from './socket/server.js';
import { SERVER_PORT } from './utils/config.js';
import { info } from './utils/logger.js';

const httpServer = createServer(app);

const socketServer = createSocketServer(httpServer);

initializeSocket(socketServer);

app.set('ws', socketServer);

httpServer.listen(SERVER_PORT, () => {
  info(`Server running on port ${SERVER_PORT}`);
});

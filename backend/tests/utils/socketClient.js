import { io as ioClient } from 'socket.io-client';

const TIMEOUT = 1000; 
const SILENCE = 250; 


export const waitFor = (socket, event, predicate = () => true, timeout = TIMEOUT) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`"${event}" was not received within ${timeout}ms`));
    }, timeout);

    function handler(payload) {
      if (!predicate(payload)) return;

      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    }

    socket.on(event, handler);
  });


export const silence = (socket, event, predicate = () => true, ms = SILENCE) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, ms);

    function handler(payload) {
      if (!predicate(payload)) return;

      clearTimeout(timer);
      socket.off(event, handler);
      reject(new Error(`Unexpected "${event}": ${JSON.stringify(payload)}`));
    }

    socket.on(event, handler);
  });

export const emitAck = (socket, event, ...args) => socket.timeout(2000).emitWithAck(event, ...args);


export const createSocketTools = (getServer) => {
  const clients = [];


  const connect = (identifier) =>
    new Promise((resolve, reject) => {
      const socket = ioClient(`http://127.0.0.1:${getServer().port}`, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
        extraHeaders: identifier ? { Cookie: `identifier=${identifier}` } : {},
      });

      clients.push(socket);


      const timer = setTimeout(
        () => reject(new Error(`no connect / connect_error within ${TIMEOUT}ms`)),
        TIMEOUT,
      );

      socket.once('connect', () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.once('connect_error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

  
  const login = async (identifier) => {
    const socket = await connect(identifier);
    await emitAck(socket, 'setup_user');

    return socket;
  };

  
  const disconnectAll = async () => {
    clients.splice(0).forEach((socket) => socket.disconnect());

    const deadline = Date.now() + 2000;
    while (getServer().io.sockets.sockets.size > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  return { connect, login, disconnectAll };
};

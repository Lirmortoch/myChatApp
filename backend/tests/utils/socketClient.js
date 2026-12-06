import { io as ioClient } from 'socket.io-client';

const TIMEOUT = 1000; // сколько ждём событие
const SILENCE = 250; // сколько ждём тишину, когда событие приходить не должно

// Слушатель нужно ставить ДО действия, которое вызывает событие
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

// Резолвится, если событие так и не пришло; всегда делай await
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

// Клиенты привязаны к серверу (getServer() вызывается лениво — порт известен только после старта)
export const createSocketTools = (getServer) => {
  const clients = [];

  // Подключается с cookie `identifier`; reject с ошибкой connect_error, если сервер не пустил
  const connect = (identifier) =>
    new Promise((resolve, reject) => {
      const socket = ioClient(`http://127.0.0.1:${getServer().port}`, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
        extraHeaders: identifier ? { Cookie: `identifier=${identifier}` } : {},
      });

      clients.push(socket);

      // Если сервер не вызвал next() в middleware, не придёт ни connect, ни connect_error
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

  // Подключение + setup_user (личная комната и комнаты всех чатов пользователя)
  const login = async (identifier) => {
    const socket = await connect(identifier);
    await emitAck(socket, 'setup_user');

    return socket;
  };

  // Отключает всех клиентов и ждёт, пока сервер это заметит, чтобы 'disconnect'
  // прошлого теста не долетел до клиентов следующего
  const disconnectAll = async () => {
    clients.splice(0).forEach((socket) => socket.disconnect());

    const deadline = Date.now() + 2000;
    while (getServer().io.sockets.sockets.size > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  return { connect, login, disconnectAll };
};

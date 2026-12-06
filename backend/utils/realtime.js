// Обёртки над socket.io, которое лежит в app.get('ws').
// Комнаты: личная = public_id пользователя, чат = public_id чата.
// Если сокет-сервер не подключён (например, в скриптах), вызовы просто ничего не делают.
const io = (request) => request.app.get('ws');

export const emitToRoom = (request, room, event, payload) => {
  io(request)?.to(room).emit(event, payload);
};

export const emitToAll = (request, event, payload) => {
  io(request)?.emit(event, payload);
};

// Все сокеты пользователя (они сидят в его личной комнате) входят в комнату чата / выходят из неё
export const joinUserToChat = (request, userPublicId, chatPublicId) => {
  io(request)?.in(userPublicId).socketsJoin(chatPublicId);
};
export const removeUserFromChat = (request, userPublicId, chatPublicId) => {
  io(request)?.in(userPublicId).socketsLeave(chatPublicId);
};
export const closeChatRoom = (request, chatPublicId) => {
  io(request)?.in(chatPublicId).socketsLeave(chatPublicId);
};

export const disconnectUser = (request, userPublicId) => {
  io(request)?.in(userPublicId).disconnectSockets(true);
};

// Закрывает сокеты пользователя, открытые не из keepIdentifier (его текущей сессии)
export const disconnectOtherSessions = async (request, userPublicId, keepIdentifier) => {
  const sockets = (await io(request)?.in(userPublicId).fetchSockets()) ?? [];

  sockets
    .filter((socket) => socket.data.identifier !== keepIdentifier)
    .forEach((socket) => socket.disconnect(true));
};

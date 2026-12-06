


const io = (request) => request.app.get('ws');

export const emitToRoom = (request, room, event, payload) => {
  io(request)?.to(room).emit(event, payload);
};

export const emitToAll = (request, event, payload) => {
  io(request)?.emit(event, payload);
};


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


export const disconnectOtherSessions = async (request, userPublicId, keepIdentifier) => {
  const sockets = (await io(request)?.in(userPublicId).fetchSockets()) ?? [];

  sockets
    .filter((socket) => socket.data.identifier !== keepIdentifier)
    .forEach((socket) => socket.disconnect(true));
};

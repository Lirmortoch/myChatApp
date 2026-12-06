import { nanoid } from 'nanoid';

import {
  PUBLIC_TYPES,
  getAllChats as _getAllChats,
  getPrivateChat as _getPrivateChat,
  getPublicChat as _getPublicChat,
  getChatsByUser,
  getChatType,
  getChatMember,
  insertChat,
  updateChat as _updateChat,
  updateChatMembers,
  deleteChat as _deleteChat,
  addNewUserToChat as _addNewUserToChat,
  deleteUserFromChat as _deleteUserFromChat,
  readMessages as _readMessages,
} from '../services/chatsService.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { buildAvatar, toBool } from '../utils/files.js';
import {
  closeChatRoom,
  emitToRoom,
  joinUserToChat,
  removeUserFromChat,
} from '../utils/realtime.js';
import { canManage } from '../utils/roles.js';

const CHAT_COLUMNS = ['name', 'description', 'url'];
const ADMIN_MANAGED_TYPES = ['private-channel', 'private-group'];

const getAllChats = async (request, response) => {
  const chats = await _getAllChats();

  response.json(chats);
};
const getPrivateChat = async (request, response) => {
  const chat = await _getPrivateChat(request.params.public_id);

  if (!chat) throw new NotFoundError('Chat not found');

  response.json(chat);
};
const getPublicChat = async (request, response) => {
  const chat = await _getPublicChat(request.params.public_id);

  if (!chat) throw new NotFoundError('Chat not found');

  response.json(chat);
};
const getUserChats = async (request, response) => {
  const chats = await getChatsByUser(request.user.id);

  response.json(chats);
};

// Участнику уходит чат в том же виде, что и в списке чатов; его сокеты входят в комнату чата
const announceChat = async (request, user, chatPublicId) => {
  joinUserToChat(request, user.public_id, chatPublicId);

  const [chat] = await getChatsByUser(user.id, chatPublicId);
  emitToRoom(request, user.public_id, 'added_to_chat', chat);

  return chat;
};

const createNewChat = async (request, response) => {
  const { recipient_public_id, type, name, description, url } = request.body;

  if (!type) throw new ValidationError('Missing required field');
  if (type !== 'private-chat' && !name) throw new ValidationError('Missing required field');

  // У личной переписки аватарки нет: показывается аватарка собеседника
  const avatar = type === 'private-chat' ? null : await buildAvatar(request.file, true);

  const { chatPublicId, recipient, existing } = await insertChat({
    recipient_public_id,
    type,
    name,
    description,
    avatar,
    creator_id: request.user.id,
    chatUrl: url ?? nanoid(35),
  });

  if (existing) {
    const [chat] = await getChatsByUser(request.user.id, chatPublicId);
    return response.status(200).json({ chat });
  }

  const chat = await announceChat(request, request.user, chatPublicId);
  if (recipient) await announceChat(request, recipient, chatPublicId);

  response.status(201).json({ chat });
};

const updateChat = async (request, response) => {
  const cols = request.cols.filter((field) => CHAT_COLUMNS.includes(field));
  const avatar = await buildAvatar(request.file, true);

  const updatedChat = await _updateChat(request.chatInternalId, request.body, cols, avatar);

  emitToRoom(request, request.chat_public_id, 'chat_updated', {
    chat_id: request.chat_public_id,
    name: updatedChat.name,
    description: updatedChat.description,
    chat_avatar_url: updatedChat.chat_avatar_url,
  });

  response.status(200).json(updatedChat);
};

// Права участника меняет админ чата: нельзя тронуть равного или старшего и выдать роль не ниже своей
const updateChatAccess = async (request, response) => {
  const target = await getChatMember(request.chatInternalId, request.params.user_public_id);

  if (!target) throw new NotFoundError('Member not found');

  if (!canManage(request.chatRole, target.role, request.body.role)) {
    throw new ForbiddenError('Access denied: You cannot manage this member');
  }

  const newAccess = await updateChatMembers(
    request.body,
    request.cols,
    target.user_id,
    request.chatInternalId,
  );

  if (toBool(request.body.restricted, false) || toBool(request.body.deleted, false)) {
    removeUserFromChat(request, target.public_id, request.chat_public_id);
  }

  response.status(200).json(newAccess);
};
const updatedReadMessages = async (request, response) => {
  const newRead = await _readMessages(request.user.id, request.chatInternalId);

  response.status(200).json(newRead);
};

// allowedTypes: в публичные чаты может добавлять любой участник, в закрытые группы и каналы — админы
const addMember = async (request, response, allowedTypes) => {
  const chat_id = request.chatInternalId;
  const chat_public_id = request.chat_public_id;

  if (!allowedTypes.includes(await getChatType(chat_id))) {
    throw new ForbiddenError('Members of this chat cannot be changed this way');
  }

  const user = await _addNewUserToChat(request.params.user_public_id, chat_id);
  const member = {
    public_id: user.public_id,
    first_name: user.first_name,
    last_name: user.last_name,
    username: user.username,
  };

  emitToRoom(request, chat_public_id, 'member_joined', { chat_id: chat_public_id, user: member });
  await announceChat(request, user, chat_public_id);

  response.status(201).json({ chat_id: chat_public_id, user: member });
};
const addNewUserToChat = (request, response) => addMember(request, response, PUBLIC_TYPES);
const addNewUserToPrivateChat = (request, response) =>
  addMember(request, response, ADMIN_MANAGED_TYPES);

const removeMember = async (request, response, target) => {
  const chat_public_id = request.chat_public_id;

  await _deleteUserFromChat(target.user_id, request.chatInternalId);

  emitToRoom(request, chat_public_id, 'member_left', {
    chat_id: chat_public_id,
    user_id: target.public_id,
  });
  emitToRoom(request, target.public_id, 'removed_from_chat', { chat_id: chat_public_id });
  removeUserFromChat(request, target.public_id, chat_public_id);

  response.status(200).json({ chat_id: chat_public_id, user_id: target.public_id });
};
// Участник сам выходит из публичного чата
const leaveChat = async (request, response) => {
  if (!PUBLIC_TYPES.includes(await getChatType(request.chatInternalId))) {
    throw new ForbiddenError('Members of this chat cannot be changed this way');
  }
  if (request.chatRole === 'owner') throw new ForbiddenError('The owner cannot leave the chat');

  const self = await getChatMember(request.chatInternalId, request.user.public_id);

  await removeMember(request, response, self);
};
// Админ убирает участника из закрытой группы или канала
const deleteUserFromPrivateChat = async (request, response) => {
  if (!ADMIN_MANAGED_TYPES.includes(await getChatType(request.chatInternalId))) {
    throw new ForbiddenError('Members of this chat cannot be changed this way');
  }

  const target = await getChatMember(request.chatInternalId, request.params.user_public_id);

  if (!target) throw new NotFoundError('Member not found');
  if (!canManage(request.chatRole, target.role)) {
    throw new ForbiddenError('Access denied: You cannot manage this member');
  }

  await removeMember(request, response, target);
};

const deleteChat = async (request, response) => {
  const deletedChat = await _deleteChat(request.chatInternalId);

  emitToRoom(request, request.chat_public_id, 'chat_deleted', { chat_id: request.chat_public_id });
  closeChatRoom(request, request.chat_public_id);

  response.status(200).json(deletedChat);
};

export {
  getAllChats,
  getPrivateChat,
  getPublicChat,
  getUserChats,

  createNewChat,

  addNewUserToChat,
  addNewUserToPrivateChat,
  leaveChat,
  deleteUserFromPrivateChat,

  updateChat,
  updateChatAccess,
  updatedReadMessages,

  deleteChat,
};

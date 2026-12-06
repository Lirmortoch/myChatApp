import express from 'express';
const ChatsRouter = express.Router();

import {
  getAllChats,
  getPrivateChat,
  getPublicChat,
  getUserChats,
  createNewChat,
  updateChat,
  updateChatAccess,
  deleteChat,
  addNewUserToChat,
  addNewUserToPrivateChat,
  leaveChat,
  deleteUserFromPrivateChat,
  updatedReadMessages,
} from '../controllers/chatsController.js';
import {
  adminList,
  checkChatAccess,
  checkChatRestrictions,
  checkSelf,
  checkUserPrivileges,
  chatCreateList,
  chatUpdateList,
  fieldWhiteList,
} from '../utils/middleware.js';
import { uploadAvatar } from '../utils/multer.js';
import chatSchema from '../validation/schemas/chat.schema.js';
import { validator } from '../validation/utils/middleware.js';

ChatsRouter.get('/', checkUserPrivileges('owner'), getAllChats);
ChatsRouter.get('/private/:public_id', checkChatAccess(), getPrivateChat);
ChatsRouter.get('/public/:public_id', getPublicChat);
ChatsRouter.get('/user/:public_id', checkSelf, getUserChats);

ChatsRouter.post(
  '/',
  uploadAvatar,
  fieldWhiteList(chatCreateList),
  validator(chatSchema),
  createNewChat,
);

ChatsRouter.put(
  '/:public_id',
  checkChatAccess('owner', 'high-admin'),
  uploadAvatar,
  fieldWhiteList(chatUpdateList),
  validator(chatSchema),
  updateChat,
);
ChatsRouter.put(
  '/permissions/private_chat/:public_id/:user_public_id',
  checkChatAccess('owner', 'high-admin', 'med-admin'),
  fieldWhiteList(adminList),
  validator(chatSchema),
  updateChatAccess,
);
// Тело не нужно: время прочтения ставит сервер
ChatsRouter.put('/chat/read/:public_id', checkChatAccess(), updatedReadMessages);

// Публичные чаты: добавить может любой участник, выйти — сам участник
ChatsRouter.post('/membership/chat/:public_id/:user_public_id', checkChatRestrictions, addNewUserToChat);
ChatsRouter.delete('/membership/chat/:public_id', checkChatRestrictions, leaveChat);

// Закрытые группы и каналы: состав меняют только админы
ChatsRouter.post(
  '/membership/chat/private/:public_id/:user_public_id',
  checkChatAccess('owner', 'high-admin', 'med-admin'),
  addNewUserToPrivateChat,
);
ChatsRouter.delete(
  '/membership/chat/private/:public_id/:user_public_id',
  checkChatAccess('owner', 'high-admin', 'med-admin'),
  deleteUserFromPrivateChat,
);

ChatsRouter.delete('/:public_id', checkChatAccess('owner'), deleteChat);

export default ChatsRouter;

import express from 'express';
const MessagesRouter = express.Router();

import {
  getAllMessages,
  getMessage,
  getChatMsgs,
  addNewMessage,
  updateMsg,
  deleteMsg,
} from '../controllers/messagesController.js';
import {
  checkChatAccess,
  checkMessageAccess,
  checkUserPrivileges,
  fieldWhiteList,
  messageList,
} from '../utils/middleware.js';
import { uploadChatFile } from '../utils/multer.js';
import messageSchema from '../validation/schemas/message.schema.js';
import { validator } from '../validation/utils/middleware.js';

MessagesRouter.get('/', checkUserPrivileges('owner'), getAllMessages);
MessagesRouter.get('/chat/:chat_public_id', checkChatAccess(), getChatMsgs);
MessagesRouter.get('/:public_id', getMessage);

// Доступ проверяется до multer, чтобы файлы чужих и анонимных запросов не попадали на диск
MessagesRouter.post(
  '/chat/:chat_public_id',
  checkChatAccess(),
  uploadChatFile,
  fieldWhiteList(messageList),
  validator(messageSchema),
  addNewMessage,
);

MessagesRouter.put(
  '/:message_public_id',
  checkMessageAccess,
  uploadChatFile,
  fieldWhiteList(messageList),
  validator(messageSchema),
  updateMsg,
);

MessagesRouter.delete('/message/:message_public_id', checkMessageAccess, deleteMsg);

export default MessagesRouter;

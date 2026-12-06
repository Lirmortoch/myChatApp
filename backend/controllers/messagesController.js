import {
  getAllMessages as _getAllMessages,
  getMsg,
  getChatMessages,
  insertMsg,
  updateMessage as _updateMessage,
  deleteMessage,
} from '../services/messagesService.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { buildAttachments } from '../utils/files.js';
import { emitToRoom } from '../utils/realtime.js';
import historyQuerySchema from '../validation/schemas/history.schema.js';

const getAllMessages = async (request, response) => {
  const messages = await _getAllMessages();

  response.json(messages);
};
const getMessage = async (request, response) => {
  const message = await getMsg(request.params.public_id, request.user.id);

  if (!message) throw new NotFoundError('Message not found');

  response.json(message);
};
// GET /messages/chat/:id?limit=50&before=<message_id>
// { messages: [старые → новые], has_more, next_cursor }; next_cursor передают в before за следующей страницей
const getChatMsgs = async (request, response) => {
  const { error, value } = historyQuerySchema.validate(request.query, { abortEarly: false });

  if (error) {
    throw new ValidationError(
      'Validation error',
      error.details.map((detail) => detail.message),
    );
  }

  const { messages, hasMore } = await getChatMessages(request.user.id, request.chatInternalId, value);

  response.json({
    messages,
    has_more: hasMore,
    next_cursor: hasMore ? messages[0].message_id : null,
  });
};

// Файлы приходят только через multer (поле files): ссылки на чужие файлы в теле не принимаются
const addNewMessage = async (request, response) => {
  const message = request.body.message ?? '';
  const attachments = buildAttachments(request.files);

  if (message.trim() === '' && attachments.length === 0) {
    throw new ValidationError('Add text or files to messages');
  }

  const insertedMessage = await insertMsg(
    message,
    attachments,
    request.chatInternalId,
    request.user.id,
  );

  emitToRoom(request, request.chat_public_id, 'message_received', insertedMessage);

  response.status(201).json(insertedMessage);
};

const updateMsg = async (request, response) => {
  const attachments = buildAttachments(request.files);

  const updatedMessage = await _updateMessage(
    request.messageInternalId,
    request.body.message,
    attachments,
  );

  emitToRoom(request, request.chat_public_id, 'message_edited', updatedMessage);

  response.status(200).json(updatedMessage);
};

const deleteMsg = async (request, response) => {
  const deletedMessage = await deleteMessage(request.messageInternalId);

  const payload = { message_id: deletedMessage.message_id, chat_id: request.chat_public_id };
  emitToRoom(request, request.chat_public_id, 'message_deleted', payload);

  response.status(200).json(payload);
};

export {
  getAllMessages,
  getMessage,
  getChatMsgs,

  addNewMessage,

  updateMsg,

  deleteMsg,
};

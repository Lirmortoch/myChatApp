import postgreSql from '../db.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';

// Сообщение в том виде, в котором оно уходит клиенту и в сокет (id наружу только public_id)
const messageFields = postgreSql`
  m.public_id AS message_id,
  c.public_id AS chat_id,
  m.message,
  m.created_at,
  m.edited_at,
  u.public_id AS sender_id,
  u.first_name AS sender_name,
  COALESCE(
    (SELECT json_agg(
      json_build_object(
        'url', a.file_url,
        'name', a.file_name,
        'type', a.file_type,
        'created_at', a.created_at
      ) ORDER BY a.id
    ) FROM chat.additionals a WHERE a.message_id = m.id),
    '[]'
  ) AS attachments
`;
const messageTables = postgreSql`
  FROM chat.messages m
  JOIN chat.chats c ON c.id = m.chat_id
  JOIN chat.users u ON u.id = m.sender_id
`;

const getMessageById = async (sql, id) => {
  const [message] = await sql`
    SELECT ${messageFields}
    ${messageTables}
    WHERE m.id = ${id}
  `;

  return message;
};

const getAllMessages = async () => {
  const messages = await postgreSql`
    SELECT public_id
    FROM chat.messages
  `;

  return messages;
};

// Сообщение видно только участнику чата и только если он его не скрыл
const getMsg = async (public_id, user_id) => {
  const [message] = await postgreSql`
    SELECT ${messageFields}
    ${messageTables}
    JOIN chat.chats_members cm
      ON cm.chat_id = m.chat_id
      AND cm.user_id = ${user_id}
      AND cm.deleted = false
      AND cm.restricted = false
    WHERE m.public_id = ${public_id}
      AND NOT EXISTS (
        SELECT 1 FROM chat.messages_hidden mh
        WHERE mh.message_id = m.id AND mh.user_id = ${user_id}
      )
  `;

  return message;
};

// Страница истории: limit сообщений (от старых к новым).
// Без before — самые свежие; с before — те, что старше указанного сообщения.
// Курсор — пара (created_at, id): у сообщений, созданных в одну миллисекунду, одинаковое время.
// Чат помечается прочитанным только при открытии (первая страница), а не при прокрутке вверх.
const getChatMessages = async (user_id, chatId, { limit, before }) => {
  if (before) {
    const [cursor] = await postgreSql`
      SELECT 1 FROM chat.messages WHERE public_id = ${before} AND chat_id = ${chatId}
    `;
    if (!cursor) throw new NotFoundError('Message not found');
  }

  const rows = before
    ? await postgreSql`
        SELECT ${messageFields}
        ${messageTables}
        WHERE m.chat_id = ${chatId}
          AND (m.created_at, m.id) < (
            SELECT created_at, id FROM chat.messages WHERE public_id = ${before}
          )
          AND NOT EXISTS (
            SELECT 1
            FROM chat.messages_hidden mh
            WHERE mh.message_id = m.id
              AND mh.user_id = ${user_id}
          )
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT ${limit + 1}
      `
    : await postgreSql`
        WITH updated_member AS (
          UPDATE chat.chats_members
          SET last_read_at = CURRENT_TIMESTAMP
          WHERE user_id = ${user_id}
            AND chat_id = ${chatId}
          RETURNING chat_id
        )
        SELECT ${messageFields}
        ${messageTables}
        WHERE m.chat_id = (SELECT chat_id FROM updated_member)
          AND NOT EXISTS (
            SELECT 1
            FROM chat.messages_hidden mh
            WHERE mh.message_id = m.id
              AND mh.user_id = ${user_id}
          )
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT ${limit + 1}
      `;

  // запрашивали на одно больше: лишнее сообщение говорит, что есть ещё и более старые
  const hasMore = rows.length > limit;

  return { messages: rows.slice(0, limit).reverse(), hasMore };
};

const insertAdditionals = (sql, attachments, message_id) =>
  sql`
    INSERT INTO chat.additionals ${sql(
      attachments.map((attachment) => ({ ...attachment, message_id })),
      'file_type',
      'file_url',
      'file_name',
      'message_id',
    )}
  `;

const insertMsg = async (message, attachments, chat_id, sender_id) => {
  const insertedMessage = await postgreSql.begin(async (sql) => {
    const [{ id }] = await sql`
      INSERT INTO chat.messages (chat_id, sender_id, message)
      VALUES (${chat_id}, ${sender_id}, ${message})
      RETURNING id
    `;

    if (attachments.length > 0) await insertAdditionals(sql, attachments, id);

    return getMessageById(sql, id);
  });

  return insertedMessage;
};

// message === undefined — текст не трогаем (например, только добавляем файлы)
const updateMessage = async (messageInternalId, message, attachments) => {
  const updatedMessage = await postgreSql.begin(async (sql) => {
    await sql`
      UPDATE chat.messages
      SET message = COALESCE(${message ?? null}, message), edited_at = now()
      WHERE id = ${messageInternalId}
    `;

    if (attachments.length > 0) await insertAdditionals(sql, attachments, messageInternalId);

    const result = await getMessageById(sql, messageInternalId);
    if (result.message.trim() === '' && result.attachments.length === 0) {
      throw new ValidationError('Add text or files to messages');
    }

    return result;
  });

  return updatedMessage;
};

const deleteMessage = async (messageInternalId) => {
  const [deletedMessage] = await postgreSql`
    DELETE FROM chat.messages
    WHERE id = ${messageInternalId}
    RETURNING public_id AS message_id, created_at, edited_at
  `;

  return deletedMessage;
};

export {
  getAllMessages,
  getMsg,
  getChatMessages,

  insertMsg,

  updateMessage,

  deleteMessage,
};

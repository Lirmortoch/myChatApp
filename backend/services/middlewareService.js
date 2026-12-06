import postgreSql from '../db.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const getSessionData = async (identifier) => {
  // Битый идентификатор из cookie — это «нет сессии», а не ошибка БД (22P02)
  if (typeof identifier !== 'string' || !UUID_REGEX.test(identifier)) return undefined;

  const [user] = await postgreSql`
    SELECT
      u.id, u.public_id, u.username, u.first_name, u.last_name, u.email, u.phone_number,
      u.user_about, u.role, u.restricted, u.deleted, u.created_at,
      s.expired_at
    FROM chat.sessions s
    JOIN chat.users u ON s.user_id = u.id
    WHERE s.identifier = ${identifier}
  `;

  return user;
};
const getUserRole = async (user_id) => {
  const [access] = await postgreSql`
    SELECT role FROM chat.users
    WHERE id = ${user_id}
      AND (deleted IS FALSE OR deleted IS NULL)
      AND (restricted IS FALSE OR restricted IS NULL)
  `;

  return access;
};

const isUserRestrict = async (chat_public_id, user_public_id) => {
  const [access] = await postgreSql`
    SELECT 1 FROM chat.chats_members cm
    JOIN chat.chats c on cm.chat_id = c.id
    WHERE c.public_id = ${chat_public_id}
      AND cm.user_id = (SELECT id FROM chat.users WHERE public_id = ${user_public_id})
      AND (cm.deleted IS FALSE OR cm.deleted IS NULL)
      AND (cm.restricted IS FALSE OR cm.restricted IS NULL)
  `;

  return access;
};
const getChatUserRole = async (chat_public_id, user_id) => {
  const [access] = await postgreSql`
    SELECT cm.chat_id, cm.role, c.public_id
    FROM chat.chats_members cm
    JOIN chat.chats c ON cm.chat_id = c.id
    WHERE c.public_id = ${chat_public_id}
      AND cm.user_id = ${user_id}
      AND (cm.deleted IS FALSE OR cm.deleted IS NULL)
      AND (cm.restricted IS FALSE OR cm.restricted IS NULL)
  `;

  return access;
};

// Комнаты сокетов называются public_id чата, поэтому проверяем доступ по нему
const getUserChatAccess = async (user_id, chat_public_id) => {
  const [membership] = await postgreSql`
    SELECT 1 FROM chat.chats_members cm
    JOIN chat.chats c ON c.id = cm.chat_id
    WHERE c.public_id = ${chat_public_id}
      AND cm.user_id = ${user_id}
      AND cm.deleted = false
      AND cm.restricted = false
  `;

  return Boolean(membership);
};

// Сообщение + чат, в котором оно лежит, + состоит ли пользователь в этом чате
const getMessageOwner = async (message_public_id, user_id) => {
  const [message] = await postgreSql`
    SELECT
      m.id, m.public_id, m.sender_id, m.chat_id,
      c.public_id AS chat_public_id,
      (cm.user_id IS NOT NULL) AS is_member
    FROM chat.messages m
    JOIN chat.chats c ON c.id = m.chat_id
    LEFT JOIN chat.chats_members cm
      ON cm.chat_id = m.chat_id
      AND cm.user_id = ${user_id}
      AND cm.deleted = false
      AND cm.restricted = false
    WHERE m.public_id = ${message_public_id}
  `;

  return message;
};

// Для setup_user: в какие комнаты (public_id чатов) входит пользователь
const getUserChats = async (user_id) => {
  const userChats = await postgreSql`
    SELECT c.public_id AS chat_public_id
    FROM chat.chats_members cm
    JOIN chat.chats c ON c.id = cm.chat_id
    WHERE cm.user_id = ${user_id}
      AND cm.deleted = false
      AND cm.restricted = false
  `;

  return userChats;
};

const isSameUser = async (user_public_id, user_id) => {
  const [user] = await postgreSql`
    SELECT 1 FROM chat.users u
    WHERE u.public_id = ${user_public_id}
    AND u.id = ${user_id}
  `;

  return user;
};

export {
  getSessionData,
  getUserRole,

  isUserRestrict,
  getChatUserRole,

  getUserChatAccess,
  getMessageOwner,

  getUserChats,
  isSameUser,
};

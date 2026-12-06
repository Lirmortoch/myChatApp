import postgreSql from '../db.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';

const PUBLIC_TYPES = ['public-channel', 'public-group'];
const PRIVATE_TYPES = ['private-chat', 'private-channel', 'private-group'];

const getAllChats = async () => {
  const chats = await postgreSql`
    SELECT public_id
    FROM chat.chats
  `;

  return chats;
};

const getChat = async (public_id, types) => {
  const [chat] = await postgreSql`
    SELECT
      c.public_id,
      c.name,
      c.type,
      c.description,
      c.url,
      cp.file_url AS chat_avatar_url,
      json_agg(
        json_build_object(
          'public_id', u.public_id,
          'first_name', u.first_name,
          'last_name', u.last_name,
          'username', u.username,
          'role', cm.role,
          'avatar_url', up.file_url
        )
      ) AS members
    FROM chat.chats c
    LEFT JOIN chat.photos cp ON c.photo_id = cp.id
    JOIN chat.chats_members cm ON c.id = cm.chat_id AND cm.deleted = false
    JOIN chat.users u ON cm.user_id = u.id
    LEFT JOIN LATERAL (
      SELECT p.file_url
      FROM chat.user_profile_photos upp
      JOIN chat.photos p ON upp.photo_id = p.public_id
      WHERE upp.user_id = u.id AND upp.is_main = true
      LIMIT 1
    ) up ON true
    WHERE c.public_id = ${public_id}
      AND c.type = ANY(${types})
    GROUP BY c.id, cp.file_url
  `;

  return chat;
};
const getPublicChat = (public_id) => getChat(public_id, PUBLIC_TYPES);
const getPrivateChat = (public_id) => getChat(public_id, PRIVATE_TYPES);

// Список чатов пользователя (для сайдбара). С chat_public_id вернёт только этот чат —
// в таком виде он уходит по сокету в событии added_to_chat.
const getChatsByUser = async (user_id, chat_public_id = null) => {
  const chats = await postgreSql`
    SELECT DISTINCT ON (c.id)
      c.public_id AS chat_public_id,
      c.type AS chat_type,
      c.url AS chat_url,
      cm.last_read_at,

      CASE
        WHEN c.type = 'private-chat' THEN u_other.first_name || ' ' || u_other.last_name
        ELSE c.name
      END AS display_name,

      COALESCE(
        CASE WHEN c.type = 'private-chat' THEN
          (SELECT ph.file_url FROM chat.contact_avatars cav
          JOIN chat.photos ph ON cav.photo_id = ph.public_id
          WHERE cav.contact_id = con.id AND cav.is_main = true)
        END,
        CASE WHEN c.type = 'private-chat' THEN
          (SELECT ph.file_url FROM chat.user_profile_photos upp
          JOIN chat.photos ph ON upp.photo_id = ph.public_id
          WHERE upp.user_id = u_other.id AND upp.is_main = true)
        END,
        (SELECT file_url FROM chat.photos WHERE id = c.photo_id)
      ) AS avatar_url,

      m.message AS last_message,
      m.created_at AS last_message_time,
      u_sender.public_id AS last_sender_public_id,

      (
        SELECT count(*)::int
        FROM chat.messages m2
        WHERE m2.chat_id = c.id
          AND m2.created_at > cm.last_read_at
          AND m2.sender_id != ${user_id}
          AND NOT EXISTS (
            SELECT 1 FROM chat.messages_hidden mh
            WHERE mh.message_id = m2.id AND mh.user_id = ${user_id}
          )
      ) AS unread_count

    FROM chat.chats_members cm
    JOIN chat.chats c ON cm.chat_id = c.id

    LEFT JOIN chat.chats_members cm_other ON (c.type = 'private-chat' AND cm_other.chat_id = c.id AND cm_other.user_id != ${user_id})
    LEFT JOIN chat.users u_other ON cm_other.user_id = u_other.id

    LEFT JOIN chat.contacts con ON (con.owner_id = ${user_id} AND con.user_id = u_other.id)

    LEFT JOIN LATERAL (
      SELECT m3.message, m3.created_at, m3.sender_id
      FROM chat.messages m3
      WHERE m3.chat_id = c.id
        AND NOT EXISTS (
          SELECT 1 FROM chat.messages_hidden mh2
          WHERE mh2.message_id = m3.id AND mh2.user_id = ${user_id}
        )
      ORDER BY m3.created_at DESC
      LIMIT 1
    ) m ON true

    LEFT JOIN chat.users u_sender ON m.sender_id = u_sender.id

    WHERE cm.user_id = ${user_id}
      AND cm.deleted = false
      AND (${chat_public_id}::uuid IS NULL OR c.public_id = ${chat_public_id})
    ORDER BY c.id, m.created_at DESC NULLS LAST
  `;

  return chats;
};

// Создаёт чат. Личный чат (private-chat) между теми же двумя людьми повторно не создаётся.
const insertChat = async ({ recipient_public_id, type, name, description, avatar, creator_id, chatUrl }) => {
  const result = await postgreSql.begin(async (sql) => {
    let recipient = null;
    if (recipient_public_id) {
      [recipient] = await sql`
        SELECT id, public_id FROM chat.users
        WHERE public_id = ${recipient_public_id} AND deleted = false AND restricted = false
      `;
      if (!recipient) throw new NotFoundError('User not found');
      if (recipient.id === creator_id) {
        throw new ValidationError('You cannot create a chat with yourself');
      }
    }

    if (type === 'private-chat') {
      if (!recipient) throw new ValidationError('recipient_public_id is required for a private chat');

      const [existing] = await sql`
        SELECT c.public_id
        FROM chat.chats c
        JOIN chat.chats_members cm1 ON c.id = cm1.chat_id AND cm1.user_id = ${creator_id}
        JOIN chat.chats_members cm2 ON c.id = cm2.chat_id AND cm2.user_id = ${recipient.id}
        WHERE c.type = 'private-chat'
        LIMIT 1
      `;
      if (existing) return { chatPublicId: existing.public_id, recipient, existing: true };
    }

    let photoId = null;
    if (avatar) {
      const [photo] = await sql`INSERT INTO chat.photos ${sql(avatar.photo)} RETURNING id`;
      photoId = photo.id;
    }

    const [chat] = await sql`
      INSERT INTO chat.chats (name, type, description, photo_id, url)
      VALUES (${name || 'Chat'}, ${type}, ${description ?? ''}, ${photoId}, ${chatUrl})
      RETURNING id, public_id
    `;

    const members = [{ chat_id: chat.id, user_id: creator_id, role: 'owner' }];
    if (recipient) members.push({ chat_id: chat.id, user_id: recipient.id, role: 'user' });

    await sql`INSERT INTO chat.chats_members ${sql(members, 'chat_id', 'user_id', 'role')}`;

    return { chatPublicId: chat.public_id, recipient, existing: false };
  });

  return result;
};

const updateChat = async (chat_id, fieldsData, cols, avatar) => {
  const updatedChat = await postgreSql.begin(async (sql) => {
    if (cols.length > 0) {
      await sql`UPDATE chat.chats SET ${sql(fieldsData, cols)} WHERE id = ${chat_id}`;
    }

    if (avatar) {
      const [photo] = await sql`INSERT INTO chat.photos ${sql(avatar.photo)} RETURNING id`;
      await sql`UPDATE chat.chats SET photo_id = ${photo.id} WHERE id = ${chat_id}`;
    }

    const [chat] = await sql`
      SELECT c.public_id, c.name, c.description, c.url, p.file_url AS chat_avatar_url
      FROM chat.chats c
      LEFT JOIN chat.photos p ON p.id = c.photo_id
      WHERE c.id = ${chat_id}
    `;

    return chat;
  });

  return updatedChat;
};

const getChatType = async (chat_id) => {
  const [chat] = await postgreSql`SELECT type FROM chat.chats WHERE id = ${chat_id}`;

  return chat?.type;
};

const getChatMember = async (chat_id, user_public_id) => {
  const [member] = await postgreSql`
    SELECT cm.role, u.id AS user_id, u.public_id, u.first_name, u.last_name, u.username
    FROM chat.chats_members cm
    JOIN chat.users u ON u.id = cm.user_id
    WHERE cm.chat_id = ${chat_id} AND u.public_id = ${user_public_id}
  `;

  return member;
};

const updateChatMembers = async (fieldsData, cols, user_id, chat_id) => {
  const [newAccess] = await postgreSql`
    UPDATE chat.chats_members
    SET ${postgreSql(fieldsData, cols)}
    WHERE chat_id = ${chat_id} AND user_id = ${user_id}
    RETURNING ${postgreSql(cols)}
  `;

  return newAccess;
};

const readMessages = async (user_id, chat_id) => {
  const [updatedRead] = await postgreSql`
    UPDATE chat.chats_members
    SET last_read_at = now()
    WHERE chat_id = ${chat_id} AND user_id = ${user_id}
    RETURNING last_read_at
  `;

  return updatedRead;
};

// Уже состоящий в чате пользователь даёт нарушение chats_members_pk → 409 в errorHandler
const addNewUserToChat = async (user_public_id, chat_id) => {
  const newMember = await postgreSql.begin(async (sql) => {
    const [user] = await sql`
      SELECT id, public_id, first_name, last_name, username
      FROM chat.users
      WHERE public_id = ${user_public_id} AND deleted = false AND restricted = false
    `;
    if (!user) throw new NotFoundError('User not found');

    await sql`INSERT INTO chat.chats_members (chat_id, user_id) VALUES (${chat_id}, ${user.id})`;

    return user;
  });

  return newMember;
};
const deleteUserFromChat = async (user_id, chat_id) => {
  const [removed] = await postgreSql`
    DELETE FROM chat.chats_members
    WHERE chat_id = ${chat_id} AND user_id = ${user_id}
    RETURNING user_id
  `;

  return removed;
};

// chats_members.chat_id без ON DELETE CASCADE, поэтому сначала убираем участников
const deleteChat = async (chat_id) => {
  const deletedChat = await postgreSql.begin(async (sql) => {
    await sql`DELETE FROM chat.chats_members WHERE chat_id = ${chat_id}`;

    const [chat] = await sql`
      DELETE FROM chat.chats
      WHERE id = ${chat_id}
      RETURNING name, url, public_id
    `;

    return chat;
  });

  return deletedChat;
};

export {
  PUBLIC_TYPES,
  PRIVATE_TYPES,

  getAllChats,
  getPrivateChat,
  getPublicChat,
  getChatsByUser,
  getChatType,
  getChatMember,

  insertChat,

  addNewUserToChat,
  deleteUserFromChat,

  updateChat,
  updateChatMembers,
  readMessages,

  deleteChat,
};

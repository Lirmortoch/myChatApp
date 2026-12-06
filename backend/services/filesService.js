import postgreSql from '../db.js';

// Вложение видно только участнику чата, в котором лежит сообщение, и только если он его не скрыл
const getAttachmentForUser = async (file_url, user_id) => {
  const [attachment] = await postgreSql`
    SELECT a.file_name
    FROM chat.additionals a
    JOIN chat.messages m ON m.id = a.message_id
    JOIN chat.chats_members cm
      ON cm.chat_id = m.chat_id
      AND cm.user_id = ${user_id}
      AND cm.deleted = false
      AND cm.restricted = false
    WHERE a.file_url = ${file_url}
      AND NOT EXISTS (
        SELECT 1 FROM chat.messages_hidden mh
        WHERE mh.message_id = m.id AND mh.user_id = ${user_id}
      )
  `;

  return attachment;
};

export { getAttachmentForUser };

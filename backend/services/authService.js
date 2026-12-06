import postgreSql from '../db.js';

const insertSession = async (user_id, sessionData, expireDate, currentDate) => {
  const [session] = await postgreSql`
    INSERT INTO chat.sessions (user_id, ip_address, user_agent, expired_at, last_seen_at, created_at)
    VALUES (${user_id}, ${sessionData.ip_address}, ${sessionData.user_agent}, ${expireDate}, ${currentDate}, ${currentDate})
    RETURNING identifier
  `;

  return session;
};
const deleteSession = async (identifier) => {
  await postgreSql`
    DELETE FROM chat.sessions
    WHERE identifier = ${identifier}
  `;
};

export {
  insertSession,
  deleteSession,
};

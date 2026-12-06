import postgreSql from '../db.js';

const AVATAR_COLUMNS = 'file_type, file_url, file_name, width, height, public_id';

const getAllUsers = async () => {
  const users = await postgreSql`
    SELECT public_id
    FROM chat.users
  `;

  return users;
};
const getUser = async (public_id) => {
  const [user] = await postgreSql`
    SELECT
      u.public_id,
      u.first_name,
      u.last_name,
      u.username,
      u.user_about,
      u.email,
      u.phone_number,
      u.created_at,
      u.deleted,
      u.restricted,
      u.role,

      CASE WHEN ph.id IS NOT NULL THEN
        json_build_object(
          'url', ph.file_url,
          'type', ph.file_type,
          'width', ph.width,
          'height', ph.height,
          'name', ph.file_name,
          'is_main', upp.is_main,
          'created_at', upp.created_at,
          'updated_at', upp.updated_at
        )
      ELSE NULL END AS avatar
    FROM chat.users u
    LEFT JOIN chat.user_profile_photos upp ON u.id = upp.user_id AND upp.is_main = true
    LEFT JOIN chat.photos ph ON upp.photo_id = ph.public_id
    WHERE u.public_id = ${public_id}::uuid
  `;

  return user;
};
const getUserByUsername = async (username) => {
  const [user] = await postgreSql`
    SELECT username, password_hash, id, public_id, deleted, restricted
    FROM chat.users u
    WHERE u.username = ${username}
  `;

  return user;
};
// id и роль того, чьи права собираются менять (для проверки рангов)
const getUserAccessInfo = async (public_id) => {
  const [user] = await postgreSql`
    SELECT id, role FROM chat.users WHERE public_id = ${public_id}::uuid
  `;

  return user;
};

const insertUser = async (fieldsData, avatar, password_hash) => {
  const { first_name, last_name, username, email, phone_number, user_about } = fieldsData;

  const insertedUser = await postgreSql.begin(async (sql) => {
    const [created] = await sql`
      INSERT INTO chat.users (first_name, last_name, username, password_hash, email, phone_number, user_about)
      VALUES (
        ${first_name},
        ${last_name || ''},
        ${username},
        ${password_hash},
        ${email},
        ${phone_number || ''},
        ${user_about || ''}
      )
      RETURNING id, first_name, last_name, username, email, phone_number, user_about, public_id
    `;
    const { id, ...usersData } = created;

    let usersAvatar = null;
    if (avatar) {
      const [photo] = await sql`
        INSERT INTO chat.photos ${sql(avatar.photo)}
        RETURNING ${sql.unsafe(AVATAR_COLUMNS)}
      `;

      await sql`
        INSERT INTO chat.user_profile_photos (is_main, user_id, photo_id)
        VALUES (${avatar.is_main}, ${id}, ${photo.public_id})
      `;

      usersAvatar = { is_main: avatar.is_main, photo };
    }

    return { usersData, usersAvatar };
  });

  return insertedUser;
};

// cols может быть пустым — тогда меняется только аватарка
const updateUserInfo = async (fieldsData, cols, user_id, avatar) => {
  const updatedUserInfo = await postgreSql.begin(async (sql) => {
    let updatedUserData = null;
    if (cols.length > 0) {
      [updatedUserData] = await sql`
        UPDATE chat.users
        SET ${sql(fieldsData, cols)}
        WHERE id = ${user_id}
        RETURNING ${sql(cols)}, public_id
      `;
    }

    let updatedUserAvatar = null;
    if (avatar) {
      const [photo] = await sql`
        INSERT INTO chat.photos ${sql(avatar.photo)}
        RETURNING ${sql.unsafe(AVATAR_COLUMNS)}
      `;

      // main-аватарка у пользователя одна (уникальный индекс) — прежнюю снимаем
      if (avatar.is_main) {
        await sql`
          UPDATE chat.user_profile_photos
          SET is_main = false, updated_at = now()
          WHERE user_id = ${user_id} AND is_main = true
        `;
      }

      await sql`
        INSERT INTO chat.user_profile_photos (is_main, user_id, photo_id)
        VALUES (${avatar.is_main}, ${user_id}, ${photo.public_id})
      `;

      updatedUserAvatar = { is_main: avatar.is_main, photo };
    }

    return { updatedUserData, updatedUserAvatar };
  });

  return updatedUserInfo;
};
const getPasswordHash = async (user_id) => {
  const [user] = await postgreSql`SELECT password_hash FROM chat.users WHERE id = ${user_id}`;

  return user?.password_hash;
};
// Меняет пароль и закрывает все сессии, кроме текущей; возвращает, сколько сессий закрыто
const updateUserPassword = async (password_hash, user_id, keepIdentifier) => {
  const revoked = await postgreSql.begin(async (sql) => {
    await sql`
      UPDATE chat.users
      SET password_hash = ${password_hash}
      WHERE id = ${user_id}
    `;

    const closed = await sql`
      DELETE FROM chat.sessions
      WHERE user_id = ${user_id} AND identifier != ${keepIdentifier}
      RETURNING id
    `;

    return closed.length;
  });

  return revoked;
};
const updateUserAccess = async (fieldsData, cols, public_id) => {
  const [newAccess] = await postgreSql`
    UPDATE chat.users u
    SET ${postgreSql(fieldsData, cols)}
    WHERE u.public_id = ${public_id}
    RETURNING ${postgreSql(cols)}, u.public_id
  `;

  return newAccess;
};

// «Удаление» мягкое: строка остаётся (на неё ссылаются чаты и контакты), доступ закрывается
const deleteUser = async (user_id) => {
  const deletedUser = await postgreSql.begin(async (sql) => {
    const [user] = await sql`
      UPDATE chat.users
      SET deleted = true, delete_reason = 'Deleted by the user'
      WHERE id = ${user_id}
      RETURNING first_name, username, email, phone_number, created_at, deleted, delete_reason, restricted, restrict_reason, role, public_id, last_name, user_about
    `;

    await sql`DELETE FROM chat.sessions WHERE user_id = ${user_id}`;

    return user;
  });

  return deletedUser;
};

export {
  getAllUsers,
  getUser,
  getUserByUsername,
  getUserAccessInfo,
  getPasswordHash,

  insertUser,

  updateUserInfo,
  updateUserPassword,
  updateUserAccess,

  deleteUser,
};

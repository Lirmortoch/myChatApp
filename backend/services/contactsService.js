import postgreSql from '../db.js';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';

const AVATAR_COLUMNS = 'file_type, file_url, file_name, width, height, public_id';

const getAllContacts = async () => {
  const contacts = await postgreSql`
    SELECT public_id
    FROM chat.contacts
  `;

  return contacts;
};

// Контакт виден только его владельцу
const getContact = async (public_id, owner_id) => {
  const [contact] = await postgreSql`
    SELECT
      c.phone_number,
      c.email,
      c.first_name,
      c.last_name,
      c.created_at,
      c.public_id,
      u.public_id AS user_public_id,

      (SELECT json_agg(
        json_build_object(
          'url', ph.file_url,
          'is_main', ca.is_main,
          'created_at', ca.created_at
        ) ORDER BY ca.created_at DESC
      ) FROM chat.contact_avatars ca
        JOIN chat.photos ph ON ca.photo_id = ph.public_id
        WHERE ca.contact_id = c.id
      ) AS custom_avatars_history,

      (SELECT json_agg(
        json_build_object(
          'url', ph.file_url,
          'is_main', upp.is_main,
          'created_at', upp.created_at
        ) ORDER BY upp.created_at DESC
      ) FROM chat.user_profile_photos upp
        JOIN chat.photos ph ON upp.photo_id = ph.public_id
        WHERE upp.user_id = c.user_id
      ) AS global_avatars_history

    FROM chat.contacts c
    JOIN chat.users u ON u.id = c.user_id
    WHERE c.public_id = ${public_id} AND c.owner_id = ${owner_id}
  `;

  return contact;
};

const avatarOf = (sql, contactId) => sql`
  SELECT
    CASE
      WHEN ph_ca.public_id IS NOT NULL THEN
        json_build_object(
          'url', ph_ca.file_url,
          'type', ph_ca.file_type,
          'name', ph_ca.file_name,
          'height', ph_ca.height,
          'width', ph_ca.width,
          'is_main', ca.is_main,
          'created_at', ca.created_at,
          'updated_at', ca.updated_at
        )
      WHEN ph_upp.public_id IS NOT NULL THEN
        json_build_object(
          'url', ph_upp.file_url,
          'type', ph_upp.file_type,
          'name', ph_upp.file_name,
          'height', ph_upp.height,
          'width', ph_upp.width,
          'is_main', upp.is_main,
          'created_at', upp.created_at,
          'updated_at', upp.updated_at
        )
    END AS avatar
  FROM chat.contacts c
  LEFT JOIN chat.contact_avatars ca ON (ca.contact_id = c.id AND ca.is_main = true)
  LEFT JOIN chat.photos ph_ca ON ca.photo_id = ph_ca.public_id
  LEFT JOIN chat.user_profile_photos upp ON (upp.user_id = c.user_id AND upp.is_main = true)
  LEFT JOIN chat.photos ph_upp ON upp.photo_id = ph_upp.public_id
  WHERE c.id = ${contactId}
`;

const getUsersContacts = async (user_id) => {
  const contacts = await postgreSql`
    SELECT
      c.phone_number,
      c.email,
      c.first_name,
      c.last_name,
      c.created_at,
      c.public_id,
      u.public_id AS user_public_id,

      COALESCE(
        CASE WHEN ph_ca.public_id IS NOT NULL THEN
          json_build_object(
            'url', ph_ca.file_url,
            'type', ph_ca.file_type,
            'name', ph_ca.file_name,
            'height', ph_ca.height,
            'width', ph_ca.width,
            'is_main', ca.is_main,
            'created_at', ca.created_at,
            'updated_at', ca.updated_at
          )
        END,

        CASE WHEN ph_upp.public_id IS NOT NULL THEN
          json_build_object(
            'url', ph_upp.file_url,
            'type', ph_upp.file_type,
            'name', ph_upp.file_name,
            'height', ph_upp.height,
            'width', ph_upp.width,
            'is_main', upp.is_main,
            'created_at', upp.created_at,
            'updated_at', upp.updated_at
          )
        END
      ) AS avatar
    FROM chat.contacts c
    JOIN chat.users u ON u.id = c.user_id

    LEFT JOIN chat.contact_avatars ca ON (ca.contact_id = c.id AND ca.is_main = true)
    LEFT JOIN chat.photos ph_ca ON ca.photo_id = ph_ca.public_id
    LEFT JOIN chat.user_profile_photos upp ON (upp.user_id = c.user_id AND upp.is_main = true)
    LEFT JOIN chat.photos ph_upp ON upp.photo_id = ph_upp.public_id

    WHERE c.owner_id = ${user_id}
    ORDER BY c.id
  `;

  return contacts;
};

const insertContact = async (fieldsData, ownerId, avatar) => {
  const { first_name, last_name, phone_number, email, user_public_id } = fieldsData;

  const insertedContact = await postgreSql.begin(async (sql) => {
    const [target] = await sql`SELECT id FROM chat.users WHERE public_id = ${user_public_id}::uuid`;
    if (!target) throw new NotFoundError('User not found');
    if (target.id === ownerId) throw new ValidationError('You cannot add yourself as a contact');

    const [duplicate] = await sql`
      SELECT 1 FROM chat.contacts WHERE owner_id = ${ownerId} AND user_id = ${target.id}
    `;
    if (duplicate) throw new ConflictError('Contact already exists');

    const [created] = await sql`
      INSERT INTO chat.contacts (phone_number, first_name, last_name, email, user_id, owner_id)
      VALUES (${phone_number ?? ''}, ${first_name}, ${last_name ?? ''}, ${email}, ${target.id}, ${ownerId})
      RETURNING id, phone_number, first_name, last_name, email, public_id
    `;
    const { id, ...insertedContactData } = created;

    if (avatar) {
      const [photo] = await sql`
        INSERT INTO chat.photos ${sql(avatar.photo)}
        RETURNING ${sql.unsafe(AVATAR_COLUMNS)}
      `;
      await sql`
        INSERT INTO chat.contact_avatars (is_main, contact_id, photo_id)
        VALUES (${avatar.is_main}, ${id}, ${photo.public_id})
      `;
    }

    // своя аватарка контакта, а если её нет — аватарка самого пользователя
    const [{ avatar: insertedContactAvatar }] = await avatarOf(sql, id);

    return { insertedContactData: { ...insertedContactData, user_public_id }, insertedContactAvatar };
  });

  return insertedContact;
};

const updateContactInfo = async (fieldsData, cols, public_id, owner_id) => {
  const [updatedContact] = await postgreSql`
    UPDATE chat.contacts
    SET ${postgreSql(fieldsData, cols)}
    WHERE public_id = ${public_id} AND owner_id = ${owner_id}
    RETURNING ${postgreSql(cols)}, public_id
  `;

  return updatedContact;
};
const updateContactAvatar = async (avatar, contact_public_id, owner_id) => {
  const updatedAvatar = await postgreSql.begin(async (sql) => {
    const [contact] = await sql`
      SELECT id FROM chat.contacts WHERE public_id = ${contact_public_id} AND owner_id = ${owner_id}
    `;
    if (!contact) throw new NotFoundError('Contact not found');

    const [photo] = await sql`
      INSERT INTO chat.photos ${sql(avatar.photo)}
      RETURNING ${sql.unsafe(AVATAR_COLUMNS)}
    `;

    // main-аватарка у контакта одна (уникальный индекс) — прежнюю снимаем
    if (avatar.is_main) {
      await sql`
        UPDATE chat.contact_avatars
        SET is_main = false, updated_at = now()
        WHERE contact_id = ${contact.id} AND is_main = true
      `;
    }

    await sql`
      INSERT INTO chat.contact_avatars (is_main, contact_id, photo_id)
      VALUES (${avatar.is_main}, ${contact.id}, ${photo.public_id})
    `;

    return { is_main: avatar.is_main, photo };
  });

  return updatedAvatar;
};

const deleteContact = async (public_id, owner_id) => {
  const [deletedContact] = await postgreSql`
    DELETE FROM chat.contacts
    WHERE public_id = ${public_id} AND owner_id = ${owner_id}
    RETURNING phone_number, first_name, last_name, email, public_id
  `;

  return deletedContact;
};

export {
  getAllContacts,
  getContact,
  getUsersContacts,

  insertContact,

  updateContactInfo,
  updateContactAvatar,

  deleteContact,
};

import {
  getAllContacts as _getAllContacts,
  getContact as _getContact,
  getUsersContacts as _getUsersContacts,
  insertContact,
  updateContactInfo as _updateContactInfo,
  updateContactAvatar as _updateContactAvatar,
  deleteContact as _deleteContact,
} from '../services/contactsService.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { buildAvatar, toBool } from '../utils/files.js';

const getAllContacts = async (request, response) => {
  const contacts = await _getAllContacts();

  response.json(contacts);
};
const getContact = async (request, response) => {
  const contact = await _getContact(request.params.public_id, request.user.id);

  if (!contact) throw new NotFoundError('Contact not found');

  response.json(contact);
};
const getUserContacts = async (request, response) => {
  const contacts = await _getUsersContacts(request.user.id);

  response.json(contacts);
};

const addNewContact = async (request, response) => {
  const { first_name, email, user_public_id } = request.body;

  if (!first_name || !email || !user_public_id) {
    throw new ValidationError('Missing required field');
  }

  const avatar = await buildAvatar(request.file, true);

  const insertedContact = await insertContact(request.body, request.user.id, avatar);

  response.status(201).json(insertedContact);
};

const updateContactInfo = async (request, response) => {
  const updatedContact = await _updateContactInfo(
    request.body,
    request.cols,
    request.params.public_id,
    request.user.id,
  );

  if (!updatedContact) throw new NotFoundError('Contact not found');

  response.status(200).json(updatedContact);
};
const updateContactAvatar = async (request, response) => {
  const avatar = await buildAvatar(request.file, toBool(request.body.avatar_is_main, true));

  if (!avatar) throw new ValidationError('Avatar file is required');

  const updatedAvatar = await _updateContactAvatar(avatar, request.params.public_id, request.user.id);

  response.status(200).json(updatedAvatar);
};

const deleteContact = async (request, response) => {
  const deletedContact = await _deleteContact(request.params.public_id, request.user.id);

  if (!deletedContact) throw new NotFoundError('Contact not found');

  response.status(200).json(deletedContact);
};

export {
  getAllContacts,
  getContact,
  getUserContacts,

  addNewContact,

  updateContactInfo,
  updateContactAvatar,

  deleteContact,
};

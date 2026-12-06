import express from 'express';
const ContactsRouter = express.Router();

import {
  getAllContacts,
  getContact,
  getUserContacts,
  addNewContact,
  updateContactInfo,
  updateContactAvatar,
  deleteContact,
} from '../controllers/contactsController.js';
import {
  checkSelf,
  checkUserPrivileges,
  contactAvatarList,
  contactCreateList,
  contactUpdateList,
  fieldWhiteList,
} from '../utils/middleware.js';
import { uploadAvatar } from '../utils/multer.js';
import contactSchema from '../validation/schemas/contact.schema.js';
import { validator } from '../validation/utils/middleware.js';

ContactsRouter.get('/', checkUserPrivileges('owner'), getAllContacts);
ContactsRouter.get('/user/:public_id', checkSelf, getUserContacts);
ContactsRouter.get('/:public_id', getContact);

ContactsRouter.post(
  '/',
  uploadAvatar,
  fieldWhiteList(contactCreateList),
  validator(contactSchema),
  addNewContact,
);

ContactsRouter.put(
  '/:public_id',
  fieldWhiteList(contactUpdateList),
  validator(contactSchema),
  updateContactInfo,
);
ContactsRouter.put(
  '/contact/avatar/:public_id',
  uploadAvatar,
  fieldWhiteList(contactAvatarList),
  validator(contactSchema),
  updateContactAvatar,
);

ContactsRouter.delete('/:public_id', deleteContact);

export default ContactsRouter;

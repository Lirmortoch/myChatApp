import express from 'express';
const UsersRouter = express.Router();

import {
  getUsers,
  getUser,
  signupUser,
  updateUserInfo,
  updateUserPrivileges,
  deleteUser,
  updateUserPassword,
} from '../controllers/usersController.js';
import {
  adminList,
  checkSelf,
  checkUserAccess,
  checkUserPrivileges,
  fieldWhiteList,
  passwordList,
  signupList,
  userUpdateList,
} from '../utils/middleware.js';
import { uploadAvatar } from '../utils/multer.js';
import userSchema from '../validation/schemas/user.schema.js';
import { validator } from '../validation/utils/middleware.js';

UsersRouter.get('/', checkUserAccess, checkUserPrivileges('owner'), getUsers);
UsersRouter.get('/:public_id', checkUserAccess, getUser);
UsersRouter.post('/signup', uploadAvatar, fieldWhiteList(signupList), validator(userSchema), signupUser);

// Сначала доступ, потом multer: иначе анонимный запрос успевает записать файл на диск
UsersRouter.put(
  '/:public_id',
  checkUserAccess,
  checkSelf,
  uploadAvatar,
  fieldWhiteList(userUpdateList),
  validator(userSchema),
  updateUserInfo,
);
UsersRouter.put(
  '/password/user/:public_id',
  checkUserAccess,
  checkSelf,
  fieldWhiteList(passwordList),
  validator(userSchema),
  updateUserPassword,
);
UsersRouter.put(
  '/access/user/:public_id',
  checkUserAccess,
  checkUserPrivileges('med-admin', 'high-admin', 'owner'),
  fieldWhiteList(adminList),
  validator(userSchema),
  updateUserPrivileges,
);

UsersRouter.delete('/delete_self/:public_id', checkUserAccess, checkSelf, deleteUser);

export default UsersRouter;

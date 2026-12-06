import express from 'express';
const AuthRouter = express.Router();

import { addSession, deleteSession } from '../controllers/authController.js';
import { checkUserAccess, fieldWhiteList, loginList } from '../utils/middleware.js';
import userSchema from '../validation/schemas/user.schema.js';
import { validator } from '../validation/utils/middleware.js';

AuthRouter.post('/user/login', fieldWhiteList(loginList), validator(userSchema), addSession);
AuthRouter.delete('/user/logout', checkUserAccess, deleteSession);

export default AuthRouter;

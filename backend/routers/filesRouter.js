import path from 'node:path';
import express from 'express';

import { getAttachmentForUser } from '../services/filesService.js';
import { NotFoundError } from '../utils/errors.js';
import { checkUserAccess } from '../utils/middleware.js';
import { additionalsDir, avatarsDir } from '../utils/multer.js';

const FilesRouter = express.Router();



FilesRouter.use((request, response, next) => {
  response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
});


FilesRouter.use(
  '/avatars',
  express.static(avatarsDir, { index: false, dotfiles: 'ignore', maxAge: '7d', immutable: true }),
);


const INLINE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

FilesRouter.get('/additionals/:filename', checkUserAccess, async (request, response, next) => {
  const filename = path.basename(request.params.filename); 

  const attachment = await getAttachmentForUser(`/uploads/additionals/${filename}`, request.user.id);
  if (!attachment) throw new NotFoundError('File not found');

  
  
  if (!INLINE_EXTENSIONS.has(path.extname(filename).toLowerCase())) {
    response.attachment(attachment.file_name);
  }

  response.set('Cache-Control', 'private, max-age=3600');
  response.sendFile(filename, { root: additionalsDir, dotfiles: 'deny', cacheControl: false }, (err) => {
    if (err) next(err);
  });
});

export default FilesRouter;

import path from 'node:path';
import express from 'express';

import { getAttachmentForUser } from '../services/filesService.js';
import { NotFoundError } from '../utils/errors.js';
import { checkUserAccess } from '../utils/middleware.js';
import { additionalsDir, avatarsDir } from '../utils/multer.js';

const FilesRouter = express.Router();

// Картинка по ссылке из <img> должна открываться и на другом origin (у фронта он свой),
// а helmet по умолчанию это запрещает (Cross-Origin-Resource-Policy: same-origin)
FilesRouter.use((request, response, next) => {
  response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
});

// Аватарки видны всем: имя файла случайное, а расширение берётся из проверенного типа
FilesRouter.use(
  '/avatars',
  express.static(avatarsDir, { index: false, dotfiles: 'ignore', maxAge: '7d', immutable: true }),
);

// Вложения — только участникам чата, в котором лежит сообщение
const INLINE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

FilesRouter.get('/additionals/:filename', checkUserAccess, async (request, response, next) => {
  const filename = path.basename(request.params.filename); // отрезает любые «../»

  const attachment = await getAttachmentForUser(`/uploads/additionals/${filename}`, request.user.id);
  if (!attachment) throw new NotFoundError('File not found');

  // Всё, кроме картинок, отдаётся только на скачивание: иначе загруженный .html
  // исполнился бы на нашем origin
  if (!INLINE_EXTENSIONS.has(path.extname(filename).toLowerCase())) {
    response.attachment(attachment.file_name);
  }

  response.set('Cache-Control', 'private, max-age=3600');
  response.sendFile(filename, { root: additionalsDir, dotfiles: 'deny', cacheControl: false }, (err) => {
    if (err) next(err);
  });
});

export default FilesRouter;

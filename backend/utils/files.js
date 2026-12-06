import path from 'node:path';
import sharp from 'sharp';

import { ValidationError } from './errors.js';

// Поля multipart приходят строками: 'true' / 'false'
export const toBool = (value, fallback) => {
  if (value === undefined || value === '') return fallback;

  return value === true || value === 'true' || value === '1';
};

// В БД лежит веб-путь (/uploads/<папка>/<файл>): по нему же файл отдаёт FilesRouter.
// Путь на диске (file.path) нужен только для чтения файла на сервере.
export const toWebPath = (file) => `/uploads/${path.basename(file.destination)}/${file.filename}`;

// file_name в БД — varchar(50)
const shortName = (name) => {
  if (name.length <= 50) return name;

  const extension = path.extname(name).slice(0, 10);
  return name.slice(0, 50 - extension.length) + extension;
};

export const buildAvatar = async (file, isMain = true) => {
  if (!file) return null;

  let metadata;
  try {
    metadata = await sharp(file.path).metadata();
  } catch {
    throw new ValidationError('Avatar must be an image');
  }

  return {
    photo: {
      file_type: file.mimetype,
      file_url: toWebPath(file),
      file_name: shortName(file.originalname),
      width: metadata.width,
      height: metadata.height,
    },
    is_main: isMain,
  };
};

export const buildAttachments = (files = []) =>
  files.map((file) => ({
    file_type: file.mimetype,
    file_url: toWebPath(file),
    file_name: shortName(file.originalname),
  }));

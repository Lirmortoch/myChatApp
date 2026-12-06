import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';

import { ValidationError } from './errors.js';

const rootDir = path.resolve();

export const avatarsDir = path.join(rootDir, 'uploads', 'avatars');
export const additionalsDir = path.join(rootDir, 'uploads', 'additionals');

fs.mkdirSync(avatarsDir, { recursive: true });
fs.mkdirSync(additionalsDir, { recursive: true });

// Ограничения на загрузки (превышение — 413 / 400 из errorHandler)
export const AVATAR_MAX_SIZE = 5 * 1024 * 1024;
export const FILE_MAX_SIZE = 25 * 1024 * 1024;
export const FILES_MAX_COUNT = 10;

// Расширение аватарки берём из типа, а не из имени файла от клиента:
// так под видом картинки не получится сохранить .html или .js
const AVATAR_TYPES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const uniqueSuffix = () => `${Date.now()}-${Math.round(Math.random() * 1e9)}`;

const avatarStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, avatarsDir);
  },
  filename: (req, file, cb) => {
    cb(null, `${file.fieldname}-${uniqueSuffix()}${AVATAR_TYPES[file.mimetype]}`);
  },
});

const additionalsStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, additionalsDir);
  },
  filename: (req, file, cb) => {
    // расширение сохраняем (по нему браузер понимает, что это за файл), но только из безопасных символов
    const extension = path.extname(file.originalname).replace(/[^.a-zA-Z0-9]/g, '').slice(0, 10);

    cb(null, `${file.fieldname}-${uniqueSuffix()}${extension}`);
  },
});

const avatarFilter = (req, file, cb) => {
  if (AVATAR_TYPES[file.mimetype]) return cb(null, true);

  cb(new ValidationError('Only JPEG, PNG, WebP and GIF images are allowed'));
};

const avatarUpload = multer({
  storage: avatarStorage,
  fileFilter: avatarFilter,
  limits: { fileSize: AVATAR_MAX_SIZE, files: 1 },
});
const additionalsUpload = multer({
  storage: additionalsStorage,
  limits: { fileSize: FILE_MAX_SIZE, files: FILES_MAX_COUNT },
});

export const uploadAvatar = avatarUpload.single('avatar');
export const uploadChatFile = additionalsUpload.array('files');
export const uploadAnything = avatarUpload.any();

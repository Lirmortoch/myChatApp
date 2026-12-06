-- 1) MIME-тип не помещался в varchar(15): application/json, .docx и многие другие давали ошибку
--    «Value is too long». 127 символов — максимальная длина типа по RFC 6838.
ALTER TABLE chat.photos ALTER COLUMN file_type TYPE varchar(127);
ALTER TABLE chat.additionals ALTER COLUMN file_type TYPE varchar(127);

-- 2) file_url теперь веб-путь вида /uploads/avatars/<файл>, по нему файл отдаёт сервер.
--    Раньше там лежал путь на диске (uploads\avatars\x.png): приводим такие строки к новому виду.
UPDATE chat.photos
SET file_url = '/' || replace(file_url, '\', '/')
WHERE file_url ~ '^uploads[\\/]';

UPDATE chat.additionals
SET file_url = '/' || replace(file_url, '\', '/')
WHERE file_url ~ '^uploads[\\/]';

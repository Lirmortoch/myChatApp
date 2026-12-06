import Joi from 'joi';

// ?limit=50&before=<message_id>: последние limit сообщений или limit сообщений старше before
const historyQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(50),
  before: Joi.string().guid(),
});

export default historyQuerySchema;

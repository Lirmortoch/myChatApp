import Joi from 'joi';


const historyQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(50),
  before: Joi.string().guid(),
});

export default historyQuerySchema;

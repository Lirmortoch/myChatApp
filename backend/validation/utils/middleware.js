import { ValidationError } from '../../utils/errors.js';

// source — ключ тела запроса, который нужно проверить (например, 'filters'); без него проверяется всё тело
const validator = (schema, source) => {
  return (request, response, next) => {
    const dataToValidate = source ? request.body?.[source] : request.body;

    const { error } = schema.validate(dataToValidate, {
      abortEarly: false,
      allowUnknown: true,
    });

    if (error) {
      throw new ValidationError(
        'Validation error',
        error.details.map((detail) => detail.message),
      );
    }

    next();
  };
};

export { validator };

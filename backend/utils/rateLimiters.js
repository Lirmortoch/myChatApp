import { rateLimit } from 'express-rate-limit';

import { AppError } from './errors.js';


const skipInTests = () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT !== '1';

export const createLimiter = (options) =>
  rateLimit({
    windowMs: 10 * 60 * 1000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    ipv6Subnet: 60,
    skip: skipInTests,
    
    handler: (request, response, next) => {
      next(new AppError('Too many requests, please try again later', 429));
    },
    ...options,
  });


export const apiLimiter = createLimiter({ limit: 600 });


export const loginLimiter = createLimiter({ limit: 10, skipSuccessfulRequests: true });


export const signupLimiter = createLimiter({ windowMs: 60 * 60 * 1000, limit: 10 });


export const passwordLimiter = createLimiter({ limit: 10, skipSuccessfulRequests: true });

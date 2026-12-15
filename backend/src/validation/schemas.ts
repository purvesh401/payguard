import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().trim().email('Valid email address is required').max(120),
  password: z.string().min(1, 'Password is required').max(200),
});

export const createPayoutSchema = z
  .object({
    idempotencyKey: z
      .string({ error: 'idempotencyKey must be a string' })
      .trim()
      .min(4, 'idempotencyKey must be between 4 and 100 characters')
      .max(100, 'idempotencyKey must be between 4 and 100 characters'),
    billReference: z
      .string({ error: 'billReference must be a string' })
      .trim()
      .min(2, 'billReference must be between 2 and 50 characters')
      .max(50, 'billReference must be between 2 and 50 characters'),
    reserveAccountId: z
      .number({ error: 'reserveAccountId must be an integer' })
      .int('reserveAccountId must be an integer')
      .positive('reserveAccountId must be positive')
      .default(1),
    vendorAccountId: z
      .number({ error: 'vendorAccountId must be an integer' })
      .int('vendorAccountId must be an integer')
      .positive('vendorAccountId must be positive')
      .default(2),
    grossAmountPaise: z
      .number({ error: 'grossAmountPaise must be an integer in paise' })
      .int('grossAmountPaise must be a whole integer in paise')
      .positive('grossAmountPaise must be greater than 0')
      .max(Number.MAX_SAFE_INTEGER, 'grossAmountPaise exceeds maximum safe integer'),
    tdsRatePercent: z.union([z.literal(2), z.literal(10)], {
      error: 'tdsRatePercent must be strictly 2 (Sec 194C) or 10 (Sec 194J)',
    }),
  })
  .refine((data) => data.reserveAccountId !== data.vendorAccountId, {
    message: 'reserveAccountId and vendorAccountId must be distinct accounts',
    path: ['vendorAccountId'],
  });

export const payoutIdParamSchema = z.object({
  id: z
    .string()
    .regex(/^[1-9]\d*$/, 'Payout ID must be a positive integer')
    .transform(Number)
    .refine((n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647, {
      message: 'Payout ID is out of valid 32-bit integer range',
    }),
});

/**
 * Validates `req.body` against a Zod schema and returns structured 400 fieldErrors on failure.
 */
export function validateBody<T extends z.ZodTypeAny>(schema: T) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Validation failed',
        code: 'VALIDATION_ERROR',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }
    req.body = parsed.data;
    next();
  };
}

/**
 * Validates `req.params` against a Zod schema and returns structured 400 fieldErrors on failure.
 */
export function validateParams<T extends z.ZodTypeAny>(schema: T) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const parsed = schema.safeParse(req.params);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid route parameters',
        code: 'VALIDATION_ERROR',
        fieldErrors: parsed.error.flatten().fieldErrors,
      });
      return;
    }
    req.params = parsed.data as unknown as Request['params'];
    next();
  };
}

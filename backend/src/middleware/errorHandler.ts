import { Request, Response, NextFunction } from 'express';

/**
 * Domain/HTTP error with explicit status code and machine-readable error code.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, message: string, code = 'APP_ERROR') {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

/**
 * Emits one structured JSON audit log line per completed HTTP request.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const startNs = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(((Number(process.hrtime.bigint() - startNs)) / 1e6).toFixed(2));
    const entry = {
      ts: new Date().toISOString(),
      method: req.method,
      path: req.originalUrl ? req.originalUrl.split('?')[0] : req.path,
      statusCode: res.statusCode,
      durationMs,
      userId: req.user?.userId ?? null,
      role: req.user?.role ?? null,
    };
    console.log(JSON.stringify(entry));
  });
  next();
}

interface PgErrorLike {
  code?: string;
  type?: string;
  status?: number;
  message?: string;
  stack?: string;
}

const PG_ERROR_MAP: Record<string, { status: number; message: string; code: string }> = {
  '23514': {
    status: 422,
    message: 'Database check constraint violated',
    code: 'CHECK_VIOLATION',
  },
  '23505': {
    status: 409,
    message: 'Duplicate resource conflict',
    code: 'UNIQUE_VIOLATION',
  },
  '23503': {
    status: 400,
    message: 'Referenced record does not exist',
    code: 'FOREIGN_KEY_VIOLATION',
  },
  '22P02': {
    status: 400,
    message: 'Invalid input syntax',
    code: 'INVALID_INPUT_SYNTAX',
  },
};

/**
 * Centralized Express error handler mapping domain and PostgreSQL errors safely.
 */
export function globalErrorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
    return;
  }

  const pgErr = err as PgErrorLike | null;
  if (pgErr && pgErr.type === 'entity.parse.failed') {
    res.status(400).json({
      error: 'Malformed JSON request body',
      code: 'INVALID_JSON',
    });
    return;
  }

  if (pgErr?.code && PG_ERROR_MAP[pgErr.code]) {
    const mapped = PG_ERROR_MAP[pgErr.code];
    res.status(mapped.status).json({
      error: mapped.message,
      code: mapped.code,
    });
    return;
  }

  console.error(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'error',
      message: pgErr?.message ?? 'Unknown error',
      stack: process.env.NODE_ENV === 'production' ? undefined : pgErr?.stack,
    })
  );

  res.status(500).json({
    error: 'Internal server error',
    code: 'INTERNAL_ERROR',
  });
}

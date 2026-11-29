/** Structured application error with an HTTP status and a stable error code. */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details: unknown;

  constructor(code: string, message: string, statusCode = 500, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function toErrorPayload(error: unknown): {
  code: string;
  message: string;
  statusCode: number;
  details?: unknown;
} {
  if (error instanceof AppError) {
    const payload: {
      code: string;
      message: string;
      statusCode: number;
      details?: unknown;
    } = {
      code: error.code,
      message: error.message,
      statusCode: error.statusCode,
    };
    if (error.details !== undefined) {
      payload.details = error.details;
    }
    return payload;
  }

  const message = error instanceof Error ? error.message : String(error);
  return { code: 'INTERNAL_ERROR', message, statusCode: 500 };
}

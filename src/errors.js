export class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Request validation failed', details = []) {
    super(400, 'VALIDATION_ERROR', message, details);
  }
}

export class InvalidJsonError extends AppError {
  constructor(message = 'Malformed JSON request body') {
    super(400, 'INVALID_JSON', message);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'UNAUTHORIZED', message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Insufficient permissions for this action') {
    super(403, 'FORBIDDEN', message);
  }
}

export class TenantMismatchError extends AppError {
  constructor(message = 'Cross-tenant access denied: tenant context mismatch') {
    super(403, 'TENANT_MISMATCH', message);
  }
}

export class NotFoundError extends AppError {
  constructor(resource = 'Resource') {
    super(404, 'NOT_FOUND', `${resource} not found`);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict', code = 'CONFLICT', details = undefined) {
    super(409, code, message, details);
  }
}

export class RateLimitError extends AppError {
  constructor(retryAfterSec = 60) {
    super(429, 'RATE_LIMIT_EXCEEDED', 'Branch rate limit exceeded; retry later', {
      retry_after_seconds: retryAfterSec,
    });
    this.retryAfterSec = retryAfterSec;
  }
}

export function formatErrorResponse(err, requestId) {
  const isAppError = err instanceof AppError;
  const status = isAppError ? err.status : 500;
  const code = isAppError ? err.code : 'INTERNAL_ERROR';
  const message = isAppError ? err.message : 'An unexpected internal error occurred';

  const payload = {
    error: {
      code,
      message,
      status,
      request_id: requestId,
      timestamp: new Date().toISOString(),
    },
  };

  if (isAppError && err.details !== undefined) {
    payload.error.details = err.details;
  }

  return { status, payload };
}

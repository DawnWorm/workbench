/** 类型化错误体系：默认 message 用 `sys:` key，由前端 translateSys 翻译 */

export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 500,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'sys:notFound', details?: unknown) {
    super('NOT_FOUND', message, 404, details);
  }
}

export class ValidationError extends AppError {
  constructor(message = 'sys:validationFailed', details?: unknown) {
    super('VALIDATION_ERROR', message, 400, details);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'sys:conflict', details?: unknown) {
    super('CONFLICT', message, 409, details);
  }
}

export class RuntimeError extends AppError {
  constructor(message = 'sys:runtimeError', details?: unknown) {
    super('RUNTIME_ERROR', message, 500, details);
  }
}

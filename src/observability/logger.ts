import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  transport:
    process.env.NODE_ENV !== 'production'
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
  base: {
    service: 'casecellshop-api',
    version: '1.0.0',
    env: process.env.NODE_ENV || 'development',
  },
  formatters: {
    level(label) {
      return { level: label };
    },
  },
  timestamp: pino.stdTimeFunctions.isoTime,
});

/**
 * Child logger with request context.
 * Fields: correlationId, requestId, orderId (optional)
 */
export function createRequestLogger(correlationId: string, requestId: string, orderId?: string) {
  return logger.child({
    correlationId,
    requestId,
    ...(orderId ? { orderId } : {}),
  });
}

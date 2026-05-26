import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { createRequestLogger } from '../observability/logger';
import { extractTraceContext } from '../observability/tracing';

declare global {
  namespace Express {
    interface Request {
      correlationId: string;
      requestId: string;
      reqLogger: ReturnType<typeof createRequestLogger>;
      traceId?: string;
    }
  }
}

export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const correlationId =
    (req.headers['x-correlation-id'] as string) ||
    (req.headers['x-request-id'] as string) ||
    uuidv4();
  const requestId = uuidv4();

  const { traceId } = extractTraceContext(req.headers as Record<string, string | undefined>);

  req.correlationId = correlationId;
  req.requestId = requestId;
  req.traceId = traceId;
  req.reqLogger = createRequestLogger(correlationId, requestId);

  res.setHeader('x-correlation-id', correlationId);
  res.setHeader('x-request-id', requestId);

  const start = Date.now();
  res.on('finish', () => {
    req.reqLogger.info({
      event: 'http.request',
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs: Date.now() - start,
    });
  });

  next();
}

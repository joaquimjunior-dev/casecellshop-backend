import { logger } from './logger';

/**
 * Distributed tracing stub.
 *
 * In production, this module would be replaced by:
 *   - @opentelemetry/sdk-node with the OTLP exporter pointing to Datadog Agent
 *   - Or dd-trace (Datadog's native Node.js tracer)
 *
 * The interface is intentionally identical to what OpenTelemetry exposes,
 * so swapping to a real tracer is a one-file change.
 */

export interface Span {
  traceId: string;
  spanId: string;
  name: string;
  startTime: number;
  attributes: Record<string, string | number | boolean>;
  setAttributes(attrs: Record<string, string | number | boolean>): void;
  finish(error?: Error): void;
}

function generateId(len: number): string {
  const chars = '0123456789abcdef';
  return Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

export function startSpan(
  name: string,
  parentSpan?: Span,
  attrs: Record<string, string | number | boolean> = {}
): Span {
  const traceId = parentSpan?.traceId ?? generateId(32);
  const spanId = generateId(16);
  const startTime = Date.now();

  const span: Span = {
    traceId,
    spanId,
    name,
    startTime,
    attributes: { ...attrs },
    setAttributes(newAttrs) {
      Object.assign(this.attributes, newAttrs);
    },
    finish(error?: Error) {
      const duration = Date.now() - startTime;
      const logEntry = {
        event: 'span.finished',
        span: name,
        traceId,
        spanId,
        parentSpanId: parentSpan?.spanId,
        durationMs: duration,
        attributes: this.attributes,
        error: error ? { message: error.message, stack: error.stack } : undefined,
        status: error ? 'error' : 'ok',
      };
      if (error) {
        logger.error(logEntry, 'span completed with error');
      } else {
        logger.debug(logEntry, 'span completed');
      }
    },
  };

  return span;
}

/** Propagate trace context via HTTP headers (W3C TraceContext). */
export function injectTraceHeaders(span: Span): Record<string, string> {
  return {
    traceparent: `00-${span.traceId}-${span.spanId}-01`,
  };
}

export function extractTraceContext(headers: Record<string, string | string[] | undefined>): {
  traceId?: string;
  spanId?: string;
} {
  const traceparent = headers['traceparent'];
  if (typeof traceparent !== 'string') return {};
  const parts = traceparent.split('-');
  if (parts.length < 4) return {};
  return { traceId: parts[1], spanId: parts[2] };
}

import { logger } from '../observability/logger';
import { metrics, M } from '../observability/metrics';
import { startSpan, Span } from '../observability/tracing';

/**
 * Fake ERP client — simulates the real ERP REST API behaviour:
 * - Variable latency (50–800ms)
 * - 10% chance of timeout
 * - Returns a fake ERP order ID on success
 *
 * In production: replace with actual HTTP client (axios/fetch) pointing to ERP.
 */

export interface ErpOrderRequest {
  orderId: string;
  customerId: string;
  items: Array<{ sku: string; quantity: number; unitPrice: number }>;
  totalAmount: number;
}

export interface ErpOrderResponse {
  erpOrderId: string;
  status: 'ACCEPTED' | 'REJECTED';
  message?: string;
}

const ERP_TIMEOUT_MS = 5000;
const ERP_FAILURE_RATE = 0.1; // 10% failure for demo purposes

function simulateErpLatency(): number {
  // Bimodal: most requests fast (50–300ms), some slow (500–800ms)
  return Math.random() < 0.8
    ? 50 + Math.random() * 250
    : 500 + Math.random() * 300;
}

export async function submitOrderToErp(
  request: ErpOrderRequest,
  correlationId: string,
  parentSpan?: Span
): Promise<ErpOrderResponse> {
  const span = startSpan('erp.submit_order', parentSpan, {
    'erp.orderId': request.orderId,
    'erp.customerId': request.customerId,
  });

  const latency = simulateErpLatency();
  const start = Date.now();

  logger.info({
    event: 'erp.request',
    endpoint: 'POST /erp/orders',
    orderId: request.orderId,
    correlationId,
    traceId: span.traceId,
  });

  metrics.increment(M.ERP_REQUESTS, { endpoint: 'submit_order', status: 'initiated' });

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('ERP_TIMEOUT'));
      }, ERP_TIMEOUT_MS);

      setTimeout(() => {
        clearTimeout(timer);
        if (Math.random() < ERP_FAILURE_RATE) {
          reject(new Error('ERP_INTERNAL_ERROR'));
        } else {
          resolve();
        }
      }, latency);
    });

    const erpOrderId = `ERP-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const duration = Date.now() - start;

    metrics.increment(M.ERP_REQUESTS, { endpoint: 'submit_order', status: 'success' });
    metrics.histogram(M.ERP_RESPONSE_TIME_MS, duration, { endpoint: 'submit_order' });

    logger.info({
      event: 'erp.response',
      orderId: request.orderId,
      erpOrderId,
      durationMs: duration,
      correlationId,
    });

    span.setAttributes({ 'erp.erpOrderId': erpOrderId, 'erp.durationMs': duration });
    span.finish();

    return { erpOrderId, status: 'ACCEPTED' };
  } catch (err) {
    const error = err as Error;
    const duration = Date.now() - start;
    const errorType = error.message === 'ERP_TIMEOUT' ? 'timeout' : '5xx';

    metrics.increment(M.ERP_REQUESTS, { endpoint: 'submit_order', status: 'error' });
    metrics.increment('erp_errors_total', { error_type: errorType });
    metrics.histogram(M.ERP_RESPONSE_TIME_MS, duration, { endpoint: 'submit_order' });

    logger.error({
      event: 'erp.error',
      orderId: request.orderId,
      errorType,
      durationMs: duration,
      correlationId,
    });

    span.finish(error);
    throw error;
  }
}

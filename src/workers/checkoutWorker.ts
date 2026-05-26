import { checkoutQueue, CheckoutJobPayload } from '../services/queue';
import { ORDERS } from '../services/store';
import { releaseStock } from '../services/stockService';
import { submitOrderToErp } from '../services/erpClient';
import { logger } from '../observability/logger';
import { metrics, M } from '../observability/metrics';
import { startSpan } from '../observability/tracing';

/**
 * Checkout Worker
 *
 * Consumes messages from the checkout queue and:
 * 1. Marks order as PROCESSING
 * 2. Submits to ERP
 * 3. Marks order as COMPLETED (or FAILED after max retries)
 * 4. On permanent failure: releases reserved stock back
 */

export function startCheckoutWorker(): void {
  logger.info({ event: 'worker.started', worker: 'checkout' });

  checkoutQueue.consume(async (message) => {
    const { orderId, correlationId, traceId } = message.payload as CheckoutJobPayload;

    const workerSpan = startSpan('worker.process_checkout', undefined, {
      'worker.orderId': orderId,
      'worker.attempt': message.attempts,
      'trace.id': traceId,
    });

    const order = ORDERS.get(orderId);
    if (!order) {
      logger.error({
        event: 'worker.order_not_found',
        orderId,
        correlationId,
        messageId: message.id,
      });
      workerSpan.finish(new Error('Order not found'));
      throw new Error(`Order ${orderId} not found — possible phantom message`);
    }

    // Mark as processing
    order.status = 'PROCESSING';
    order.updatedAt = new Date().toISOString();
    ORDERS.set(orderId, order);

    logger.info({
      event: 'worker.processing',
      orderId,
      attempt: message.attempts,
      correlationId,
      traceId,
    });

    const start = Date.now();

    try {
      const erpSpan = startSpan('erp.submit_order', workerSpan, { orderId });

      const erpResponse = await submitOrderToErp(
        {
          orderId: order.id,
          customerId: order.customerId,
          items: order.items,
          totalAmount: order.totalAmount,
        },
        correlationId,
        erpSpan
      );

      erpSpan.finish();

      // Update order as completed
      order.status = 'COMPLETED';
      order.erpOrderId = erpResponse.erpOrderId;
      order.completedAt = new Date().toISOString();
      order.updatedAt = new Date().toISOString();
      ORDERS.set(orderId, order);

      const duration = Date.now() - start;
      metrics.histogram(M.WORKER_PROCESSING_TIME_MS, duration, { result: 'success' });
      workerSpan.setAttributes({ 'worker.result': 'success', 'worker.durationMs': duration });
      workerSpan.finish();

      logger.info({
        event: 'worker.completed',
        orderId,
        erpOrderId: erpResponse.erpOrderId,
        durationMs: duration,
        correlationId,
      });
    } catch (err) {
      const error = err as Error;
      const isLastAttempt = message.attempts >= message.maxAttempts;

      if (isLastAttempt) {
        // Permanent failure: cancel order and release stock
        order.status = 'FAILED';
        order.failureReason = error.message;
        order.updatedAt = new Date().toISOString();
        ORDERS.set(orderId, order);

        // Release reserved stock back
        for (const item of order.items) {
          await releaseStock(item.sku, item.quantity, correlationId);
        }

        logger.error({
          event: 'worker.permanent_failure',
          orderId,
          error: error.message,
          totalAttempts: message.attempts,
          correlationId,
        });

        metrics.increment('checkout_permanent_failures_total', { reason: error.message });
        workerSpan.finish(error);
        // Don't re-throw — DLQ handled by queue itself
      } else {
        // Transient failure: will be retried
        order.status = 'QUEUED';
        order.updatedAt = new Date().toISOString();
        ORDERS.set(orderId, order);

        logger.warn({
          event: 'worker.transient_failure',
          orderId,
          attempt: message.attempts,
          maxAttempts: message.maxAttempts,
          error: error.message,
          correlationId,
        });

        workerSpan.finish(error);
        throw error; // Re-throw so queue retries
      }
    }
  });
}

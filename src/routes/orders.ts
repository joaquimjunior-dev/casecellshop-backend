import { Router, Request, Response } from 'express';
import { ORDERS } from '../services/store';

const router = Router();

/**
 * GET /orders/:orderId/status
 *
 * Returns the current processing status of an order.
 * Clients should poll this endpoint after receiving 202 from POST /checkout.
 *
 * Possible statuses:
 *   PENDING     — order created, not yet queued
 *   QUEUED      — message published to processing queue
 *   PROCESSING  — worker is actively submitting to ERP
 *   COMPLETED   — ERP accepted the order; erpOrderId is available
 *   FAILED      — all retries exhausted; stock has been released
 *   CANCELLED   — manually cancelled (not implemented in this demo)
 */
router.get('/:orderId/status', (req: Request, res: Response): void => {
  const { orderId } = req.params;
  const order = ORDERS.get(orderId);

  if (!order) {
    res.status(404).json({ error: `Order ${orderId} not found` });
    return;
  }

  req.reqLogger.info({
    event: 'order.status_checked',
    orderId,
    status: order.status,
    correlationId: req.correlationId,
  });

  res.json({
    orderId: order.id,
    status: order.status,
    customerId: order.customerId,
    totalAmount: order.totalAmount,
    items: order.items,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    ...(order.completedAt ? { completedAt: order.completedAt } : {}),
    ...(order.erpOrderId ? { erpOrderId: order.erpOrderId } : {}),
    ...(order.failureReason ? { failureReason: order.failureReason } : {}),
  });
});

export default router;

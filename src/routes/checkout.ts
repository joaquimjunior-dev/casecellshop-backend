import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { PRODUCTS, ORDERS, IDEMPOTENCY_KEYS, Order } from '../services/store';
import { reserveStock } from '../services/stockService';
import { checkoutQueue } from '../services/queue';
import { metrics, M } from '../observability/metrics';
import { startSpan } from '../observability/tracing';

const router = Router();

interface CheckoutItem {
  productId: string;
  quantity: number;
}

interface CheckoutRequest {
  customerId: string;
  items: CheckoutItem[];
}

/**
 * POST /checkout
 *
 * Initiates an async checkout:
 * 1. Validate idempotency key (prevent double-click / retry duplication)
 * 2. Validate products and stock
 * 3. Reserve stock atomically (prevent overselling)
 * 4. Persist order as PENDING
 * 5. Enqueue for async ERP processing
 * 6. Return 202 Accepted with orderId
 *
 * Headers:
 *   Idempotency-Key: <client-generated UUID> (recommended)
 */
router.post('/', async (req: Request, res: Response): Promise<void> => {
  const { correlationId, reqLogger } = req;
  const idempotencyKey =
    (req.headers['idempotency-key'] as string) ||
    (req.headers['x-idempotency-key'] as string);

  const requestSpan = startSpan('http.POST /checkout', undefined, { correlationId });
  const start = Date.now();

  // --- Idempotency check ---
  if (idempotencyKey) {
    const existingOrderId = IDEMPOTENCY_KEYS.get(idempotencyKey);
    if (existingOrderId) {
      const existingOrder = ORDERS.get(existingOrderId);
      if (existingOrder) {
        reqLogger.info({
          event: 'checkout.idempotent_hit',
          idempotencyKey,
          orderId: existingOrderId,
          correlationId,
        });
        requestSpan.setAttributes({ 'checkout.idempotent': true });
        requestSpan.finish();
        res.status(202).json({
          orderId: existingOrder.id,
          status: existingOrder.status,
          message: 'Order already submitted (idempotent response)',
        });
        return;
      }
    }
  }

  // --- Input validation ---
  const body = req.body as CheckoutRequest;
  if (!body.customerId || !Array.isArray(body.items) || body.items.length === 0) {
    res.status(400).json({ error: 'customerId and at least one item are required' });
    return;
  }

  // Validate products and compute totals
  const resolvedItems: Order['items'] = [];
  for (const item of body.items) {
    if (!item.productId || !item.quantity || item.quantity < 1) {
      res.status(400).json({ error: `Invalid item: ${JSON.stringify(item)}` });
      return;
    }
    const product = PRODUCTS.find((p) => p.id === item.productId);
    if (!product) {
      res.status(422).json({ error: `Product not found: ${item.productId}` });
      return;
    }
    resolvedItems.push({
      productId: product.id,
      sku: product.sku,
      quantity: item.quantity,
      unitPrice: product.price,
    });
  }

  const totalAmount = resolvedItems.reduce(
    (sum, i) => sum + i.unitPrice * i.quantity,
    0
  );

  // --- Stock reservation (atomic, prevents overselling) ---
  const stockSpan = startSpan('stock.reserve', requestSpan);
  const reservedSkus: Array<{ sku: string; quantity: number }> = [];

  for (const item of resolvedItems) {
    const result = await reserveStock(item.sku, item.quantity, correlationId);
    if (!result.success) {
      // Rollback already-reserved SKUs
      for (const reserved of reservedSkus) {
        const { releaseStock } = await import('../services/stockService');
        await releaseStock(reserved.sku, reserved.quantity, correlationId);
      }
      stockSpan.finish(new Error(result.reason));
      requestSpan.finish(new Error('stock_unavailable'));
      res.status(409).json({
        error: 'Insufficient stock',
        detail: result.reason,
        sku: item.sku,
      });
      return;
    }
    reservedSkus.push({ sku: item.sku, quantity: item.quantity });
  }
  stockSpan.finish();

  // --- Persist order (PENDING) — must happen before queue publish ---
  const orderId = `ORD-${uuidv4().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  const order: Order = {
    id: orderId,
    idempotencyKey: idempotencyKey || uuidv4(),
    customerId: body.customerId,
    items: resolvedItems,
    totalAmount,
    status: 'PENDING',
    createdAt: now,
    updatedAt: now,
  };

  const dbSpan = startSpan('db.insert_order', requestSpan, { orderId });
  ORDERS.set(orderId, order);
  if (idempotencyKey) {
    IDEMPOTENCY_KEYS.set(idempotencyKey, orderId);
  }
  dbSpan.finish();

  // --- Publish to queue (after persisting) ---
  const queueSpan = startSpan('queue.publish', requestSpan, { orderId });
  checkoutQueue.publish(orderId, { orderId, correlationId, traceId: requestSpan.traceId });

  // Update status to QUEUED
  order.status = 'QUEUED';
  order.updatedAt = new Date().toISOString();
  ORDERS.set(orderId, order);
  queueSpan.finish();

  const duration = Date.now() - start;
  metrics.increment(M.CHECKOUT_INITIATED, { status: 'queued' });
  metrics.histogram(M.CHECKOUT_DURATION_MS, duration);

  reqLogger.info({
    event: 'checkout.queued',
    orderId,
    customerId: body.customerId,
    totalAmount,
    itemCount: resolvedItems.length,
    durationMs: duration,
    correlationId,
    traceId: requestSpan.traceId,
  });

  requestSpan.setAttributes({ 'checkout.orderId': orderId, 'checkout.durationMs': duration });
  requestSpan.finish();

  res.status(202).json({
    orderId,
    status: 'QUEUED',
    message: 'Your order is being processed. Use the orderId to track status.',
    links: {
      status: `/orders/${orderId}/status`,
    },
  });
});

export default router;

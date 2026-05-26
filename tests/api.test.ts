import request from 'supertest';
import { createApp } from '../src/index';
import { ORDERS, IDEMPOTENCY_KEYS, STOCK } from '../src/services/store';
import { productCache } from '../src/services/cache';
import { checkoutQueue } from '../src/services/queue';
import { metrics } from '../src/observability/metrics';

const app = createApp();

// Reset shared state between tests
beforeEach(() => {
  ORDERS.clear();
  IDEMPOTENCY_KEYS.clear();
  productCache.clear();
  checkoutQueue.clear();
  metrics.reset();
  // Reset stock
  STOCK['CASE-IP15-BLK'] = 100;
  STOCK['CASE-SAM-S24-CLR'] = 50;
  STOCK['CASE-XIA-13-RED'] = 3;
  STOCK['CASE-MOTO-G84-BLU'] = 200;
});

afterAll(() => {
  checkoutQueue.stop();
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /products
// ─────────────────────────────────────────────────────────────────────────────
describe('GET /products', () => {
  it('returns all products', async () => {
    const res = await request(app).get('/products');
    expect(res.status).toBe(200);
    expect(res.body.data).toBeInstanceOf(Array);
    expect(res.body.data.length).toBeGreaterThan(0);
  });

  it('returns products from ERP on first call (cache miss)', async () => {
    const res = await request(app).get('/products');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('erp');
  });

  it('returns products from cache on second call (cache hit)', async () => {
    await request(app).get('/products'); // warm cache
    const res = await request(app).get('/products');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('cache');
  });

  it('includes x-correlation-id in response headers', async () => {
    const res = await request(app).get('/products');
    expect(res.headers['x-correlation-id']).toBeDefined();
  });

  it('propagates provided correlation id', async () => {
    const correlationId = 'test-correlation-123';
    const res = await request(app)
      .get('/products')
      .set('x-correlation-id', correlationId);
    expect(res.headers['x-correlation-id']).toBe(correlationId);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /checkout — happy path
// ─────────────────────────────────────────────────────────────────────────────
describe('POST /checkout', () => {
  it('returns 202 with orderId for a valid request', async () => {
    const res = await request(app)
      .post('/checkout')
      .send({ customerId: 'CUST-001', items: [{ productId: 'prod-001', quantity: 1 }] });

    expect(res.status).toBe(202);
    expect(res.body.orderId).toMatch(/^ORD-/);
    expect(res.body.status).toBe('QUEUED');
    expect(res.body.links.status).toContain(res.body.orderId);
  });

  it('stores the order in the order store', async () => {
    const res = await request(app)
      .post('/checkout')
      .send({ customerId: 'CUST-001', items: [{ productId: 'prod-001', quantity: 2 }] });

    const order = ORDERS.get(res.body.orderId);
    expect(order).toBeDefined();
    expect(order?.customerId).toBe('CUST-001');
    expect(order?.items[0].quantity).toBe(2);
    expect(order?.status).toBe('QUEUED');
  });

  it('deducts stock on successful checkout', async () => {
    const stockBefore = STOCK['CASE-IP15-BLK'];
    await request(app)
      .post('/checkout')
      .send({ customerId: 'CUST-001', items: [{ productId: 'prod-001', quantity: 3 }] });
    expect(STOCK['CASE-IP15-BLK']).toBe(stockBefore - 3);
  });

  it('returns 409 when stock is insufficient', async () => {
    const res = await request(app)
      .post('/checkout')
      .send({ customerId: 'CUST-001', items: [{ productId: 'prod-001', quantity: 9999 }] });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/stock/i);
  });

  it('returns 400 when customerId is missing', async () => {
    const res = await request(app)
      .post('/checkout')
      .send({ items: [{ productId: 'prod-001', quantity: 1 }] });
    expect(res.status).toBe(400);
  });

  it('returns 400 when items array is empty', async () => {
    const res = await request(app)
      .post('/checkout')
      .send({ customerId: 'CUST-001', items: [] });
    expect(res.status).toBe(400);
  });

  it('returns 422 when productId does not exist', async () => {
    const res = await request(app)
      .post('/checkout')
      .send({ customerId: 'CUST-001', items: [{ productId: 'nonexistent', quantity: 1 }] });
    expect(res.status).toBe(422);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Idempotency
// ─────────────────────────────────────────────────────────────────────────────
describe('POST /checkout — idempotency', () => {
  it('returns same orderId for duplicate requests with same Idempotency-Key', async () => {
    const idempotencyKey = 'idem-test-' + Date.now();
    const payload = { customerId: 'CUST-001', items: [{ productId: 'prod-001', quantity: 1 }] };

    const res1 = await request(app)
      .post('/checkout')
      .set('Idempotency-Key', idempotencyKey)
      .send(payload);

    const res2 = await request(app)
      .post('/checkout')
      .set('Idempotency-Key', idempotencyKey)
      .send(payload);

    expect(res1.status).toBe(202);
    expect(res2.status).toBe(202);
    expect(res1.body.orderId).toBe(res2.body.orderId);
  });

  it('only deducts stock once for duplicate requests with same Idempotency-Key', async () => {
    const idempotencyKey = 'idem-stock-test-' + Date.now();
    const stockBefore = STOCK['CASE-IP15-BLK'];
    const payload = { customerId: 'CUST-001', items: [{ productId: 'prod-001', quantity: 5 }] };

    await request(app).post('/checkout').set('Idempotency-Key', idempotencyKey).send(payload);
    await request(app).post('/checkout').set('Idempotency-Key', idempotencyKey).send(payload);
    await request(app).post('/checkout').set('Idempotency-Key', idempotencyKey).send(payload);

    expect(STOCK['CASE-IP15-BLK']).toBe(stockBefore - 5); // Only deducted once
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Concurrency — overselling prevention
// ─────────────────────────────────────────────────────────────────────────────
describe('POST /checkout — concurrency / overselling prevention', () => {
  it('prevents overselling when N concurrent requests exceed stock', async () => {
    // prod-003 (CASE-XIA-13-RED) has stock = 3
    const payload = { customerId: 'CUST-X', items: [{ productId: 'prod-003', quantity: 1 }] };

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app).post('/checkout').send(payload)
      )
    );

    const successes = results.filter((r) => r.status === 202);
    const failures = results.filter((r) => r.status === 409);

    expect(successes.length).toBe(3); // Only 3 units in stock
    expect(failures.length).toBe(7); // Rest should fail
    expect(STOCK['CASE-XIA-13-RED']).toBe(0);
  });

  it('does not go negative on concurrent requests for last unit', async () => {
    STOCK['CASE-XIA-13-RED'] = 1; // Only 1 left
    const payload = { customerId: 'CUST-X', items: [{ productId: 'prod-003', quantity: 1 }] };

    await Promise.all(
      Array.from({ length: 20 }, () =>
        request(app).post('/checkout').send(payload)
      )
    );

    expect(STOCK['CASE-XIA-13-RED']).toBeGreaterThanOrEqual(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /orders/:orderId/status
// ─────────────────────────────────────────────────────────────────────────────
describe('GET /orders/:orderId/status', () => {
  it('returns order status after checkout', async () => {
    const checkoutRes = await request(app)
      .post('/checkout')
      .send({ customerId: 'CUST-001', items: [{ productId: 'prod-001', quantity: 1 }] });

    const { orderId } = checkoutRes.body;
    const statusRes = await request(app).get(`/orders/${orderId}/status`);

    expect(statusRes.status).toBe(200);
    expect(statusRes.body.orderId).toBe(orderId);
    expect(['PENDING', 'QUEUED', 'PROCESSING', 'COMPLETED']).toContain(statusRes.body.status);
  });

  it('returns 404 for unknown orderId', async () => {
    const res = await request(app).get('/orders/ORD-NONEXISTENT/status');
    expect(res.status).toBe(404);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Health
// ─────────────────────────────────────────────────────────────────────────────
describe('GET /health', () => {
  it('returns 200 ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});

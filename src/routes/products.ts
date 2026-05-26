import { Router, Request, Response } from 'express';
import { PRODUCTS } from '../services/store';
import { productCache } from '../services/cache';
import { startSpan } from '../observability/tracing';

const router = Router();

const CACHE_KEY = 'products:all';
const CACHE_TTL_SECONDS = 120; // 2 minutes

/**
 * GET /products
 *
 * Returns all products with availability info.
 * Uses cache-aside strategy with stampede prevention via mutex lock.
 *
 * Cache flow:
 *   1. Check cache → HIT: return cached data
 *   2. MISS + no lock: acquire lock, fetch, populate cache, release lock
 *   3. MISS + locked: wait briefly and return stale or empty (simplified here)
 */
router.get('/', async (req: Request, res: Response): Promise<void> => {
  const { correlationId, reqLogger } = req;
  const requestSpan = startSpan('http.GET /products', undefined, { correlationId });

  const cacheSpan = startSpan('cache.get', requestSpan, { key: CACHE_KEY });
  const cached = productCache.get<typeof PRODUCTS>(CACHE_KEY);
  cacheSpan.finish();

  if (cached) {
    reqLogger.info({ event: 'cache.hit', key: CACHE_KEY });
    requestSpan.setAttributes({ 'cache.hit': true });
    requestSpan.finish();
    res.json({ data: cached, source: 'cache' });
    return;
  }

  reqLogger.info({ event: 'cache.miss', key: CACHE_KEY });

  // Stampede prevention: only one request fetches from "ERP" at a time
  const lockAcquired = productCache.acquireLock(CACHE_KEY);

  if (!lockAcquired) {
    // Another request is already fetching — return empty rather than queuing
    reqLogger.warn({ event: 'cache.stampede_prevented', key: CACHE_KEY });
    requestSpan.setAttributes({ 'cache.stampede': true });
    requestSpan.finish();
    res.status(503).json({
      error: 'Service temporarily busy. Please retry.',
      retryAfterMs: 500,
    });
    return;
  }

  try {
    // Simulate ERP fetch latency
    const erpSpan = startSpan('erp.get_products', requestSpan);
    await new Promise((r) => setTimeout(r, 80 + Math.random() * 120));
    erpSpan.finish();

    const products = PRODUCTS; // In production: await erpClient.getProducts()

    const setSpan = startSpan('cache.set', requestSpan, { key: CACHE_KEY, ttl: CACHE_TTL_SECONDS });
    productCache.set(CACHE_KEY, products, CACHE_TTL_SECONDS);
    setSpan.finish();

    reqLogger.info({ event: 'cache.populated', key: CACHE_KEY, ttl: CACHE_TTL_SECONDS, count: products.length });

    requestSpan.setAttributes({ 'cache.hit': false, 'products.count': products.length });
    requestSpan.finish();

    res.json({ data: products, source: 'erp' });
  } finally {
    productCache.releaseLock(CACHE_KEY);
  }
});

/**
 * GET /products/:id
 * Returns a single product by ID.
 */
router.get('/:id', (req: Request, res: Response): void => {
  const product = PRODUCTS.find((p) => p.id === req.params.id);
  if (!product) {
    res.status(404).json({ error: 'Product not found' });
    return;
  }
  res.json({ data: product });
});

export default router;

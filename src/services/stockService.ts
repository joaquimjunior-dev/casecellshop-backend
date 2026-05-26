import { STOCK } from './store';
import { metrics, M } from '../observability/metrics';
import { logger } from '../observability/logger';

/**
 * Stock service — handles atomic reservation to prevent overselling.
 *
 * Strategy: atomic in-memory decrement (simulates Redis DECRBY or
 * SQL: UPDATE stock SET qty = qty - N WHERE sku = ? AND qty >= N).
 *
 * In production: this would use Redis DECRBY + Lua script for atomicity,
 * or a DB atomic conditional update with optimistic concurrency.
 */

// Mutex map per SKU — ensures only one reservation runs at a time per SKU
const locks = new Map<string, Promise<void>>();

async function withLock<T>(sku: string, fn: () => Promise<T>): Promise<T> {
  // Wait for any existing lock on this SKU
  while (locks.has(sku)) {
    await locks.get(sku);
  }
  let resolveLock!: () => void;
  const lock = new Promise<void>((r) => { resolveLock = r; });
  locks.set(sku, lock);
  try {
    return await fn();
  } finally {
    locks.delete(sku);
    resolveLock();
  }
}

export interface ReservationResult {
  success: boolean;
  remaining?: number;
  reason?: string;
}

export async function reserveStock(
  sku: string,
  quantity: number,
  correlationId: string
): Promise<ReservationResult> {
  return withLock(sku, async () => {
    const current = STOCK[sku];

    if (current === undefined) {
      logger.warn({ event: 'stock.sku_not_found', sku, correlationId });
      metrics.increment(M.STOCK_RESERVATIONS, { result: 'failed', reason: 'sku_not_found' });
      return { success: false, reason: 'SKU not found' };
    }

    if (current < quantity) {
      logger.warn({
        event: 'stock.reservation_failed',
        sku,
        requested: quantity,
        available: current,
        correlationId,
      });
      metrics.increment(M.STOCK_RESERVATIONS, { result: 'failed', reason: 'insufficient' });
      metrics.increment(M.STOCK_OVERSELL_ATTEMPTS, { sku });
      return { success: false, reason: `Insufficient stock. Available: ${current}` };
    }

    // Atomic decrement
    STOCK[sku] = current - quantity;
    const remaining = STOCK[sku];

    logger.info({
      event: 'stock.reserved',
      sku,
      quantity,
      remaining,
      correlationId,
    });
    metrics.increment(M.STOCK_RESERVATIONS, { result: 'success' });
    metrics.gauge('stock_level', remaining, { sku });

    return { success: true, remaining };
  });
}

export async function releaseStock(sku: string, quantity: number, correlationId: string): Promise<void> {
  return withLock(sku, async () => {
    STOCK[sku] = (STOCK[sku] ?? 0) + quantity;
    logger.info({ event: 'stock.released', sku, quantity, remaining: STOCK[sku], correlationId });
  });
}

export function getStockLevel(sku: string): number | undefined {
  return STOCK[sku];
}

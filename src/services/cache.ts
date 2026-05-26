import { logger } from '../observability/logger';
import { metrics, M } from '../observability/metrics';

/**
 * In-memory cache with TTL — simulates Redis behaviour.
 *
 * In production:
 *   - Replace with ioredis client
 *   - Use SETEX for TTL
 *   - Use SET NX for atomic operations (stock soft-lock)
 */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  staleAt?: number; // for stale-while-revalidate
}

export class InMemoryCache {
  private store = new Map<string, CacheEntry<unknown>>();
  private locks = new Set<string>(); // mutex for stampede prevention
  private readonly name: string;

  constructor(name = 'default') {
    this.name = name;
  }

  get<T>(key: string): T | null {
    const entry = this.store.get(key) as CacheEntry<T> | undefined;
    if (!entry) {
      metrics.increment(M.CACHE_MISSES, { cache: this.name, reason: 'not_found' });
      return null;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      metrics.increment(M.CACHE_MISSES, { cache: this.name, reason: 'expired' });
      return null;
    }
    metrics.increment(M.CACHE_HITS, { cache: this.name });
    return entry.value;
  }

  /**
   * Get stale value even if TTL expired (stale-while-revalidate pattern).
   * Returns { value, isStale }.
   */
  getWithStale<T>(key: string): { value: T; isStale: boolean } | null {
    const entry = this.store.get(key) as CacheEntry<T> | undefined;
    if (!entry) {
      metrics.increment(M.CACHE_MISSES, { cache: this.name, reason: 'not_found' });
      return null;
    }
    const now = Date.now();
    const isStale = now > entry.expiresAt;
    metrics.increment(isStale ? M.CACHE_MISSES : M.CACHE_HITS, { cache: this.name });
    return { value: entry.value, isStale };
  }

  set<T>(key: string, value: T, ttlSeconds: number): void {
    const now = Date.now();
    this.store.set(key, {
      value,
      expiresAt: now + ttlSeconds * 1000,
    });
    logger.debug({ event: 'cache.set', key, ttlSeconds, cache: this.name });
  }

  delete(key: string): void {
    this.store.delete(key);
    logger.debug({ event: 'cache.invalidated', key, cache: this.name });
  }

  /**
   * Atomic decrement — simulates Redis DECRBY for stock reservation.
   * Returns new value. If < 0, rolls back and returns false.
   */
  atomicDecrement(key: string, by = 1): number | false {
    const entry = this.store.get(key) as CacheEntry<number> | undefined;
    if (!entry || Date.now() > entry.expiresAt) return false;
    const newValue = (entry.value as number) - by;
    if (newValue < 0) return false;
    entry.value = newValue;
    return newValue;
  }

  /**
   * Acquire a short-lived mutex lock (stampede prevention).
   * Returns true if lock acquired, false if already locked.
   */
  acquireLock(key: string, ttlMs = 5000): boolean {
    const lockKey = `__lock__:${key}`;
    if (this.locks.has(lockKey)) return false;
    this.locks.add(lockKey);
    setTimeout(() => this.locks.delete(lockKey), ttlMs);
    return true;
  }

  releaseLock(key: string): void {
    this.locks.delete(`__lock__:${key}`);
  }

  size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
    this.locks.clear();
  }
}

// Singletons
export const productCache = new InMemoryCache('products');
export const stockCache = new InMemoryCache('stock');

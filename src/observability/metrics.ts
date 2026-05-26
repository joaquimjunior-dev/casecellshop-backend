/**
 * Lightweight in-memory metrics store.
 * In production, these would be exported to Datadog/Prometheus via StatsD or OTLP.
 */

interface MetricEntry {
  type: 'counter' | 'gauge' | 'histogram';
  value: number;
  labels: Record<string, string>;
  samples?: number[]; // for histograms
}

const store = new Map<string, MetricEntry>();

function key(name: string, labels: Record<string, string>): string {
  const labelStr = Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}="${v}"`)
    .join(',');
  return `${name}{${labelStr}}`;
}

export const metrics = {
  increment(name: string, labels: Record<string, string> = {}, by = 1): void {
    const k = key(name, labels);
    const entry = store.get(k);
    if (entry) {
      entry.value += by;
    } else {
      store.set(k, { type: 'counter', value: by, labels });
    }
  },

  gauge(name: string, value: number, labels: Record<string, string> = {}): void {
    const k = key(name, labels);
    store.set(k, { type: 'gauge', value, labels });
  },

  histogram(name: string, value: number, labels: Record<string, string> = {}): void {
    const k = key(name, labels);
    const entry = store.get(k);
    if (entry && entry.type === 'histogram') {
      entry.samples!.push(value);
      entry.value = (entry.value * (entry.samples!.length - 1) + value) / entry.samples!.length;
    } else {
      store.set(k, { type: 'histogram', value, labels, samples: [value] });
    }
  },

  /** Returns all metrics (for /metrics endpoint or export). */
  dump(): Record<string, MetricEntry> {
    return Object.fromEntries(store.entries());
  },

  /** For testing: reset all metrics. */
  reset(): void {
    store.clear();
  },
};

// Named metric constants (avoid typos in consumers)
export const M = {
  CACHE_HITS: 'cache_hits_total',
  CACHE_MISSES: 'cache_misses_total',
  CHECKOUT_INITIATED: 'checkout_initiated_total',
  CHECKOUT_DURATION_MS: 'checkout_duration_ms',
  CHECKOUT_QUEUE_DEPTH: 'checkout_queue_depth',
  STOCK_RESERVATIONS: 'stock_reservations_total',
  STOCK_OVERSELL_ATTEMPTS: 'stock_oversell_attempts_total',
  ERP_REQUESTS: 'erp_requests_total',
  ERP_RESPONSE_TIME_MS: 'erp_response_time_ms',
  ORDERS_PROCESSED: 'orders_processed_total',
  DLQ_DEPTH: 'dlq_depth',
  WORKER_PROCESSING_TIME_MS: 'worker_processing_time_ms',
} as const;

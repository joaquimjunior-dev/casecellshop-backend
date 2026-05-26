import { Router, Request, Response } from 'express';
import { metrics } from '../observability/metrics';
import { checkoutQueue } from '../services/queue';
import { STOCK } from '../services/store';

const router = Router();

/** GET /health — liveness probe */
router.get('/health', (_req: Request, res: Response): void => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

/**
 * GET /metrics — exposes collected metrics (Prometheus text format stub).
 * In production: use prom-client or Datadog StatsD exporter.
 *
 * This endpoint would be scraped by Prometheus/Datadog agent.
 */
router.get('/metrics', (_req: Request, res: Response): void => {
  const dump = metrics.dump();
  const lines: string[] = [
    '# CaseCellShop API Metrics',
    `# Generated at ${new Date().toISOString()}`,
    '',
  ];

  for (const [key, entry] of Object.entries(dump)) {
    lines.push(`# TYPE ${entry.type}`);
    lines.push(`${key} ${entry.value}`);
    if (entry.type === 'histogram' && entry.samples) {
      lines.push(`# samples: ${entry.samples.length}, avg: ${entry.value.toFixed(2)}ms`);
    }
  }

  // Append live gauges
  lines.push('');
  lines.push('# LIVE');
  lines.push(`checkout_queue_depth ${checkoutQueue.getQueueDepth()}`);
  lines.push(`dlq_depth ${checkoutQueue.getDLQ().length}`);

  for (const [sku, qty] of Object.entries(STOCK)) {
    lines.push(`stock_level{sku="${sku}"} ${qty}`);
  }

  res.type('text/plain').send(lines.join('\n'));
});

export default router;

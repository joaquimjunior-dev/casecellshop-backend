import { logger } from '../observability/logger';
import { metrics, M } from '../observability/metrics';

export interface QueueMessage<T = unknown> {
  id: string;
  payload: T;
  attempts: number;
  maxAttempts: number;
  enqueuedAt: string;
  lastAttemptAt?: string;
  lastError?: string;
}

type Handler<T> = (message: QueueMessage<T>) => Promise<void>;

export interface CheckoutJobPayload {
  orderId: string;
  correlationId: string;
  traceId: string;
}

class InMemoryQueue<T = unknown> {
  private queue: QueueMessage<T>[] = [];
  private dlq: QueueMessage<T>[] = [];
  private handler: Handler<T> | null = null;
  private processing = false;
  private interval: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly name: string,
    private readonly maxAttempts = 4,
    private readonly retryDelaysMs = [0, 5000, 15000, 30000]
  ) {}

  publish(id: string, payload: T): void {
    const message: QueueMessage<T> = {
      id,
      payload,
      attempts: 0,
      maxAttempts: this.maxAttempts,
      enqueuedAt: new Date().toISOString(),
    };
    this.queue.push(message);
    metrics.gauge(M.CHECKOUT_QUEUE_DEPTH, this.queue.length, { queue: this.name });
    logger.info({ event: 'queue.published', queue: this.name, messageId: id });
  }

  consume(handler: Handler<T>): void {
    this.handler = handler;
    // Poll every 500ms (simulates queue worker)
    this.interval = setInterval(() => this.tick(), 500);
  }

  private async tick(): Promise<void> {
    if (this.processing || this.queue.length === 0 || !this.handler) return;
    this.processing = true;
    const message = this.queue.shift()!;
    metrics.gauge(M.CHECKOUT_QUEUE_DEPTH, this.queue.length, { queue: this.name });

    const delay = this.retryDelaysMs[message.attempts] ?? 30000;
    if (message.lastAttemptAt) {
      const elapsed = Date.now() - new Date(message.lastAttemptAt).getTime();
      if (elapsed < delay) {
        // Not ready yet — put back at end of queue
        this.queue.push(message);
        this.processing = false;
        return;
      }
    }

    message.attempts++;
    message.lastAttemptAt = new Date().toISOString();
    const start = Date.now();

    try {
      await this.handler(message);
      const duration = Date.now() - start;
      metrics.increment(M.ORDERS_PROCESSED, { result: 'success', queue: this.name });
      metrics.histogram(M.WORKER_PROCESSING_TIME_MS, duration, { queue: this.name });
      logger.info({
        event: 'queue.processed',
        queue: this.name,
        messageId: message.id,
        attempts: message.attempts,
        durationMs: duration,
      });
    } catch (err) {
      const error = err as Error;
      message.lastError = error.message;
      logger.warn({
        event: 'queue.processing_failed',
        queue: this.name,
        messageId: message.id,
        attempts: message.attempts,
        maxAttempts: this.maxAttempts,
        error: error.message,
      });

      if (message.attempts >= this.maxAttempts) {
        this.dlq.push(message);
        metrics.increment(M.DLQ_DEPTH, { queue: this.name });
        metrics.gauge(M.DLQ_DEPTH, this.dlq.length, { queue: this.name });
        metrics.increment(M.ORDERS_PROCESSED, { result: 'dlq', queue: this.name });
        logger.error({
          event: 'dlq.message_moved',
          queue: this.name,
          messageId: message.id,
          lastError: message.lastError,
        });
      } else {
        // Re-enqueue for retry
        this.queue.push(message);
      }
    } finally {
      this.processing = false;
    }
  }

  getDLQ(): QueueMessage<T>[] {
    return [...this.dlq];
  }

  getQueueDepth(): number {
    return this.queue.length;
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  clear(): void {
    this.queue = [];
    this.dlq = [];
    this.processing = false;
  }
}

export const checkoutQueue = new InMemoryQueue<CheckoutJobPayload>('checkout', 4, [
  0,      // immediate
  2000,   // 2s (shortened for demo; production: 30s)
  5000,   // 5s (production: 2min)
  10000,  // 10s (production: 10min)
]);

import express from 'express';
import { correlationMiddleware } from './middleware/correlation';
import productsRouter from './routes/products';
import checkoutRouter from './routes/checkout';
import ordersRouter from './routes/orders';
import internalRouter from './routes/internal';
import { startCheckoutWorker } from './workers/checkoutWorker';
import { logger } from './observability/logger';

export function createApp(): express.Application {
  const app = express();

  app.use(express.json());
  app.use(correlationMiddleware);

  // Routes
  app.use('/products', productsRouter);
  app.use('/checkout', checkoutRouter);
  app.use('/orders', ordersRouter);
  app.use('/', internalRouter);

  // 404 handler
  app.use((_req, res) => {
    res.status(404).json({ error: 'Route not found' });
  });

  // Global error handler
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logger.error({ event: 'unhandled_error', error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

// Start only when not in test mode
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  const app = createApp();
  startCheckoutWorker();

  app.listen(PORT, () => {
    logger.info({ event: 'server.started', port: PORT });
    console.log(`\n🚀 CaseCellShop API running on http://localhost:${PORT}`);
    console.log(`📦 GET  /products`);
    console.log(`🛒 POST /checkout`);
    console.log(`📋 GET  /orders/:orderId/status`);
    console.log(`❤️  GET  /health`);
    console.log(`📊 GET  /metrics\n`);
  });
}

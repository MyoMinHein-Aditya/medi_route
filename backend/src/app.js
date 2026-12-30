import express from 'express';
import { env } from './config/env.js';
import { RATE_LIMITS } from './constants/index.js';
import { errorHandler } from './middlewares/errorHandler.js';
import { notFoundHandler } from './middlewares/notFoundHandler.js';
import { requestId } from './middlewares/requestId.js';
import { requestLogger } from './middlewares/requestLogger.js';
import { securityHeaders } from './middlewares/securityHeaders.js';
import { healthRoutes } from './routes/health.js';
import { navigationRoutes } from './routes/navigation.js';

export function createApp({
  rateLimits,
  trustProxy = env.TRUST_PROXY ?? false,
  openDriverApp = env.DRIVER_APP_OPEN === 'true',
} = {}) {
  const limits = { ...RATE_LIMITS, ...rateLimits };
  const app = express();
  app.disable('x-powered-by');
  // X-Forwarded-For is believed only from the configured reverse proxy; otherwise it could be spoofed
  // to dodge the per-address rate limits.
  app.set('trust proxy', trustProxy);

  app.use(requestId, requestLogger, securityHeaders);
  app.use('/health', healthRoutes());
  app.use('/v1/nav', navigationRoutes(limits, { openDriverApp }));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

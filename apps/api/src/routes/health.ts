import { Hono } from 'hono';

const health = new Hono();

/**
 * GET /health
 *
 * Returns server health status. Used by load balancers,
 * uptime monitors, and development verification.
 */
health.get('/', (c) => {
  return c.json({
    status: 'ok' as const,
    timestamp: new Date().toISOString(),
    version: '0.1.0',
  });
});

export default health;

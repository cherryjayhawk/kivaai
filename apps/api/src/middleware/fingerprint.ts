import { createMiddleware } from 'hono/factory';

export const fingerprint = createMiddleware(async (c, next) => {
  const fp = c.req.header('X-Fingerprint');
  
  if (!fp) {
    console.warn('[Fingerprint] Missing X-Fingerprint header in request');
  }

  c.set('fingerprint', fp || 'unknown');
  
  await next();
});

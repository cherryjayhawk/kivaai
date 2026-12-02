import { createMiddleware } from 'hono/factory';

export const audit = createMiddleware(async (c, next) => {
  await next();

  // Fire-and-forget audit log after request is handled
  const tenantId = c.get('tenantId') || 'unknown';
  const userId = c.get('userId') || 'unknown'; // if available

  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      method: c.req.method,
      path: c.req.path,
      tenantId,
      userId,
      status: c.res.status,
    })
  );
});

import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';

function stripPrototypeKeys(obj: any): void {
  if (obj === null || typeof obj !== 'object') return;

  if (Array.isArray(obj)) {
    for (const item of obj) {
      stripPrototypeKeys(item);
    }
  } else {
    for (const key of Object.keys(obj)) {
      if (key === '__proto__' || key === 'constructor') {
        delete obj[key];
      } else {
        stripPrototypeKeys(obj[key]);
      }
    }
  }
}

export const security = createMiddleware(async (c, next) => {
  // 1. Set Security Headers
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  c.header('X-XSS-Protection', '1; mode=block');

  // 2. Validate Content-Type for POST/PATCH with body
  const method = c.req.method;
  if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
    const contentType = c.req.header('Content-Type') || '';
    const contentLength = c.req.header('Content-Length');
    const hasBody = contentLength && contentLength !== '0';

    // Only enforce Content-Type when there's actually a body.
    // Requests with no body (e.g. key rotation POST with empty body) are fine.
    if (hasBody && contentType) {
      if (
        !contentType.includes('application/json') &&
        !contentType.includes('multipart/form-data') &&
        !contentType.includes('application/x-www-form-urlencoded')
      ) {
        throw new HTTPException(415, {
          message: 'Unsupported Media Type',
        });
      }
    }

    // 3. Strip __proto__ or constructor from JSON body
    if (contentType.includes('application/json')) {
      try {
        const body = await c.req.raw.clone().json();
        stripPrototypeKeys(body);
        c.set('sanitizedBody', body);
      } catch {
        // Ignore invalid JSON here, let the handler fail
      }
    }
  }

  await next();
});

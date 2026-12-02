import { HTTPException } from 'hono/http-exception';
import type { ErrorHandler, NotFoundHandler } from 'hono';

/**
 * Global error handler.
 *
 * - HTTPException → structured JSON with the exception's status code
 * - ZodError → 400 with validation details
 * - Everything else → 500 Internal Server Error (details hidden in production)
 */
export const errorHandler: ErrorHandler = (err, c) => {
  // Hono HTTPException (thrown by middleware, auth, etc.)
  if (err instanceof HTTPException) {
    return c.json(
      {
        error: err.message || 'Request failed',
        ...(err.cause ? { details: String(err.cause) } : {}),
      },
      err.status
    );
  }

  // Zod validation errors
  if (err.name === 'ZodError') {
    return c.json(
      {
        error: 'Validation failed',
        details: (err as any).issues,
      },
      400
    );
  }

  // Unexpected errors
  console.error('[API Error]', err);

  const isDev = process.env.NODE_ENV !== 'production';

  return c.json(
    {
      error: 'Internal Server Error',
      ...(isDev ? { details: err.message, stack: err.stack } : {}),
    },
    500
  );
};

/**
 * 404 Not Found handler for unmatched routes.
 */
export const notFoundHandler: NotFoundHandler = (c) => {
  return c.json(
    {
      error: 'Not Found',
      message: `Route ${c.req.method} ${c.req.path} not found`,
    },
    404
  );
};

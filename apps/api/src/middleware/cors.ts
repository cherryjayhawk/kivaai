import { cors } from 'hono/cors';
import type { MiddlewareHandler } from 'hono';

/**
 * CORS middleware factory.
 *
 * In development, allows localhost origins.
 * In production, reads from ALLOWED_ORIGINS environment variable
 * (comma-separated list of allowed origins).
 */
export function corsMiddleware(): MiddlewareHandler {
  const allowedOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',')
    : [
        'http://localhost:3000',
        'http://localhost:3001',
        'http://localhost:3002',
        'http://localhost:3003',
        'http://127.0.0.1:3000',
        'http://127.0.0.1:3002',
        'http://127.0.0.1:3003',
        'http://localhost:5173',
        'http://127.0.0.1:5500',
        'null', // iframe with sandbox may send Origin: null
      ];

  return cors({
    origin: allowedOrigins,
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'X-Fingerprint', 'X-Organization-ID'],
    credentials: true,
    maxAge: 600,
  });
}

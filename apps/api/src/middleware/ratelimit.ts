import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { Ratelimit } from '@upstash/ratelimit';
import { getRedis } from '../lib/redis';

/**
 * Rate limiter factory for session creation.
 * 5 requests per minute per IP address.
 */
export function sessionRateLimiter() {
  return createMiddleware(async (c, next) => {
    try {
      const redis = getRedis();
      const limiter = new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(5, '1 m'),
        prefix: 'ratelimit:session',
      });

      const ip =
        c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ||
        c.req.header('X-Real-IP') ||
        'unknown';

      const { success, remaining, reset } = await limiter.limit(ip);

      c.header('X-RateLimit-Remaining', String(remaining));
      c.header('X-RateLimit-Reset', String(reset));

      if (!success) {
        throw new HTTPException(429, {
          message: 'Terlalu banyak permintaan. Tunggu sebentar.',
        });
      }
    } catch (e) {
      if (e instanceof HTTPException) throw e;
      // If Redis is unavailable, allow the request (graceful degradation)
      console.warn('[RateLimit] Redis unavailable:', e);
    }

    await next();
  });
}

/**
 * Rate limiter factory for chat messages.
 * 20 messages per minute per session.
 */
export function chatRateLimiter() {
  return createMiddleware(async (c, next) => {
    try {
      const redis = getRedis();
      const limiter = new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(20, '1 m'),
        prefix: 'ratelimit:chat',
      });

      const sessionId = c.get('sessionId') || 'unknown';
      const { success, remaining, reset } = await limiter.limit(sessionId);

      c.header('X-RateLimit-Remaining', String(remaining));
      c.header('X-RateLimit-Reset', String(reset));

      if (!success) {
        throw new HTTPException(429, {
          message: 'Terlalu banyak pesan. Tunggu sebentar.',
        });
      }
    } catch (e) {
      if (e instanceof HTTPException) throw e;
      console.warn('[RateLimit] Redis unavailable:', e);
    }

    await next();
  });
}

import { createMiddleware } from 'hono/factory';
import { verify } from 'hono/jwt';
import { HTTPException } from 'hono/http-exception';
import { isSessionBlocked } from '../lib/redis';

/**
 * Widget JWT authentication middleware.
 *
 * Validates:
 * - JWT signature and expiry
 * - Fingerprint matches X-Fingerprint header
 * - Session (jti) not in Redis blocklist
 *
 * Sets on context: tenantId, sessionId, fingerprint, jti
 */
export const widgetAuth = createMiddleware(async (c, next) => {
  const authHeader = c.req.header('Authorization');

  if (!authHeader?.startsWith('Bearer ')) {
    throw new HTTPException(401, {
      message: 'Missing or invalid Authorization header',
    });
  }

  const token = authHeader.slice(7);
  const jwtSecret = process.env.JWT_SECRET;

  if (!jwtSecret) {
    throw new Error('JWT_SECRET environment variable is required');
  }

  let payload: any;
  try {
    payload = await verify(token, jwtSecret, 'HS256');
  } catch {
    throw new HTTPException(401, { message: 'Invalid or expired token' });
  }

  // Validate required claims
  if (!payload.tenant_id || !payload.session_id || !payload.fingerprint) {
    throw new HTTPException(401, { message: 'Invalid token claims' });
  }

  // Validate fingerprint matches header
  const requestFingerprint = c.req.header('X-Fingerprint');
  if (requestFingerprint && requestFingerprint !== payload.fingerprint) {
    throw new HTTPException(401, { message: 'Fingerprint mismatch' });
  }

  // Check session revocation in Redis
  if (payload.jti) {
    try {
      const blocked = await isSessionBlocked(payload.jti);
      if (blocked) {
        throw new HTTPException(401, { message: 'Session has been revoked' });
      }
    } catch (e) {
      if (e instanceof HTTPException) throw e;
      console.warn('[Auth] Redis unavailable for session check:', e);
    }
  }

  // Set context values for downstream handlers
  c.set('tenantId', payload.tenant_id);
  c.set('sessionId', payload.session_id);
  c.set('fingerprint', payload.fingerprint);
  c.set('jti', payload.jti);

  await next();
});

import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { sign } from 'hono/jwt';
import { HTTPException } from 'hono/http-exception';
import { getAdminClient } from '../../lib/supabase';
import { isFingerprintBlocked } from '../../lib/redis';
import { hashSessionToken, generateSessionId, generateJti } from '../../lib/crypto';
import { sessionRateLimiter } from '../../middleware/ratelimit';

const session = new Hono();

const CreateSessionSchema = z.object({
  apiKey: z.string().min(1, 'API key is required'),
  fingerprint: z.string().min(1, 'Fingerprint is required'),
});

/**
 * POST /v1/session
 *
 * Widget session issuance endpoint.
 * Validates API key, origin, fingerprint, and rate limits.
 * Issues a short-lived JWT with tenant and session claims.
 */
session.post(
  '/',
  sessionRateLimiter(),
  zValidator('json', CreateSessionSchema, (result, c) => {
    if (!result.success) {
      return c.json(
        { error: 'Validation failed', details: result.error.issues },
        400
      );
    }
  }),
  async (c) => {
    const { apiKey, fingerprint } = c.req.valid('json');
    const origin = c.req.header('Origin') || c.req.header('Referer') || '';

    const supabase = getAdminClient();

    // 1. Look up tenant by public API key
    const { data: tenant, error: tenantError } = await supabase
      .from('tenants')
      .select('*')
      .eq('api_key_public', apiKey)
      .single();

    if (tenantError || !tenant) {
      throw new HTTPException(401, { message: 'Invalid API key' });
    }

    // 2. Check tenant is active
    if (!tenant.is_active) {
      throw new HTTPException(403, { message: 'Tenant is deactivated' });
    }

    // 3. Validate origin against allowed_origins
    if (tenant.allowed_origins.length > 0) {
      const originHost = origin.replace(/\/$/, '');
      const isAllowed = tenant.allowed_origins.some(
        (allowed: string) => originHost === allowed.replace(/\/$/, '')
      );
      if (!isAllowed && origin !== '') {
        throw new HTTPException(403, {
          message: 'Origin not allowed for this API key',
        });
      }
    }

    // 4. Check fingerprint blocklist
    try {
      const blocked = await isFingerprintBlocked(fingerprint);
      if (blocked) {
        throw new HTTPException(403, { message: 'Access denied' });
      }
    } catch (e) {
      // If Redis is unavailable, log and continue (graceful degradation)
      if (!(e instanceof HTTPException)) {
        console.warn('[Session] Redis unavailable for blocklist check:', e);
      } else {
        throw e;
      }
    }

    // 5. Create session record
    const sessionId = generateSessionId();
    const sessionTokenHash = await hashSessionToken(sessionId);

    const { data: createdSession, error: sessionError } = await supabase
      .from('chat_sessions')
      .insert({
        tenant_id: tenant.id,
        session_token_hash: sessionTokenHash,
        origin: origin || null,
        user_agent: c.req.header('User-Agent') || null,
        fingerprint,
        status: 'active',
      })
      .select('id')
      .single();

    if (sessionError) {
      console.error('[Session] Failed to create session:', sessionError);
      throw new HTTPException(500, { message: 'Failed to create session' });
    }

    // 6. Sign JWT
    const jti = generateJti();
    const now = Math.floor(Date.now() / 1000);
    const expiresIn = 3600; // 1 hour

    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      throw new Error('JWT_SECRET environment variable is required');
    }

    const token = await sign(
      {
        jti,
        tenant_id: tenant.id,
        session_id: createdSession?.id || sessionTokenHash,
        fingerprint,
        iat: now,
        exp: now + expiresIn,
      },
      jwtSecret
    );

    return c.json({
      token,
      sessionId: createdSession?.id || sessionTokenHash,
      expiresAt: new Date((now + expiresIn) * 1000).toISOString(),
    });
  }
);

export default session;

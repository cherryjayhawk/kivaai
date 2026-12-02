import { Redis } from '@upstash/redis';

let _redis: Redis | null = null;

/**
 * Singleton Upstash Redis client.
 * Uses REST-based protocol — works in edge, serverless, and Bun.
 */
export function getRedis(): Redis {
  if (!_redis) {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;

    if (!url || !token) {
      throw new Error(
        'Missing UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN environment variables'
      );
    }

    _redis = new Redis({ url, token });
  }
  return _redis;
}

// ─── Fingerprint Blocklist ──────────────────────────────────

const BLOCKED_FP_PREFIX = 'blocked:fp:';

export async function blockFingerprint(
  fingerprint: string,
  ttlSeconds: number = 86400
): Promise<void> {
  await getRedis().set(`${BLOCKED_FP_PREFIX}${fingerprint}`, '1', {
    ex: ttlSeconds,
  });
}

export async function isFingerprintBlocked(
  fingerprint: string
): Promise<boolean> {
  const result = await getRedis().get(`${BLOCKED_FP_PREFIX}${fingerprint}`);
  return result !== null;
}

// ─── Session Revocation ─────────────────────────────────────

const BLOCKED_SESSION_PREFIX = 'blocked:session:';

export async function blockSession(
  jti: string,
  ttlSeconds: number = 3600
): Promise<void> {
  await getRedis().set(`${BLOCKED_SESSION_PREFIX}${jti}`, '1', {
    ex: ttlSeconds,
  });
}

export async function isSessionBlocked(jti: string): Promise<boolean> {
  const result = await getRedis().get(`${BLOCKED_SESSION_PREFIX}${jti}`);
  return result !== null;
}

// ─── Tenant Config Cache ────────────────────────────────────

const TENANT_CACHE_PREFIX = 'cache:tenant:';

export async function cacheTenant(
  tenantId: string,
  data: Record<string, unknown>,
  ttlSeconds: number = 60
): Promise<void> {
  await getRedis().set(
    `${TENANT_CACHE_PREFIX}${tenantId}`,
    JSON.stringify(data),
    { ex: ttlSeconds }
  );
}

export async function getCachedTenant(
  tenantId: string
): Promise<Record<string, unknown> | null> {
  const result = await getRedis().get<string>(
    `${TENANT_CACHE_PREFIX}${tenantId}`
  );
  if (!result) return null;
  return typeof result === 'string' ? JSON.parse(result) : result;
}

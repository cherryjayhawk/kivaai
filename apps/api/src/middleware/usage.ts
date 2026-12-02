import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { checkQuotaWithWarning } from '../lib/billing';

/**
 * Usage quota enforcement middleware.
 *
 * Checks message quota before allowing chat requests.
 * Returns 402 Payment Required with Indonesian message when quota exceeded.
 * Sets warning header when usage is at 80%+.
 */
export const usageQuota = createMiddleware(async (c, next) => {
  // Reading team replies does not consume AI message quota.
  if(c.req.method==='GET'||c.req.method==='HEAD'){await next();return;}
  const tenantId = c.get('tenantId');

  if (!tenantId) {
    await next();
    return;
  }

  const quota = await checkQuotaWithWarning(tenantId, 'message');

  if (!quota.allowed) {
    throw new HTTPException(402, {
      message: quota.message || 'Kuota pesan habis. Upgrade paket Anda.',
    });
  }

  if (quota.warning && quota.message) {
    c.header('X-Quota-Warning', quota.message);
    c.header('X-Quota-Percentage', String(quota.percentage));
  }

  c.header('X-Quota-Remaining', String(quota.quota - quota.used));

  await next();
});

/**
 * Agent action quota enforcement middleware.
 */
export const agentActionQuota = createMiddleware(async (c, next) => {
  const tenantId = c.get('tenantId');

  if (!tenantId) {
    await next();
    return;
  }

  const quota = await checkQuotaWithWarning(tenantId, 'agent_action');

  if (!quota.allowed) {
    throw new HTTPException(402, {
      message: quota.message || 'Kuota aksi agent habis. Upgrade paket Anda.',
    });
  }

  await next();
});

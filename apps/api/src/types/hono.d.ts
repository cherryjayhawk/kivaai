import type {} from 'hono';

/**
 * Extend Hono's context variables with our custom middleware values.
 * These are set by widgetAuth, dashboardAuth, and tenantContext middleware.
 */
declare module 'hono' {
  interface ContextVariableMap {
    permissions: string[];
    tenantId: string;
    sessionId: string;
    fingerprint: string;
    jti: string;
    userId: string;
    tenant: Record<string, unknown>;
  }
}

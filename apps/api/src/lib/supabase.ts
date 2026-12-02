import { createAnonClient, createAdminClient } from '@kiva/db';
import type { SupabaseClient, Database } from '@kiva/db';

/**
 * Singleton admin client for server-side operations.
 * Bypasses RLS — use only in trusted API context.
 */
let _adminClient: SupabaseClient<Database> | null = null;

export function getAdminClient(): SupabaseClient<Database> {
  if (!_adminClient) {
    _adminClient = createAdminClient();
  }
  return _adminClient;
}

/**
 * Create a fresh anon client (per-request use).
 * Respects RLS policies.
 */
export function getAnonClient(): SupabaseClient<Database> {
  return createAnonClient();
}

export { createAnonClient, createAdminClient };

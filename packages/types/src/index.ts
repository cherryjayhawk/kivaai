import { z } from 'zod';

// ─── Tenant ────────────────────────────────────────────

export const PlanSchema = z.enum(['free', 'starter', 'pro', 'enterprise']);
export type Plan = z.infer<typeof PlanSchema>;

export const TenantSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  slug: z.string().min(1),
  api_key_public: z.string(),
  api_key_secret: z.string(),
  allowed_origins: z.array(z.string()).default([]),
  plan: PlanSchema.default('free'),
  message_quota: z.number().int().default(100),
  messages_used: z.number().int().default(0),
  agent_action_quota: z.number().int().default(100),
  agent_actions_used: z.number().int().default(0),
  midtrans_subscription_id: z.string().nullable().optional(),
  midtrans_customer_id: z.string().nullable().optional(),
  is_active: z.boolean().default(true),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type Tenant = z.infer<typeof TenantSchema>;

// ─── Contact ───────────────────────────────────────────

export const ContactStatusSchema = z.enum(['new', 'warm', 'hot', 'cold', 'converted', 'lost']);
export type ContactStatus = z.infer<typeof ContactStatusSchema>;

export const ContactSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  session_id: z.string(),
  name: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  source: z.string().default('widget'),
  status: ContactStatusSchema.default('new'),
  tags: z.array(z.string()).default([]),
  first_seen: z.string().datetime(),
  last_seen: z.string().datetime(),
  metadata: z.record(z.unknown()).default({}),
});
export type Contact = z.infer<typeof ContactSchema>;

// ─── Chat Session ──────────────────────────────────────

export const ChatSessionStatusSchema = z.enum(['active', 'closed', 'handoff']);
export type ChatSessionStatus = z.infer<typeof ChatSessionStatusSchema>;

export const ChatSessionSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  contact_id: z.string().uuid().nullable().optional(),
  session_token_hash: z.string(),
  origin: z.string().nullable().optional(),
  user_agent: z.string().nullable().optional(),
  ip: z.string().nullable().optional(),
  fingerprint: z.string().nullable().optional(),
  status: ChatSessionStatusSchema.default('active'),
  created_at: z.string().datetime(),
  ended_at: z.string().datetime().nullable().optional(),
});
export type ChatSession = z.infer<typeof ChatSessionSchema>;

// ─── Message ───────────────────────────────────────────

export const MessageRoleSchema = z.enum(['user', 'assistant', 'system', 'tool']);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

export const MessageSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  session_id: z.string().uuid(),
  role: MessageRoleSchema,
  content: z.string(),
  tool_calls: z.unknown().nullable().optional(),
  tool_call_id: z.string().nullable().optional(),
  tokens_input: z.number().int().default(0),
  tokens_output: z.number().int().default(0),
  latency_ms: z.number().int().nullable().optional(),
  created_at: z.string().datetime(),
});
export type Message = z.infer<typeof MessageSchema>;

// ─── API Error ─────────────────────────────────────────

export const ApiErrorSchema = z.object({
  error: z.string(),
  message: z.string().optional(),
  details: z.unknown().optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

// ─── API Response Helpers ──────────────────────────────

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  timestamp: z.string().datetime(),
  version: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

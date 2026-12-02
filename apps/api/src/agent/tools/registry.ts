import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type OpenAI from 'openai';

/**
 * Context passed to every tool handler.
 */
export interface ToolContext {
  tenantId: string;
  sessionId: string;
  contactId?: string;
  supabase: SupabaseClient;
}

/**
 * A tool definition with Zod schema and handler.
 */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: z.ZodType;
  handler: (args: any, ctx: ToolContext) => Promise<unknown>;
}

/**
 * Convert a Zod schema to a JSON Schema object compatible with OpenAI's tool format.
 */
function zodToJsonSchema(schema: z.ZodType): Record<string, unknown> {
  if (schema instanceof z.ZodObject) {
    const shape = schema.shape;
    const properties: Record<string, unknown> = {};
    const required: string[] = [];

    for (const [key, value] of Object.entries(shape)) {
      const zodField = value as z.ZodType;
      properties[key] = zodToJsonSchema(zodField);

      if (
        !(zodField instanceof z.ZodOptional) &&
        !(zodField instanceof z.ZodDefault)
      ) {
        required.push(key);
      }
    }

    return {
      type: 'object',
      properties,
      ...(required.length > 0 ? { required } : {}),
    };
  }

  if (schema instanceof z.ZodString) {
    return {
      type: 'string',
      ...(schema.description ? { description: schema.description } : {}),
    };
  }

  if (schema instanceof z.ZodNumber) {
    return {
      type: 'number',
      ...(schema.description ? { description: schema.description } : {}),
    };
  }

  if (schema instanceof z.ZodBoolean) {
    return {
      type: 'boolean',
      ...(schema.description ? { description: schema.description } : {}),
    };
  }

  if (schema instanceof z.ZodOptional) {
    return zodToJsonSchema(schema.unwrap());
  }

  if (schema instanceof z.ZodDefault) {
    const inner = zodToJsonSchema(schema.removeDefault());
    return { ...inner, default: schema._def.defaultValue() };
  }

  if (schema instanceof z.ZodEnum) {
    return {
      type: 'string',
      enum: schema.options,
    };
  }

  if (schema instanceof z.ZodArray) {
    return {
      type: 'array',
      items: zodToJsonSchema(schema.element),
    };
  }

  return { type: 'string' };
}

/**
 * Tool registry — manages tool definitions and exposes them to the LLM.
 */
export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): ToolDefinition {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`Tool "${name}" not found in registry`);
    }
    return tool;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  getSchemas(): OpenAI.Chat.Completions.ChatCompletionTool[] {
    return Array.from(this.tools.values()).map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: zodToJsonSchema(tool.parameters),
      },
    }));
  }

  getToolNames(): string[] {
    return Array.from(this.tools.keys());
  }
}

// ─── Singleton Registry ─────────────────────────────────────

import { searchDocsTool } from './searchDocs';
import { captureLeadTool } from './captureLead';
import { handoffTool } from './handoff';
import { searchProductsTool } from './searchProducts';
import { checkStockTool } from './checkStock';
import { compareProductsTool } from './compareProducts';
import { addToCartTool } from './addToCart';
import { getCartTool } from './getCart';
import { removeFromCartTool } from './removeFromCart';
import { trackOrderTool } from './trackOrder';
import { orderHistoryTool } from './orderHistory';

import { checkoutTool } from './checkout';

const registry = new ToolRegistry();

registry.register(searchDocsTool);
registry.register(captureLeadTool);
registry.register(handoffTool);
registry.register(searchProductsTool);
registry.register(checkStockTool);
registry.register(compareProductsTool);
registry.register(addToCartTool);
registry.register(getCartTool);
registry.register(removeFromCartTool);
registry.register(trackOrderTool);
registry.register(orderHistoryTool);
registry.register(checkoutTool);

export const toolRegistry = registry;


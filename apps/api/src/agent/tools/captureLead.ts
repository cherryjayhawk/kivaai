import { z } from 'zod';
import type { ToolDefinition } from './registry';

const CaptureLeadSchema = z.object({
  name: z.string().optional().describe('Customer name'),
  phone: z.string().optional().describe('Customer phone number'),
  email: z.string().optional().describe('Customer email address'),
  tags: z
    .array(z.string())
    .optional()
    .describe(
      'Tags to categorize the contact, e.g. ["interested_in_product", "returning_customer"]'
    ),
});

/**
 * captureLead — creates or updates a contact record.
 *
 * Upserts by (tenant_id, session_id). Sets status to 'warm'
 * when contact info is provided during conversation.
 * Supports optional tags for contact categorization.
 */
export const captureLeadTool: ToolDefinition = {
  name: 'captureLead',
  description:
    'Save customer contact information (name, phone, email) when they voluntarily provide it during conversation. Use this to capture leads for follow-up. You can also add tags to categorize the contact.',
  parameters: CaptureLeadSchema,
  handler: async (args, ctx) => {
    const { name, phone, email, tags } = args;

    // Check if contact already exists for this session
    const { data: existing } = await ctx.supabase
      .from('contacts')
      .select('id, name, phone, email, tags')
      .eq('tenant_id', ctx.tenantId)
      .eq('session_id', ctx.sessionId)
      .single();

    if (existing) {
      // Update existing contact with new info
      const updates: Record<string, unknown> = {
        last_seen: new Date().toISOString(),
        status: 'warm',
      };
      if (name) updates.name = name;
      if (phone) updates.phone = phone;
      if (email) updates.email = email;
      if (tags && tags.length > 0) {
        // Merge tags with existing ones (deduplicated)
        const existingTags = (existing as any).tags || [];
        const mergedTags = [...new Set([...existingTags, ...tags])];
        updates.tags = mergedTags;
      }

      const { error } = await ctx.supabase
        .from('contacts')
        .update(updates)
        .eq('id', existing.id);

      if (error) {
        console.error('[captureLead] Update error:', error);
        return { success: false, message: 'Gagal memperbarui data kontak.' };
      }

      return {
        success: true,
        contactId: existing.id,
        updated: true,
        message: 'Data kontak berhasil diperbarui.',
      };
    }

    // Create new contact
    const { data: newContact, error } = await ctx.supabase
      .from('contacts')
      .insert({
        tenant_id: ctx.tenantId,
        session_id: ctx.sessionId,
        name: name || null,
        phone: phone || null,
        email: email || null,
        source: 'widget',
        status: 'warm',
        tags: tags || [],
      })
      .select('id')
      .single();

    if (error) {
      console.error('[captureLead] Insert error:', error);
      return { success: false, message: 'Gagal menyimpan data kontak.' };
    }

    // Link contact to current chat session
    if (newContact?.id) {
      await (ctx.supabase as any)
        .from('chat_sessions')
        .update({ contact_id: newContact.id })
        .eq('id', ctx.sessionId)
        .eq('tenant_id', ctx.tenantId);
    }

    return {
      success: true,
      contactId: newContact?.id,
      updated: false,
      message: 'Data kontak berhasil disimpan.',
    };
  },
};

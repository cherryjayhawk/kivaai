'use server';

import { organizationFetch } from '@/lib/organization-api';
import { createClient } from '@/lib/supabase/server';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';

/**
 * Helper: get auth token from Supabase session.
 */
async function getAuthToken(): Promise<string> {
  const supabase = await createClient();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Not authenticated');
  return session.access_token;
}

/**
 * Fetch the list of documents for the current tenant.
 */
export async function getDocuments() {
  const token = await getAuthToken();
  const res = await organizationFetch(`${API_URL}/v1/dashboard/documents`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Failed to fetch documents');
  }

  const data = await res.json();
  return data.documents as Array<{
    id: string;
    filename: string;
    mime_type: string;
    chunk_count: number;
    status: string;
    is_active: boolean;
    created_at: string;
    updated_at: string;
  }>;
}

/**
 * Delete a document.
 */
export async function deleteDocument(id: string) {
  const token = await getAuthToken();
  const res = await organizationFetch(`${API_URL}/v1/dashboard/documents/${id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Failed to delete document');
  }

  return true;
}

/**
 * Toggle document active status.
 */
export async function toggleDocument(id: string, isActive: boolean) {
  const token = await getAuthToken();
  const res = await organizationFetch(`${API_URL}/v1/dashboard/documents/${id}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ is_active: isActive }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Failed to toggle document');
  }

  return true;
}

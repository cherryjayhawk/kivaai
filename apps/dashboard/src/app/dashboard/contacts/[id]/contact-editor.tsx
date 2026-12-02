'use client';

import { organizationFetch } from '@/lib/organization-api-client';
import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';

export default function ContactEditor({ 
  contactId, 
  initialStatus, 
  initialTags 
}: { 
  contactId: string, 
  initialStatus: string, 
  initialTags: string[] 
}) {
  const [status, setStatus] = useState(initialStatus || 'new');
  const [tags, setTags] = useState<string[]>(initialTags || []);
  const [newTag, setNewTag] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const supabase = createClient();

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3002';
      
      const res = await organizationFetch(`${apiUrl}/v1/dashboard/contacts/${contactId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ status, tags })
      });
      
      if (!res.ok) throw new Error('Failed to update');
      alert('Berhasil disimpan');
    } catch (err) {
      console.error(err);
      alert('Gagal menyimpan');
    } finally {
      setIsSaving(false);
    }
  };

  const addTag = () => {
    if (newTag && !tags.includes(newTag)) {
      setTags([...tags, newTag]);
      setNewTag('');
    }
  };

  const removeTag = (tagToRemove: string) => {
    setTags(tags.filter(t => t !== tagToRemove));
  };

  return (
    <div className="space-y-4">
      <div>
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Status</label>
        <select 
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-foreground shadow-sm focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
        >
          <option value="new">Baru</option>
          <option value="warm">Hangat</option>
          <option value="hot">Panas</option>
          <option value="cold">Dingin</option>
          <option value="converted">Berhasil</option>
          <option value="lost">Gagal</option>
        </select>
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Label (Tags)</label>
        <div className="flex gap-2 mb-2">
          <input 
            type="text" 
            value={newTag}
            onChange={(e) => setNewTag(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addTag()}
            placeholder="Tambah label..."
            className="min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground shadow-sm focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
          />
          <button 
            onClick={addTag}
            className="rounded-md bg-secondary px-3 py-1 text-sm text-secondary-foreground hover:bg-[#e5e5e5]"
          >
            Tambah
          </button>
        </div>
        <div className="flex flex-wrap gap-1">
          {tags.map(tag => (
            <span key={tag} className="inline-flex items-center rounded bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">
              {tag}
              <button 
                onClick={() => removeTag(tag)}
                className="ml-1 text-primary hover:text-[#e00b41]"
              >
                &times;
              </button>
            </span>
          ))}
        </div>
      </div>

      <button 
        onClick={handleSave}
        disabled={isSaving}
        className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-[#e00b41] disabled:opacity-50"
      >
        {isSaving ? 'Menyimpan...' : 'Simpan Perubahan'}
      </button>
    </div>
  );
}

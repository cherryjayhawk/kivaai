-- Keep the local schema aligned with the document upload and processing API.
-- IF NOT EXISTS also makes this safe for projects where these fields were
-- added manually before the migration history was reconciled.
alter table public.documents
  add column if not exists status text not null default 'pending'
  check (status in ('pending', 'processing', 'processed', 'failed'));

alter table public.documents
  add column if not exists updated_at timestamptz default now();

alter table public.document_chunks
  add column if not exists chunk_index integer;

-- Older pipeline builds stored the index in metadata only. Copy it to the
-- dedicated column where it is present; leave unknown legacy values null.
update public.document_chunks
set chunk_index = (metadata ->> 'chunk_index')::integer
where chunk_index is null
  and coalesce(metadata ->> 'chunk_index', '') ~ '^[0-9]+$'
  and case
    when length(metadata ->> 'chunk_index') <= 10
      then (metadata ->> 'chunk_index')::numeric <= 2147483647
    else false
  end;

alter table public.document_chunks
  alter column chunk_index set default 0;

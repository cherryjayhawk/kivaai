-- Pin function lookup to trusted schemas. These signatures are API internals
-- and remain executable only by service_role as enforced by the prior grants.
alter function public.set_tenant_context(uuid)
  set search_path = pg_catalog;

alter function public.update_updated_at()
  set search_path = pg_catalog;

alter function public.match_document_chunks(
  extensions.vector, uuid, integer, double precision
)
  set search_path = pg_catalog, public, extensions;

alter function public.match_products(
  extensions.vector, uuid, integer, double precision
)
  set search_path = pg_catalog, public, extensions;

alter function public.decrement_stock(uuid, integer)
  set search_path = pg_catalog, public;

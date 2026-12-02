-- Remove identical policies introduced by overlapping migrations.
drop policy if exists tenant_isolation_documents on public.documents;
drop policy if exists tenant_isolation_document_chunks on public.document_chunks;
drop policy if exists tenant_isolation_usage_logs on public.usage_logs;

-- Evaluate the transaction-local tenant setting once per statement instead
-- of once per row. Preserve each policy's existing missing_ok behavior.
alter policy tenant_isolation_contacts on public.contacts
  using (tenant_id = ((select current_setting('app.current_tenant'::text, true))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant'::text, true))::uuid));

alter policy tenant_isolation_chat_sessions on public.chat_sessions
  using (tenant_id = ((select current_setting('app.current_tenant'::text, true))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant'::text, true))::uuid));

alter policy tenant_isolation_messages on public.messages
  using (tenant_id = ((select current_setting('app.current_tenant'::text, true))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant'::text, true))::uuid));

alter policy tenant_isolation on public.documents
  using (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid));

alter policy tenant_isolation on public.document_chunks
  using (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid));

alter policy tenant_isolation on public.usage_logs
  using (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid));

alter policy tenant_isolation_products on public.products
  using (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid));

alter policy tenant_isolation_carts on public.carts
  using (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid));

alter policy tenant_isolation_orders on public.orders
  using (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid));

alter policy tenant_isolation_subscriptions on public.subscriptions
  using (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid))
  with check (tenant_id = ((select current_setting('app.current_tenant'::text))::uuid));

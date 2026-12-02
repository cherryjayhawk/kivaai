-- Each existing tenant is an organization with one workspace. IDs, billing and
-- commerce foreign keys remain stable. Ownership is never inferred from user_metadata.
create table organizations (
  id uuid primary key references tenants(id) on delete restrict,
  owner_id uuid references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);
insert into organizations(id) select id from tenants;

create table organization_roles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check(length(name) between 1 and 80),
  permissions text[] not null default '{}',
  system_role boolean not null default false,
  unique(organization_id,name)
);
create table organization_memberships (
  organization_id uuid not null references organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role_ids uuid[] not null default '{}',
  status text not null default 'active' check(status in ('active','suspended')),
  created_at timestamptz not null default now(),
  primary key(organization_id,user_id)
);
create index on organization_memberships(user_id);
create table organization_invitations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  email text not null,
  role_ids uuid[] not null,
  token_hash text not null unique,
  invited_by uuid not null references auth.users(id),
  expires_at timestamptz not null default now()+interval '7 days',
  status text not null default 'pending' check(status in ('pending','accepted','revoked')),
  created_at timestamptz not null default now()
);
create unique index organization_pending_invite on organization_invitations(organization_id,email) where status='pending';
create table organization_audit_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  actor_id uuid not null references auth.users(id),
  action text not null,
  target_id text,
  created_at timestamptz not null default now()
);
alter table messages add column author_user_id uuid references auth.users(id) on delete set null;

create function organization_permissions(p_org uuid,p_user uuid) returns text[]
language sql stable security definer set search_path=public as $$
  select case when exists(select 1 from organizations o join organization_memberships m on m.organization_id=o.id where o.id=p_org and o.owner_id=p_user and m.user_id=p_user and m.status='active') then array['*'] else
  coalesce((select array_agg(distinct permission) from organization_memberships m join organization_roles r on r.organization_id=m.organization_id and r.id=any(m.role_ids) cross join lateral unnest(r.permissions) permission where m.organization_id=p_org and m.user_id=p_user and m.status='active'),'{}') end
$$;

-- All mutations serialize on the organization row so role changes, revocation,
-- invite acceptance and ownership transfer cannot race each other's checks.
create function manage_organization(p_actor uuid,p_org uuid,p_action text,p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  o organizations; inv organization_invitations; rid uuid; uid uuid; ids uuid[];
  perms text[]; desired text[]; required text; result jsonb := '{}'; org_id uuid:=p_org;
begin
  if not exists(select 1 from auth.users where id=p_actor and email_confirmed_at is not null) then raise exception 'Verified account required' using errcode='42501'; end if;
  if p_action='create' then
    if length(trim(p_data->>'name')) not between 1 and 80 or p_data->>'name' is null then raise exception 'Invalid organization name'; end if;
    perform pg_advisory_xact_lock(hashtext(p_actor::text));
    if (select count(*) from organizations where owner_id=p_actor)>=20 then raise exception 'Organization limit reached'; end if;
    org_id:=gen_random_uuid();
    insert into tenants(id,name,slug,api_key_public,api_key_secret) values(org_id,trim(p_data->>'name'),'org-'||org_id,'pk_live_'||replace(gen_random_uuid()::text,'-',''),'sk_live_'||replace(gen_random_uuid()::text,'-',''));
    insert into organizations(id,owner_id) values(org_id,p_actor);
    insert into organization_memberships(organization_id,user_id) values(org_id,p_actor);
    insert into organization_roles(organization_id,name,permissions,system_role) values
      (org_id,'Admin',array['*'],true),
      (org_id,'Product manager',array['products.read','products.create','products.update','products.delete','products.import'],true),
      (org_id,'Knowledge manager',array['documents.read','documents.create','documents.update','documents.delete'],true),
      (org_id,'Support agent',array['conversations.read','conversations.reply','contacts.read','contacts.update','orders.read'],true),
      (org_id,'Billing manager',array['billing.read','billing.manage'],true),
      (org_id,'Viewer',array['products.read','documents.read','conversations.read','contacts.read','orders.read','analytics.read','carts.read'],true);
    result:=jsonb_build_object('id',org_id);
  else
    if p_action='accept' then select organization_id into org_id from organization_invitations where token_hash=p_data->>'token_hash'; end if;
    select * into o from organizations where id=org_id for update;
    if not found then raise exception 'Organization not found' using errcode='42501'; end if;
    perms:=organization_permissions(org_id,p_actor);
    if p_action='accept' then
      select * into inv from organization_invitations where organization_id=org_id and token_hash=p_data->>'token_hash' for update;
      if not found or inv.status<>'pending' or inv.expires_at<=now() or inv.email<>(select lower(email) from auth.users where id=p_actor) then raise exception 'Invitation invalid or expired' using errcode='42501'; end if;
      if exists(select 1 from organization_memberships where organization_id=org_id and user_id=p_actor) then raise exception 'Already a member; ask an administrator to manage your access'; end if;
      if (select count(*) from organization_roles where organization_id=org_id and id=any(inv.role_ids))<>cardinality(inv.role_ids) then raise exception 'Invitation roles no longer exist'; end if;
      insert into organization_memberships(organization_id,user_id,role_ids) values(org_id,p_actor,inv.role_ids);
      update organization_invitations set status='accepted' where id=inv.id;
      result:=jsonb_build_object('id',org_id);
    else
      required:=case p_action when 'rename' then 'organization.update' when 'invite' then 'team.invite' when 'revoke' then 'team.invite' when 'member' then 'team.update' when 'remove' then 'team.remove' when 'role' then 'roles.manage' when 'delete_role' then 'roles.manage' when 'transfer' then 'owner' else 'invalid' end;
      if not ('*'=any(perms) or required=any(perms)) then raise exception 'Permission denied' using errcode='42501'; end if;
      if p_action='rename' then
        if length(trim(p_data->>'name')) not between 1 and 80 or p_data->>'name' is null then raise exception 'Invalid name'; end if;
        update tenants set name=trim(p_data->>'name') where id=org_id;
      elsif p_action in ('invite','member') then
        ids:=array(select distinct value::uuid from jsonb_array_elements_text(p_data->'role_ids'));
        if cardinality(ids)=0 or (select count(*) from organization_roles where organization_id=org_id and id=any(ids))<>cardinality(ids) then raise exception 'Invalid roles'; end if;
        desired:=array(select distinct unnest(permissions) from organization_roles where organization_id=org_id and id=any(ids));
        if not ('*'=any(perms)) and not desired<@perms then raise exception 'Cannot grant permissions you do not hold' using errcode='42501'; end if;
        if p_action='invite' then
          if p_data->>'email' is null or p_data->>'email' !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or p_data->>'token_hash' !~ '^[a-f0-9]{64}$' or p_data->>'token_hash' is null then raise exception 'Invalid invitation'; end if;
          if exists(select 1 from organization_memberships m join auth.users u on u.id=m.user_id where m.organization_id=org_id and lower(u.email)=lower(p_data->>'email')) then raise exception 'Already a member'; end if;
          update organization_invitations set status='revoked' where organization_id=org_id and email=lower(p_data->>'email') and status='pending';
          insert into organization_invitations(organization_id,email,role_ids,token_hash,invited_by) values(org_id,lower(p_data->>'email'),ids,p_data->>'token_hash',p_actor) returning id into rid;
          result:=jsonb_build_object('id',rid);
        else
          uid:=(p_data->>'user_id')::uuid;
          if uid=o.owner_id or uid=p_actor then raise exception 'Cannot edit owner or your own membership' using errcode='42501'; end if;
          if not ('*'=any(perms)) and not organization_permissions(org_id,uid)<@perms then raise exception 'Cannot manage a higher privilege member' using errcode='42501'; end if;
          update organization_memberships set role_ids=ids,status=coalesce(p_data->>'status','active') where organization_id=org_id and user_id=uid;
          if not found then raise exception 'Member not found'; end if;
        end if;
      elsif p_action='remove' then
        uid:=(p_data->>'user_id')::uuid;
        if uid=o.owner_id or uid=p_actor then raise exception 'Cannot remove owner or yourself' using errcode='42501'; end if;
        if not ('*'=any(perms)) and not organization_permissions(org_id,uid)<@perms then raise exception 'Cannot manage a higher privilege member' using errcode='42501'; end if;
        delete from organization_memberships where organization_id=org_id and user_id=uid;
      elsif p_action='revoke' then
        update organization_invitations set status='revoked' where organization_id=org_id and id=(p_data->>'id')::uuid and status='pending';
      elsif p_action='role' then
        desired:=array(select distinct value from jsonb_array_elements_text(p_data->'permissions'));
        if '*'=any(desired) or not ('*'=any(perms)) and not desired<@perms then raise exception 'Cannot grant these permissions' using errcode='42501'; end if;
        rid:=coalesce((p_data->>'id')::uuid,gen_random_uuid());
        if exists(select 1 from organization_roles where id=rid) then
          if not exists(select 1 from organization_roles where id=rid and organization_id=org_id and not system_role) then raise exception 'Role cannot be edited' using errcode='42501'; end if;
          if not ('*'=any(perms)) and not (select permissions from organization_roles where id=rid)<@perms then raise exception 'Cannot edit a higher privilege role' using errcode='42501'; end if;
          update organization_roles set name=trim(p_data->>'name'),permissions=desired where id=rid;
        else
          insert into organization_roles(id,organization_id,name,permissions) values(rid,org_id,trim(p_data->>'name'),desired);
        end if;
        result:=jsonb_build_object('id',rid);
      elsif p_action='delete_role' then
        rid:=(p_data->>'id')::uuid;
        if not ('*'=any(perms)) and not (select permissions from organization_roles where id=rid and organization_id=org_id)<@perms then raise exception 'Cannot delete a higher privilege role' using errcode='42501'; end if;
        if exists(select 1 from organization_memberships where organization_id=org_id and rid=any(role_ids)) or exists(select 1 from organization_invitations where organization_id=org_id and status='pending' and rid=any(role_ids)) then raise exception 'Role is still assigned'; end if;
        delete from organization_roles where id=rid and organization_id=org_id and not system_role;
      elsif p_action='transfer' then
        uid:=(p_data->>'user_id')::uuid;
        if o.owner_id<>p_actor or not exists(select 1 from organization_memberships where organization_id=org_id and user_id=uid and status='active') then raise exception 'Only owner can transfer to an active member' using errcode='42501'; end if;
        select id into rid from organization_roles where organization_id=org_id and name='Admin' and system_role;
        update organization_memberships set role_ids=array[rid] where organization_id=org_id and user_id=p_actor;
        update organizations set owner_id=uid where id=org_id;
      else raise exception 'Unknown action';
      end if;
    end if;
  end if;
  insert into organization_audit_events(organization_id,actor_id,action,target_id) values(org_id,p_actor,p_action,coalesce(p_data->>'user_id',p_data->>'id',result->>'id'));
  return result;
end $$;

-- Seed roles for existing organizations without claiming their ownership.
insert into organization_roles(organization_id,name,permissions,system_role)
select id,'Admin',array['*'],true from organizations;
insert into organization_roles(organization_id,name,permissions,system_role)
select id,'Viewer',array['products.read','documents.read','conversations.read','contacts.read','orders.read','analytics.read','carts.read'],true from organizations;
insert into organization_roles(organization_id,name,permissions,system_role)
select o.id,r.name,r.permissions,true from organizations o cross join (values
 ('Product manager',array['products.read','products.create','products.update','products.delete','products.import']),
 ('Knowledge manager',array['documents.read','documents.create','documents.update','documents.delete']),
 ('Support agent',array['conversations.read','conversations.reply','contacts.read','contacts.update','orders.read']),
 ('Billing manager',array['billing.read','billing.manage'])
) r(name,permissions);

-- API is the only data access surface. Remove direct authenticated/anonymous
-- table grants (including old permissive RLS paths); service role retains access.
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname='public' loop
    execute format('alter table public.%I enable row level security',t.tablename);
    execute format('revoke all on table public.%I from anon, authenticated',t.tablename);
  end loop;
end $$;
revoke execute on all functions in schema public from public,anon,authenticated;
grant execute on all functions in schema public to service_role;
grant execute on function organization_permissions(uuid,uuid),manage_organization(uuid,uuid,text,jsonb) to service_role;
grant all on organizations,organization_memberships,organization_roles,organization_invitations,organization_audit_events to service_role;

create function reply_to_conversation(p_actor uuid,p_org uuid,p_session uuid,p_content text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare perms text[]; mid uuid;
begin
  perform 1 from organizations where id=p_org for update;
  perms:=organization_permissions(p_org,p_actor);
  if not ('*'=any(perms) or 'conversations.reply'=any(perms)) then raise exception 'Reply permission required' using errcode='42501'; end if;
  if length(trim(p_content)) not between 1 and 4000 or p_content is null then raise exception 'Invalid message'; end if;
  perform 1 from chat_sessions where id=p_session and tenant_id=p_org and status<>'closed' for update;
  if not found then raise exception 'Conversation unavailable' using errcode='42501'; end if;
  insert into messages(tenant_id,session_id,role,content,author_user_id) values(p_org,p_session,'assistant',trim(p_content),p_actor) returning id into mid;
  update chat_sessions set status='handoff' where id=p_session and tenant_id=p_org;
  insert into organization_audit_events(organization_id,actor_id,action,target_id) values(p_org,p_actor,'conversations.reply',p_session::text);
  return jsonb_build_object('id',mid);
end $$;
revoke all on function reply_to_conversation(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function reply_to_conversation(uuid,uuid,uuid,text) to service_role;

-- Explicit administrative backfill only; there is no HTTP route to claim an
-- existing workspace. The operator supplies the verified owner email.
create function assign_initial_organization_owner(p_org uuid,p_email text) returns void
language plpgsql security definer set search_path=public as $$
declare uid uuid;
begin
  perform 1 from organizations where id=p_org and owner_id is null for update;
  if not found then raise exception 'Organization does not exist or already has an owner'; end if;
  select id into uid from auth.users where lower(email)=lower(p_email) and email_confirmed_at is not null;
  if uid is null then raise exception 'Verified user not found'; end if;
  insert into organization_memberships(organization_id,user_id) values(p_org,uid);
  update organizations set owner_id=uid where id=p_org;
  insert into organization_audit_events(organization_id,actor_id,action) values(p_org,uid,'initial_owner_assignment');
end $$;
revoke all on function assign_initial_organization_owner(uuid,text) from public,anon,authenticated;
grant execute on function assign_initial_organization_owner(uuid,text) to service_role;

-- Documents are available only through the server's permission-checked API.
-- A restrictive policy also closes any older permissive object policies.
do $$ begin
  if to_regclass('storage.objects') is not null then
    execute 'create policy organization_document_boundary on storage.objects as restrictive for all to anon, authenticated using (bucket_id <> ''documents'') with check (bucket_id <> ''documents'')';
    update storage.buckets set public=false where id='documents';
  end if;
end $$;

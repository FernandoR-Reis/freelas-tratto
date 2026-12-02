-- Multi-company: every document belongs to one company, and only that company's
-- members can see or change it. The rule lives in the database (RLS), so it holds
-- no matter what the browser sends.

create table if not exists public.tratto_companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 2 and 80),
  -- e-mail recipients and other per-company options; see api/email.js
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.tratto_members (
  company_id uuid not null references public.tratto_companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  email text not null,
  name text,
  role text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now(),
  primary key (company_id, user_id)
);
create index if not exists tratto_members_user_idx on public.tratto_members (user_id);

create or replace function public.is_company_member(target uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.tratto_members where company_id = target and user_id = auth.uid());
$$;

create or replace function public.is_company_admin(target uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from public.tratto_members where company_id = target and user_id = auth.uid() and role = 'admin');
$$;

revoke all on function public.is_company_member(uuid) from public, anon;
revoke all on function public.is_company_admin(uuid) from public, anon;
grant execute on function public.is_company_member(uuid) to authenticated;
grant execute on function public.is_company_admin(uuid) to authenticated;

-- Companies: members read their own; admins may rename / change settings. Creation goes through the server.
alter table public.tratto_companies enable row level security;
revoke all on table public.tratto_companies from public, anon, authenticated;
grant select on table public.tratto_companies to authenticated;
grant update (name, settings) on table public.tratto_companies to authenticated;
create policy "Members read their companies" on public.tratto_companies
  for select to authenticated using (public.is_company_member(id));
create policy "Admins update their companies" on public.tratto_companies
  for update to authenticated using (public.is_company_admin(id)) with check (public.is_company_admin(id));

-- Memberships: each person only sees their own rows. Team management goes through the server.
alter table public.tratto_members enable row level security;
revoke all on table public.tratto_members from public, anon, authenticated;
grant select on table public.tratto_members to authenticated;
create policy "Users read their own memberships" on public.tratto_members
  for select to authenticated using (user_id = auth.uid());

-- The existing data becomes the first company (Tratto), with the current members.
do $$
declare tratto uuid;
begin
  if not exists (select 1 from public.tratto_companies) then
    insert into public.tratto_companies (name, settings, created_by)
    values ('Tratto', jsonb_build_object(
      'paymentTo', jsonb_build_array('tatiana.feltran@ativosassessoria.com'),
      'paymentCc', jsonb_build_array('joao.zippy@gmail.com', 'fernando.zippy4@gmail.com', 'pedrot.zippy@gmail.com'),
      'analysisTo', jsonb_build_array('fernando.zippy4@gmail.com', 'joao.zippy@gmail.com'),
      'analysisCc', jsonb_build_array('pedrot.zippy@gmail.com')),
      (select id from auth.users where email = 'fernando.zippy4@gmail.com'))
    returning id into tratto;

    insert into public.tratto_members (company_id, user_id, email, name, role)
    select tratto, user_id, email, name, role
    from public.tratto_access_requests where status = 'approved'
    on conflict do nothing;

    alter table public.tratto_documents add column if not exists company_id uuid;
    update public.tratto_documents set company_id = tratto where company_id is null;
  end if;
end $$;

-- Documents: company_id is required. Ids stay globally unique, so one company can
-- never write over (or impersonate) a document id that belongs to another.
alter table public.tratto_documents add column if not exists company_id uuid;
alter table public.tratto_documents alter column company_id set not null;
alter table public.tratto_documents drop constraint if exists tratto_documents_company_id_fkey;
alter table public.tratto_documents add constraint tratto_documents_company_id_fkey
  foreign key (company_id) references public.tratto_companies (id) on delete cascade;
create index if not exists tratto_documents_company_idx on public.tratto_documents (company_id, collection);

drop policy if exists "Allowlisted users manage Tratto documents" on public.tratto_documents;
create policy "Members manage their company documents" on public.tratto_documents
  for all to authenticated
  using (public.is_company_member(company_id))
  with check (public.is_company_member(company_id));

-- Partial updates also check that the caller belongs to the document's company.
drop function if exists public.merge_tratto_document(text, text, jsonb);
create or replace function public.merge_tratto_document(
  target_company uuid, target_collection text, target_id text, changes jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_company_member(target_company) then
    raise exception 'Not authorized';
  end if;
  if target_collection not in ('freelas', 'escalas', 'recusas', 'confirmacoes', 'envios', 'links')
     or jsonb_typeof(changes) <> 'object' then
    raise exception 'Invalid document update';
  end if;
  update public.tratto_documents
  set data = data || changes, updated_at = now()
  where company_id = target_company and collection = target_collection and id = target_id;
  if not found then
    raise exception 'Document not found';
  end if;
end;
$$;
revoke all on function public.merge_tratto_document(uuid, text, text, jsonb) from public, anon;
grant execute on function public.merge_tratto_document(uuid, text, text, jsonb) to authenticated;

-- Realtime: deletes must carry company_id so each company only hears about its own rows.
alter table public.tratto_documents replica identity full;

-- ---------------------------------------------------------------------------
-- Temporary compatibility for the app version that is live while this rolls out
-- (it knows nothing about companies). Removed by 0007 after the new deploy.
create or replace function public.is_tratto_allowed()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from public.tratto_members where user_id = auth.uid());
$$;
create or replace function public.is_tratto_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from public.tratto_members where user_id = auth.uid() and role = 'admin');
$$;

-- Old clients insert without company_id: use the caller's company, only when they have exactly one.
create or replace function public.tratto_documents_default_company()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.company_id is null
     and (select count(*) from public.tratto_members where user_id = auth.uid()) = 1 then
    select company_id into new.company_id from public.tratto_members where user_id = auth.uid();
  end if;
  return new;
end;
$$;
drop trigger if exists tratto_documents_default_company on public.tratto_documents;
create trigger tratto_documents_default_company before insert on public.tratto_documents
  for each row execute function public.tratto_documents_default_company();

create or replace function public.merge_tratto_document(target_collection text, target_id text, changes jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  select company_id into cid from public.tratto_documents where collection = target_collection and id = target_id;
  perform public.merge_tratto_document(cid, target_collection, target_id, changes);
end;
$$;
revoke all on function public.merge_tratto_document(text, text, jsonb) from public, anon;
grant execute on function public.merge_tratto_document(text, text, jsonb) to authenticated;

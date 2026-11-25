create table if not exists public.tratto_allowed_users (
  email text primary key check (email = lower(trim(email)) and email <> ''),
  created_at timestamptz not null default now()
);

create table if not exists public.tratto_documents (
  collection text not null check (collection in ('freelas', 'escalas', 'recusas', 'confirmacoes', 'envios')),
  id text not null check (char_length(id) between 1 and 200),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (collection, id)
);

alter table public.tratto_allowed_users enable row level security;
alter table public.tratto_documents enable row level security;
revoke all on table public.tratto_allowed_users from public, anon, authenticated;
revoke all on table public.tratto_documents from public, anon, authenticated;
grant select, insert, update, delete on table public.tratto_documents to authenticated;

create or replace function public.is_tratto_allowed()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.tratto_allowed_users
      where email = lower(coalesce(auth.jwt() ->> 'email', ''))
    );
$$;

revoke all on function public.is_tratto_allowed() from public, anon;
grant execute on function public.is_tratto_allowed() to authenticated;

create policy "Allowlisted users manage Tratto documents"
  on public.tratto_documents
  for all
  to authenticated
  using (public.is_tratto_allowed())
  with check (public.is_tratto_allowed());

create or replace function public.merge_tratto_document(
  target_collection text,
  target_id text,
  changes jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_tratto_allowed() then
    raise exception 'Not authorized';
  end if;

  if target_collection not in ('freelas', 'escalas', 'recusas', 'confirmacoes', 'envios')
     or jsonb_typeof(changes) <> 'object' then
    raise exception 'Invalid document update';
  end if;

  update public.tratto_documents
  set data = data || changes,
      updated_at = now()
  where collection = target_collection
    and id = target_id;

  if not found then
    raise exception 'Document not found';
  end if;
end;
$$;

revoke all on function public.merge_tratto_document(text, text, jsonb) from public, anon;
grant execute on function public.merge_tratto_document(text, text, jsonb) to authenticated;

create index if not exists tratto_documents_collection_idx
  on public.tratto_documents (collection);

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'tratto_documents'
  ) then
    alter publication supabase_realtime add table public.tratto_documents;
  end if;
end;
$$;

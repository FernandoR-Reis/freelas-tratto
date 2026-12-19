-- Push notifications for managers: freela confirmed, freela said they won't come,
-- and shifts with no answer close to their start.

-- One row per device (browser) that turned notifications on. Managed only by the
-- server (api/push.js), so there is no browser access at all.
create table if not exists public.tratto_push_subscriptions (
  endpoint text primary key check (endpoint like 'https://%'),
  user_id uuid not null references auth.users (id) on delete cascade,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);
create index if not exists tratto_push_subscriptions_user_idx on public.tratto_push_subscriptions (user_id);
alter table public.tratto_push_subscriptions enable row level security;
revoke all on table public.tratto_push_subscriptions from public, anon, authenticated;

-- Every alert sent, keyed so the same event never notifies twice (Tally retries the
-- webhook; the reminder job runs repeatedly over the same shifts).
create table if not exists public.tratto_notifications (
  key text primary key,
  company_id uuid not null references public.tratto_companies (id) on delete cascade,
  kind text not null check (kind in ('confirmed', 'declined', 'no_answer')),
  escala_ids text[] not null default '{}',
  title text not null,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists tratto_notifications_company_idx on public.tratto_notifications (company_id, created_at desc);
alter table public.tratto_notifications enable row level security;
revoke all on table public.tratto_notifications from public, anon, authenticated;

-- The Tally webhook writes the answer into the shift. The member-checked
-- merge_tratto_document needs auth.uid(), which the server does not have, so this
-- variant is for the service role only.
create or replace function public.merge_tratto_document_service(
  target_company uuid, target_collection text, target_id text, changes jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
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
revoke all on function public.merge_tratto_document_service(uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.merge_tratto_document_service(uuid, text, text, jsonb) to service_role;

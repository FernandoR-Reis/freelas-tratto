-- Access is now granted per account (auth user id) after an admin approves the
-- request by e-mail. The old e-mail allowlist is removed: with password sign-up,
-- anyone could register an allowlisted address and inherit its access.

create table if not exists public.tratto_access_requests (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  name text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  token uuid not null unique,
  requested_at timestamptz not null default now(),
  decided_at timestamptz
);

alter table public.tratto_access_requests enable row level security;
-- Only the server (service role) reads or writes requests; tokens must never reach the browser.
revoke all on table public.tratto_access_requests from public, anon, authenticated;

create or replace function public.is_tratto_allowed()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.tratto_access_requests
      where user_id = auth.uid()
        and status = 'approved'
    );
$$;

revoke all on function public.is_tratto_allowed() from public, anon;
grant execute on function public.is_tratto_allowed() to authenticated;

drop table if exists public.tratto_allowed_users;

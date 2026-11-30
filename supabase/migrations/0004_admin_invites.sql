-- Access is now invite-only: an admin invites people from the app, and invited
-- accounts are approved on creation. Self sign-up is disabled in Auth settings.

alter table public.tratto_access_requests
  add column if not exists role text not null default 'member' check (role in ('admin', 'member'));

-- Approval links are gone, so the e-mailed token is no longer required.
alter table public.tratto_access_requests alter column token drop not null;

create or replace function public.is_tratto_admin()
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
        and role = 'admin'
    );
$$;

revoke all on function public.is_tratto_admin() from public, anon;
grant execute on function public.is_tratto_admin() to authenticated;

-- Bootstrap the first admin from the account that already exists.
insert into public.tratto_access_requests (user_id, email, name, status, role, decided_at)
select id, email, 'Fernando', 'approved', 'admin', now()
from auth.users
where email = 'fernando.zippy4@gmail.com'
on conflict (user_id) do update
  set status = 'approved', role = 'admin', decided_at = now();

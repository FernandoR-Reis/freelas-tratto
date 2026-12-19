-- Weekly spending limit: managers are alerted when someone schedules freelas above it.
alter table public.tratto_notifications drop constraint if exists tratto_notifications_kind_check;
alter table public.tratto_notifications add constraint tratto_notifications_kind_check
  check (kind in ('confirmed', 'declined', 'no_answer', 'over_limit'));

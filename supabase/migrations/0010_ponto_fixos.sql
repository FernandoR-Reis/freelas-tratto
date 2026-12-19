-- Equipe fixa e ponto pelo celular.
--   fixos:  cadastro dos colaboradores fixos (horário padrão por dia da semana, férias, link do ponto)
--   turnos: trocas pontuais da escala de um dia (folga, dobra, outro horário)
--   ponto:  marcações do dia de cada colaborador (entrada, pausa, volta, saída) e ajustes do gerente
alter table public.tratto_documents drop constraint if exists tratto_documents_collection_check;
alter table public.tratto_documents add constraint tratto_documents_collection_check
  check (collection in ('freelas', 'escalas', 'recusas', 'confirmacoes', 'envios', 'links', 'fixos', 'turnos', 'ponto'));

create or replace function public.merge_tratto_document(
  target_company uuid, target_collection text, target_id text, changes jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_company_member(target_company) then
    raise exception 'Not authorized';
  end if;
  if target_collection not in ('freelas', 'escalas', 'recusas', 'confirmacoes', 'envios', 'links', 'fixos', 'turnos', 'ponto')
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

create or replace function public.merge_tratto_document_service(
  target_company uuid, target_collection text, target_id text, changes jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if target_collection not in ('freelas', 'escalas', 'recusas', 'confirmacoes', 'envios', 'links', 'fixos', 'turnos', 'ponto')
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

-- O link do ponto de cada colaborador é procurado pelo token (data->>'token').
create index if not exists tratto_documents_fixo_token_idx
  on public.tratto_documents ((data ->> 'token')) where collection = 'fixos';

-- Aparelhos dos colaboradores fixos que ativaram as notificações (lembrete do turno,
-- saída esquecida, escala nova). Eles não têm conta: o aparelho fica ligado ao
-- colaborador pelo link do ponto. Só o servidor acessa.
create table if not exists public.tratto_staff_push (
  endpoint text primary key check (endpoint like 'https://%'),
  company_id uuid not null references public.tratto_companies (id) on delete cascade,
  fixo_id text not null check (char_length(fixo_id) between 1 and 200),
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);
create index if not exists tratto_staff_push_fixo_idx on public.tratto_staff_push (company_id, fixo_id);
alter table public.tratto_staff_push enable row level security;
revoke all on table public.tratto_staff_push from public, anon, authenticated;

-- Novos tipos de aviso registrados (para não mandar o mesmo duas vezes).
alter table public.tratto_notifications drop constraint if exists tratto_notifications_kind_check;
alter table public.tratto_notifications add constraint tratto_notifications_kind_check
  check (kind in ('confirmed', 'declined', 'no_answer', 'over_limit', 'staff_start', 'staff_end', 'staff_schedule'));

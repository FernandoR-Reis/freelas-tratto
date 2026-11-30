-- Short links (/c/<code>) for the WhatsApp confirmation messages.
alter table public.tratto_documents drop constraint if exists tratto_documents_collection_check;
alter table public.tratto_documents add constraint tratto_documents_collection_check
  check (collection in ('freelas', 'escalas', 'recusas', 'confirmacoes', 'envios', 'links'));

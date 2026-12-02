-- Run only after the multi-company app version is live in production.
-- Removes the compatibility pieces 0006 kept for the old single-company version.
drop trigger if exists tratto_documents_default_company on public.tratto_documents;
drop function if exists public.tratto_documents_default_company();
drop function if exists public.merge_tratto_document(text, text, jsonb);
drop function if exists public.is_tratto_allowed();
drop function if exists public.is_tratto_admin();
drop table if exists public.tratto_access_requests;

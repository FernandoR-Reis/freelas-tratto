-- Lembretes do ponto (antes do turno e saída esquecida) precisam sair perto da hora certa:
-- o pg_cron passa a chamar /api/reminders a cada 5 minutos, em vez de 15.
-- Só mexe se a extensão e o job existirem (no banco local de desenvolvimento eles não existem).
do $$
declare
  job bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    select jobid into job from cron.job where jobname = 'tratto-reminders';
    if job is not null then
      perform cron.alter_job(job, schedule := '*/5 * * * *');
    end if;
  end if;
end $$;

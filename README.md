# Freelas Tratto

Aplicação estática para organizar escalas, freelas e pagamentos. O acesso exige conta (e-mail e senha) aprovada por um administrador.

## Integrações

- **Supabase:** contas, banco PostgreSQL, políticas RLS e atualizações em tempo real.
- **Brevo:** envio de e-mails (pagamentos, análises e pedidos de acesso) por funções server-side.
- **Tally:** leitura autenticada das respostas pela API oficial, sem expor a chave no navegador.

## Acesso

O acesso é só por convite:

1. O administrador clica em **Equipe** no app, informa nome e e-mail e clica em **Convidar**.
2. A pessoa recebe um e-mail (enviado pelo Supabase via SMTP do Brevo) com o link **Criar minha senha**.
3. Ela cria a senha e já entra no app. Depois, entra com e-mail e senha; **Esqueci minha senha** envia um link para criar outra.

Na tela **Equipe** o administrador também reenvia convites pendentes e remove pessoas (a conta é apagada). O cadastro público está desligado.

Para tornar outra conta administradora:

```sql
update public.tratto_access_requests set role = 'admin' where email = 'pessoa@exemplo.com';
```

## Configuração do Supabase

1. Aplique as migrations de [`supabase/migrations`](./supabase/migrations) (`supabase db push`).
2. As configurações de Auth estão em [`supabase/config.toml`](./supabase/config.toml): cadastro público desligado (só convites), SMTP do Brevo (`BREVO_SMTP_LOGIN`, `BREVO_SMTP_KEY`, `EMAIL_FROM`), templates de convite e recuperação em [`supabase/templates`](./supabase/templates), senha mínima de 8 caracteres. Publique com `supabase config push`.
3. Configure no Vercel, como secretas: `SUPABASE_SERVICE_ROLE_KEY` e `APP_URL` (usada no link do convite).

## Configuração do e-mail (Brevo)

O envio usa a API transacional do **Brevo**. Crie uma API key em <https://app.brevo.com/settings/keys/api> e valide o remetente em **Senders, Domains & Dedicated IPs**. Configure como variáveis **server-side** (secretas) no Vercel:

- `BREVO_API_KEY` — a chave `xkeysib-...`
- `EMAIL_FROM` — endereço remetente validado no Brevo
- `EMAIL_FROM_NAME` — opcional, padrão `Freelas Tratto`

O endpoint escolhe os destinatários fixos do aplicativo de acordo com o tipo de mensagem; endereços não podem ser enviados livremente pelo navegador.

## Configuração do Tally

Crie uma API key no Tally e configure no Vercel:

- `TALLY_API_KEY` (secreta, apenas no servidor)
- `TALLY_FORM_ID` (opcional; padrão `o9Ga4M`)

O refresh manual busca até cinco páginas de 500 respostas concluídas, a partir dos últimos 45 dias.

## Notificações para o gestor (push)

Cada pessoa da equipe ativa em **Notificações** (menu lateral), aparelho por aparelho. Ela passa a receber, mesmo com o app fechado:

- **✅ Freela confirmou** e **❌ Freela avisou que não vai**, assim que a resposta chega pelo link do Tally. Tocar no aviso de recusa abre a tela para marcar outra pessoa no lugar.
- **⏳ Sem resposta**: turnos que começam nas próximas `REMINDER_HOURS` horas (padrão 24) sem resposta do freela. Cada turno gera só um aviso por pessoa escalada; se houver troca, conta de novo.

No iPhone, o push só funciona com o app adicionado à **Tela de Início** (Compartilhar → Adicionar à Tela de Início), aberto por esse ícone.

Como funciona: o Tally chama `/api/tally-webhook` a cada resposta. A rota confere a assinatura, lê a resposta pela API do Tally, grava a confirmação na escala e envia o push para todos os aparelhos ativos das pessoas da empresa. Os avisos ficam registrados em `tratto_notifications`, então nada é enviado duas vezes.

Configuração:

1. Aplique a migration `0008_push_notifications.sql`.
2. Gere as chaves com `npx web-push generate-vapid-keys` e configure no Vercel `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (secreta), `TALLY_WEBHOOK_SECRET` e `CRON_SECRET` (valores aleatórios longos). Depois publique.
3. No formulário do Tally, crie um webhook para `https://freelas-tratto.vercel.app/api/tally-webhook` com o *signing secret* igual a `TALLY_WEBHOOK_SECRET`.
4. Agende o lembrete no Supabase (SQL Editor), trocando `<CRON_SECRET>`:

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;
select vault.create_secret('<CRON_SECRET>', 'tratto_cron_secret');
select cron.schedule('tratto-reminders', '*/15 * * * *', $$
  select net.http_get(
    url := 'https://freelas-tratto.vercel.app/api/reminders',
    headers := jsonb_build_object('Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'tratto_cron_secret')));
$$);
```

## Limite semanal de gasto

Em **Empresa**, o administrador define o limite semanal (segunda a domingo) de gasto com freelas e a lista de motivos para passar dele. Faltas não contam no gasto.

Quando alguém marca, edita ou move freelas e a semana passa do limite, o app pede um motivo da lista. Se o motivo for "Outro", pede também uma explicação. O motivo fica gravado nos turnos (campo `excesso`: motivo, explicação, quem marcou e quando), e o calendário mostra o consumo da semana e os motivos. Os gestores recebem um push por `/api/limit-alert`, rota que refaz a soma da semana com os dados do banco antes de avisar. Quem marcou não recebe o próprio aviso.

## Variáveis de ambiente

Copie `.env.example` para `.env` no desenvolvimento local. As variáveis `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` são incluídas no frontend; use apenas a chave pública/anon com as políticas RLS habilitadas. `SUPABASE_URL` e `SUPABASE_ANON_KEY` são usadas pelas funções do servidor. Nunca configure uma chave `service_role` no navegador.

No Vercel, configure as variáveis `VITE_*` para o build e as credenciais privadas para as funções. Depois publique uma nova implantação. Para executar localmente também as funções serverless, configure o projeto e as variáveis locais e rode `vercel dev`; `npm run dev` serve apenas o frontend do Vite.

## Desenvolvimento

```bash
npm install
npm run dev
```

## Dados existentes

O banco Supabase começa vazio. Dados que estavam disponíveis apenas pelo armazenamento do ambiente Claude não são migrados automaticamente; importe-os para `tratto_documents` depois de autorizar o projeto e revisar os dados.

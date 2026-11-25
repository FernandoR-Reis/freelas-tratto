# Freelas Tratto

Aplicação estática para organizar escalas, freelas e pagamentos. O acesso aos dados exige login Google autorizado.

## Integrações

- **Supabase:** login, banco PostgreSQL, políticas RLS e atualizações em tempo real.
- **Gmail:** envio de e-mails por uma função server-side; o navegador nunca recebe o refresh token.
- **Tally:** leitura autenticada das respostas pela API oficial, sem expor a chave no navegador.

## Configuração do Supabase

1. Crie ou selecione um projeto Supabase e execute [`supabase/migrations/0001_tratto_integrations.sql`](./supabase/migrations/0001_tratto_integrations.sql) no SQL Editor.
2. Em **Authentication → Providers → Google**, habilite o provedor. Configure no Google Cloud OAuth o callback exibido pelo Supabase (`https://<project-ref>.supabase.co/auth/v1/callback`).
3. Em **Authentication → URL Configuration**, adicione `https://freelas-tratto.vercel.app` às URLs de redirecionamento.
4. Autorize apenas as contas da equipe, substituindo pelos endereços Google exatos:

   ```sql
   insert into public.tratto_allowed_users (email)
   values ('conta-autorizada@exemplo.com')
   on conflict (email) do nothing;
   ```

   Cada conta autorizada pode ler os mesmos dados da equipe. A tabela de autorização não é legível pelo navegador, e o banco nega acesso a contas não listadas.

## Configuração do Gmail

Crie credenciais OAuth no Google Cloud, habilite a Gmail API e gere um refresh token para a conta que enviará os e-mails, autorizando o escopo `https://www.googleapis.com/auth/gmail.send`. Use um cliente OAuth próprio ao gerar o refresh token. Configure as credenciais abaixo como variáveis **server-side** no Vercel:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GMAIL_REFRESH_TOKEN`
- `GMAIL_SENDER_EMAIL`

O endpoint escolhe os destinatários fixos do aplicativo de acordo com o tipo de mensagem; endereços não podem ser enviados livremente pelo navegador.

## Configuração do Tally

Crie uma API key no Tally e configure no Vercel:

- `TALLY_API_KEY` (secreta, apenas no servidor)
- `TALLY_FORM_ID` (opcional; padrão `rDaPoN`)

O refresh manual busca até cinco páginas de 500 respostas concluídas, a partir dos últimos 45 dias.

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

import { adminClient, appUrl, requirePost, requireSignedIn } from './_lib/auth.js';
import { isEmail } from './_lib/brevo.js';
import { cleanName } from './_lib/users.js';

// Creating companies. Data inside a company is protected by RLS; this endpoint only
// creates the company and makes its creator the admin.
//   signup: public form (company + name + e-mail). The person gets an e-mail to create
//           a password; the company exists from now on with them as admin.
//   create: an already signed-in person opens another company ("Nova empresa").

const SIGNUPS_PER_HOUR = 20;      // across the whole system, to blunt spam sign-ups
const COMPANIES_PER_PERSON = 10;

async function createCompany(admin, name, user, personName) {
  const { data: company, error } = await admin.from('tratto_companies')
    .insert({ name, created_by: user.id }).select('id, name').single();
  if (error) throw error;
  const { error: memberError } = await admin.from('tratto_members').insert({
    company_id: company.id, user_id: user.id, email: user.email, name: personName || null, role: 'admin'
  });
  if (memberError) {
    await admin.from('tratto_companies').delete().eq('id', company.id);
    throw memberError;
  }
  return company;
}

async function signup(req, res, admin) {
  const body = req.body || {};
  // Honeypot: a hidden field people never fill. Bots get a normal-looking answer.
  if (body.website) return res.status(200).json({ message: 'Confira seu e-mail para continuar.' });

  const company = cleanName(body.company, 80);
  const name = cleanName(body.name);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (company.length < 2) return res.status(400).json({ error: 'Informe o nome da empresa.' });
  if (name.length < 2) return res.status(400).json({ error: 'Informe seu nome.' });
  if (!isEmail(email)) return res.status(400).json({ error: 'Informe um e-mail válido.' });

  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await admin.from('tratto_companies').select('id', { count: 'exact', head: true }).gte('created_at', since);
  if (count >= SIGNUPS_PER_HOUR) {
    return res.status(429).json({ error: 'Muitos cadastros agora. Tente de novo em alguns minutos.' });
  }

  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { name, company, signup: true }, redirectTo: appUrl(req)
  });
  if (error) {
    if (error.code === 'email_exists' || /already been registered/i.test(error.message || '')) {
      return res.status(409).json({ error: 'Este e-mail já tem cadastro. Entre com sua senha e use "Nova empresa" no menu.' });
    }
    throw error;
  }
  try {
    await createCompany(admin, company, data.user, name);
  } catch (createError) {
    await admin.auth.admin.deleteUser(data.user.id);
    throw createError;
  }
  return res.status(200).json({ message: `Empresa cadastrada! Enviamos um e-mail para ${email} com o link para criar sua senha.` });
}

async function create(req, res, admin) {
  const session = await requireSignedIn(req, res);
  if (!session) return;
  const name = cleanName((req.body || {}).company, 80);
  if (name.length < 2) return res.status(400).json({ error: 'Informe o nome da empresa.' });
  const { count } = await admin.from('tratto_members').select('company_id', { count: 'exact', head: true })
    .eq('user_id', session.user.id).eq('role', 'admin');
  if (count >= COMPANIES_PER_PERSON) return res.status(400).json({ error: 'Limite de empresas atingido.' });
  const meta = session.user.user_metadata || {};
  const company = await createCompany(admin, name, session.user, meta.name || meta.full_name);
  return res.status(200).json({ company, message: `Empresa ${company.name} criada.` });
}

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  const admin = adminClient();
  if (!admin) return res.status(503).json({ error: 'O servidor não está configurado.' });
  const action = (req.body || {}).action;
  try {
    if (action === 'signup') return await signup(req, res, admin);
    if (action === 'create') return await create(req, res, admin);
    return res.status(400).json({ error: 'Ação inválida.' });
  } catch (error) {
    console.error('Company action failed:', action, error && (error.code || error.message));
    const rateLimited = error && (error.status === 429 || /rate limit/i.test(error.message || ''));
    return res.status(rateLimited ? 429 : 502).json({
      error: rateLimited ? 'Muitos e-mails enviados em pouco tempo. Tente de novo em alguns minutos.' : 'Não foi possível concluir. Tente de novo.'
    });
  }
}

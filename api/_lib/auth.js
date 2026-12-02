import { createClient } from '@supabase/supabase-js';

const NO_SESSION = { auth: { autoRefreshToken: false, persistSession: false } };

function bearerToken(req) {
  const authorization = req.headers.authorization || '';
  return authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
}

/** Public base URL of the app, used in links sent by e-mail. */
export function appUrl(req) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, '');
  return `https://${req.headers['x-forwarded-host'] || req.headers.host}`;
}

/** Supabase client with the service-role key. Server-only: bypasses RLS. */
export function adminClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, NO_SESSION);
}

/**
 * Validates the caller's Supabase session. Responds with an error and returns
 * null when it is missing or invalid; otherwise returns { user, client, token }.
 */
export async function requireSignedIn(req, res) {
  const token = bearerToken(req);
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;

  if (!token) {
    res.status(401).json({ error: 'Entre novamente para continuar.' });
    return null;
  }
  if (!url || !anonKey) {
    res.status(503).json({ error: 'A integração com o banco não está configurada.' });
    return null;
  }

  const client = createClient(url, anonKey, {
    ...NO_SESSION,
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
  const { data: { user }, error } = await client.auth.getUser(token);
  if (error || !user) {
    res.status(401).json({ error: 'Sua sessão expirou. Entre novamente.' });
    return null;
  }
  return { user, client, token };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCompanyId = value => typeof value === 'string' && UUID.test(value);

/**
 * Requires a signed-in caller who belongs to `companyId` (from the request body).
 * Every company-scoped endpoint goes through here, so one company can never act
 * on another's data. Returns { user, admin, role, companyId } or null after responding.
 */
export async function requireMember(req, res, { adminOnly = false } = {}) {
  const session = await requireSignedIn(req, res);
  if (!session) return null;

  const companyId = req.body && req.body.companyId;
  if (!isCompanyId(companyId)) {
    res.status(400).json({ error: 'Empresa não informada.' });
    return null;
  }
  const admin = adminClient();
  if (!admin) {
    res.status(503).json({ error: 'O servidor não está configurado.' });
    return null;
  }
  const { data: membership, error } = await admin.from('tratto_members')
    .select('role').eq('company_id', companyId).eq('user_id', session.user.id).maybeSingle();
  if (error) {
    console.error('Membership check failed:', error.message);
    res.status(503).json({ error: 'Não foi possível validar o acesso.' });
    return null;
  }
  if (!membership) {
    res.status(403).json({ error: 'Você não tem acesso a esta empresa.' });
    return null;
  }
  if (adminOnly && membership.role !== 'admin') {
    res.status(403).json({ error: 'Só o administrador da empresa pode fazer isso.' });
    return null;
  }
  return { user: session.user, admin, role: membership.role, companyId };
}

export function requirePost(req, res) {
  if (req.method === 'POST') return true;
  res.setHeader('Allow', 'POST');
  res.status(405).json({ error: 'Método não permitido.' });
  return false;
}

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

/** Like requireSignedIn, but also requires the account to be approved. */
export async function requireTrattoUser(req, res) {
  const session = await requireSignedIn(req, res);
  if (!session) return null;

  const { data: allowed, error: accessError } = await session.client.rpc('is_tratto_allowed');
  if (accessError) {
    console.error('Tratto access check failed:', accessError.message);
    res.status(503).json({ error: 'Não foi possível validar o acesso.' });
    return null;
  }
  if (!allowed) {
    res.status(403).json({ error: 'Esta conta não está autorizada.' });
    return null;
  }
  return session.user;
}

export function requirePost(req, res) {
  if (req.method === 'POST') return true;
  res.setHeader('Allow', 'POST');
  res.status(405).json({ error: 'Método não permitido.' });
  return false;
}

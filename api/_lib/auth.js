import { createClient } from '@supabase/supabase-js';

export async function requireTrattoUser(req, res) {
  const authorization = req.headers.authorization || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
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
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
  const { data: { user }, error } = await client.auth.getUser(token);

  if (error || !user) {
    res.status(401).json({ error: 'Sua sessão expirou. Entre novamente.' });
    return null;
  }

  const { data: allowed, error: accessError } = await client.rpc('is_tratto_allowed');
  if (accessError) {
    console.error('Tratto access check failed:', accessError.message);
    res.status(503).json({ error: 'Não foi possível validar o acesso.' });
    return null;
  }
  if (!allowed) {
    res.status(403).json({ error: 'Esta conta não está autorizada.' });
    return null;
  }

  return user;
}

export function requirePost(req, res) {
  if (req.method === 'POST') return true;
  res.setHeader('Allow', 'POST');
  res.status(405).json({ error: 'Método não permitido.' });
  return false;
}

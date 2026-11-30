import { randomUUID } from 'node:crypto';
import { adminClient, appUrl, requirePost, requireTrattoUser } from './_lib/auth.js';
import { isEmail } from './_lib/brevo.js';

function cleanName(value) {
  return typeof value === 'string' ? value.replace(/[\r\n<>]/g, ' ').trim().slice(0, 120) : '';
}

async function listAuthUsers(admin) {
  const users = [];
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    users.push(...data.users);
    if (data.users.length < 200) break;
  }
  return users;
}

async function listMembers(admin) {
  const [{ data: rows, error }, users] = await Promise.all([
    admin.from('tratto_access_requests').select('user_id, email, name, status, role').eq('status', 'approved'),
    listAuthUsers(admin)
  ]);
  if (error) throw error;
  const byId = new Map(users.map(u => [u.id, u]));
  return rows
    .map(row => {
      const user = byId.get(row.user_id);
      return {
        userId: row.user_id,
        email: row.email,
        name: row.name || '',
        role: row.role,
        // An invited account has no sign-in until the password is created.
        state: user && user.last_sign_in_at ? 'active' : 'invited'
      };
    })
    .sort((a, b) => (a.role === b.role ? a.email.localeCompare(b.email) : a.role === 'admin' ? -1 : 1));
}

async function grantAccess(admin, user, name) {
  const { error } = await admin.from('tratto_access_requests').upsert({
    user_id: user.id,
    email: user.email,
    name: name || null,
    status: 'approved',
    role: 'member',
    token: randomUUID(),
    decided_at: new Date().toISOString()
  }, { onConflict: 'user_id', ignoreDuplicates: false });
  if (error) throw error;
}

async function invite(admin, req, email, name) {
  const redirectTo = appUrl(req);
  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, { data: { name }, redirectTo });
  if (!error) {
    await grantAccess(admin, data.user, name);
    return { message: `Convite enviado para ${email}.` };
  }
  if (error.code !== 'email_exists' && !/already been registered/i.test(error.message || '')) throw error;

  // The account already exists (e.g. an earlier Google sign-in): grant access and
  // let the person set a password through the recovery e-mail.
  const existing = (await listAuthUsers(admin)).find(u => (u.email || '').toLowerCase() === email);
  if (!existing) throw error;
  const { data: current } = await admin.from('tratto_access_requests')
    .select('role').eq('user_id', existing.id).maybeSingle();
  if (!current || current.role !== 'admin') await grantAccess(admin, existing, name || existing.user_metadata?.name);
  else await admin.from('tratto_access_requests').update({ status: 'approved' }).eq('user_id', existing.id);
  const { error: resetError } = await admin.auth.resetPasswordForEmail(email, { redirectTo });
  if (resetError) throw resetError;
  return { message: `${email} já tinha conta: acesso liberado e e-mail para criar a senha enviado.` };
}

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  const user = await requireTrattoUser(req, res);
  if (!user) return;

  const admin = adminClient();
  if (!admin) return res.status(503).json({ error: 'A gestão da equipe não está configurada.' });

  const { data: me, error: meError } = await admin.from('tratto_access_requests')
    .select('role').eq('user_id', user.id).maybeSingle();
  if (meError) return res.status(503).json({ error: 'Não foi possível validar o acesso.' });
  if (!me || me.role !== 'admin') return res.status(403).json({ error: 'Só o administrador pode gerenciar a equipe.' });

  const { action, email: rawEmail, name: rawName, userId } = req.body || {};
  try {
    if (action === 'list') {
      return res.status(200).json({ members: await listMembers(admin) });
    }

    if (action === 'invite' || action === 'resend') {
      let email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
      let name = cleanName(rawName);
      if (action === 'resend') {
        const { data: row } = await admin.from('tratto_access_requests')
          .select('email, name').eq('user_id', userId).eq('status', 'approved').maybeSingle();
        if (!row) return res.status(404).json({ error: 'Pessoa não encontrada.' });
        email = row.email; name = row.name || '';
      }
      if (!isEmail(email)) return res.status(400).json({ error: 'Informe um e-mail válido.' });
      const result = await invite(admin, req, email, name);
      return res.status(200).json({ ...result, members: await listMembers(admin) });
    }

    if (action === 'remove') {
      if (typeof userId !== 'string' || !userId) return res.status(400).json({ error: 'Pessoa inválida.' });
      if (userId === user.id) return res.status(400).json({ error: 'Você não pode remover a si mesmo.' });
      const { data: row } = await admin.from('tratto_access_requests')
        .select('role').eq('user_id', userId).maybeSingle();
      if (row && row.role === 'admin') return res.status(400).json({ error: 'Não é possível remover um administrador.' });
      // Deleting the account cascades to its access row and ends its sessions.
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) throw error;
      return res.status(200).json({ message: 'Acesso removido.', members: await listMembers(admin) });
    }

    return res.status(400).json({ error: 'Ação inválida.' });
  } catch (error) {
    console.error('Team action failed:', action, error && (error.code || error.message));
    const rateLimited = error && (error.status === 429 || /rate limit/i.test(error.message || ''));
    return res.status(rateLimited ? 429 : 502).json({
      error: rateLimited
        ? 'Muitos e-mails enviados em pouco tempo. Tente de novo em alguns minutos.'
        : 'Não foi possível concluir a ação. Tente de novo.'
    });
  }
}

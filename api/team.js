import { appUrl, requireMember, requirePost } from './_lib/auth.js';
import { isEmail } from './_lib/brevo.js';
import { cleanName, findUserByEmail, listAuthUsers } from './_lib/users.js';

// Team management for ONE company (body.companyId), admins only. Every query below
// is filtered by that company id, so an admin never sees or touches another company.

async function listMembers(admin, companyId) {
  const [{ data: rows, error }, users] = await Promise.all([
    admin.from('tratto_members').select('user_id, email, name, role').eq('company_id', companyId),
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

const ROLES = ['admin', 'member'];

async function addMember(admin, companyId, user, name, role) {
  const { error } = await admin.from('tratto_members').upsert({
    company_id: companyId,
    user_id: user.id,
    email: user.email,
    name: name || null,
    role: role === 'admin' ? 'admin' : 'member'
  }, { onConflict: 'company_id,user_id', ignoreDuplicates: true });
  if (error) throw error;
}

async function invite(admin, req, companyId, companyName, email, name, role) {
  const redirectTo = appUrl(req);
  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { name, company: companyName }, redirectTo
  });
  if (!error) {
    await addMember(admin, companyId, data.user, name, role);
    return { message: `Convite enviado para ${email}.` };
  }
  if (error.code !== 'email_exists' && !/already been registered/i.test(error.message || '')) throw error;

  // The person already has an account (maybe in another company): just add them here.
  const existing = await findUserByEmail(admin, email);
  if (!existing) throw error;
  await addMember(admin, companyId, existing, name || existing.user_metadata?.name, role);
  if (!existing.last_sign_in_at) {
    const { error: resetError } = await admin.auth.resetPasswordForEmail(email, { redirectTo });
    if (resetError) throw resetError;
    return { message: `${email} já tinha conta: acesso liberado e e-mail para criar a senha enviado.` };
  }
  return { message: `${email} já usa o Freelas: agora também tem acesso a esta empresa.` };
}

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  const member = await requireMember(req, res, { adminOnly: true });
  if (!member) return;
  const { admin, companyId, user } = member;

  const { action, email: rawEmail, name: rawName, userId, role } = req.body || {};
  try {
    if (action === 'list') {
      return res.status(200).json({ members: await listMembers(admin, companyId) });
    }

    if (action === 'invite' || action === 'resend') {
      let email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
      let name = cleanName(rawName);
      let inviteRole = role === 'admin' ? 'admin' : 'member';
      if (action === 'resend') {
        const { data: row } = await admin.from('tratto_members')
          .select('email, name').eq('company_id', companyId).eq('user_id', userId).maybeSingle();
        if (!row) return res.status(404).json({ error: 'Pessoa não encontrada.' });
        email = row.email; name = row.name || ''; inviteRole = undefined;
      }
      if (!isEmail(email)) return res.status(400).json({ error: 'Informe um e-mail válido.' });
      const { data: company } = await admin.from('tratto_companies').select('name').eq('id', companyId).maybeSingle();
      const result = await invite(admin, req, companyId, company ? company.name : '', email, name, inviteRole);
      return res.status(200).json({ ...result, members: await listMembers(admin, companyId) });
    }

    if (action === 'role') {
      if (typeof userId !== 'string' || !userId) return res.status(400).json({ error: 'Pessoa inválida.' });
      if (!ROLES.includes(role)) return res.status(400).json({ error: 'Permissão inválida.' });
      // Changing your own role could leave the company without an admin.
      if (userId === user.id) return res.status(400).json({ error: 'Você não pode alterar a sua própria permissão.' });
      const { data: rows, error } = await admin.from('tratto_members')
        .update({ role }).eq('company_id', companyId).eq('user_id', userId).select('email');
      if (error) throw error;
      if (!rows || !rows.length) return res.status(404).json({ error: 'Pessoa não encontrada.' });
      const label = role === 'admin' ? 'agora é administrador' : 'agora é membro';
      return res.status(200).json({ message: `${rows[0].email} ${label}.`, members: await listMembers(admin, companyId) });
    }

    if (action === 'remove') {
      if (typeof userId !== 'string' || !userId) return res.status(400).json({ error: 'Pessoa inválida.' });
      if (userId === user.id) return res.status(400).json({ error: 'Você não pode remover a si mesmo.' });
      const { data: row } = await admin.from('tratto_members')
        .select('role').eq('company_id', companyId).eq('user_id', userId).maybeSingle();
      if (!row) return res.status(404).json({ error: 'Pessoa não encontrada.' });
      if (row.role === 'admin') return res.status(400).json({ error: 'Mude a pessoa para Membro antes de remover.' });
      const { error } = await admin.from('tratto_members').delete().eq('company_id', companyId).eq('user_id', userId);
      if (error) throw error;
      // Only delete the login when the person no longer belongs to any company.
      const { count } = await admin.from('tratto_members').select('user_id', { count: 'exact', head: true }).eq('user_id', userId);
      if (count === 0) {
        const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
        if (deleteError) console.error('Could not delete orphan account:', deleteError.message);
      }
      return res.status(200).json({ message: 'Acesso removido.', members: await listMembers(admin, companyId) });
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

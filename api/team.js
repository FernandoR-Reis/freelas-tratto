import { appUrl, isCompanyId, requireMember, requirePost } from './_lib/auth.js';
import { isEmail } from './_lib/brevo.js';
import { cleanName, findUserByEmail, listAuthUsers } from './_lib/users.js';

// Team management for ONE company (body.companyId), admins only. Every query below is
// filtered by that company id, or by the companies where the caller is also an admin
// (for granting access to several companies at once). Nothing else is ever exposed.

const ROLES = ['admin', 'member'];

/** Companies (id, name) where `userId` is an admin. */
async function adminCompaniesOf(admin, userId) {
  const { data: rows, error } = await admin.from('tratto_members')
    .select('company_id').eq('user_id', userId).eq('role', 'admin');
  if (error) throw error;
  const ids = rows.map(r => r.company_id);
  if (!ids.length) return [];
  const { data: companies, error: coError } = await admin.from('tratto_companies').select('id, name').in('id', ids);
  if (coError) throw coError;
  return companies.sort((a, b) => a.name.localeCompare(b.name));
}

async function listTeam(admin, companyId, callerId) {
  const [{ data: rows, error }, users, companies] = await Promise.all([
    admin.from('tratto_members').select('user_id, email, name, role').eq('company_id', companyId),
    listAuthUsers(admin),
    adminCompaniesOf(admin, callerId)
  ]);
  if (error) throw error;
  // Which of the caller's admin companies each person can access (never other companies).
  const access = new Map();
  if (rows.length && companies.length) {
    const { data: links, error: linkError } = await admin.from('tratto_members')
      .select('user_id, company_id')
      .in('user_id', rows.map(r => r.user_id))
      .in('company_id', companies.map(c => c.id));
    if (linkError) throw linkError;
    for (const link of links) {
      if (!access.has(link.user_id)) access.set(link.user_id, []);
      access.get(link.user_id).push(link.company_id);
    }
  }
  const byId = new Map(users.map(u => [u.id, u]));
  const members = rows
    .map(row => {
      const user = byId.get(row.user_id);
      return {
        userId: row.user_id,
        email: row.email,
        name: row.name || '',
        role: row.role,
        companyIds: access.get(row.user_id) || [companyId],
        // An invited account has no sign-in until the password is created.
        state: user && user.last_sign_in_at ? 'active' : 'invited'
      };
    })
    .sort((a, b) => (a.role === b.role ? a.email.localeCompare(b.email) : a.role === 'admin' ? -1 : 1));
  return { members, companies };
}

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
    return { user: data.user, message: `Convite enviado para ${email}.` };
  }
  if (error.code !== 'email_exists' && !/already been registered/i.test(error.message || '')) throw error;

  // The person already has an account (maybe in another company): just add them here.
  const existing = await findUserByEmail(admin, email);
  if (!existing) throw error;
  await addMember(admin, companyId, existing, name || existing.user_metadata?.name, role);
  if (!existing.last_sign_in_at) {
    const { error: resetError } = await admin.auth.resetPasswordForEmail(email, { redirectTo });
    if (resetError) throw resetError;
    return { user: existing, message: `${email} já tinha conta: acesso liberado e e-mail para criar a senha enviado.` };
  }
  return { user: existing, message: `${email} já usa o Freelas: acesso liberado, sem precisar de e-mail.` };
}

/** Validates a list of extra company ids against the caller's admin companies. */
function pickCompanies(raw, allowed) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 50 || !raw.every(isCompanyId)) return null;
  const ids = [...new Set(raw)];
  return ids.every(id => allowed.has(id)) ? ids : null;
}

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  const member = await requireMember(req, res, { adminOnly: true });
  if (!member) return;
  const { admin, companyId, user } = member;

  const { action, email: rawEmail, name: rawName, userId, role, companyIds: rawCompanyIds } = req.body || {};
  try {
    if (action === 'list') {
      return res.status(200).json(await listTeam(admin, companyId, user.id));
    }

    if (action === 'invite' || action === 'resend') {
      let email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
      let name = cleanName(rawName);
      let inviteRole = role === 'admin' ? 'admin' : 'member';
      let extra = [];
      if (action === 'resend') {
        const { data: row } = await admin.from('tratto_members')
          .select('email, name').eq('company_id', companyId).eq('user_id', userId).maybeSingle();
        if (!row) return res.status(404).json({ error: 'Pessoa não encontrada.' });
        email = row.email; name = row.name || ''; inviteRole = undefined;
      } else {
        const allowed = new Set((await adminCompaniesOf(admin, user.id)).map(c => c.id));
        extra = pickCompanies(rawCompanyIds, allowed);
        if (!extra) return res.status(403).json({ error: 'Você só pode liberar empresas em que é administrador.' });
      }
      if (!isEmail(email)) return res.status(400).json({ error: 'Informe um e-mail válido.' });
      const { data: company } = await admin.from('tratto_companies').select('name').eq('id', companyId).maybeSingle();
      const result = await invite(admin, req, companyId, company ? company.name : '', email, name, inviteRole);
      for (const id of extra) {
        if (id !== companyId) await addMember(admin, id, result.user, name || result.user.user_metadata?.name, inviteRole);
      }
      return res.status(200).json({ message: result.message, ...(await listTeam(admin, companyId, user.id)) });
    }

    if (action === 'access') {
      // Choose which of the caller's admin companies this person can open. No e-mail needed.
      if (typeof userId !== 'string' || !userId) return res.status(400).json({ error: 'Pessoa inválida.' });
      if (userId === user.id) return res.status(400).json({ error: 'Você não pode alterar o seu próprio acesso.' });
      const { data: row } = await admin.from('tratto_members')
        .select('email, name').eq('company_id', companyId).eq('user_id', userId).maybeSingle();
      if (!row) return res.status(404).json({ error: 'Pessoa não encontrada.' });
      const companies = await adminCompaniesOf(admin, user.id);
      const allowed = new Set(companies.map(c => c.id));
      const wanted = pickCompanies(rawCompanyIds, allowed);
      if (!wanted) return res.status(403).json({ error: 'Você só pode liberar empresas em que é administrador.' });
      if (!wanted.length) {
        return res.status(400).json({ error: 'Marque pelo menos uma empresa. Para tirar todo o acesso, use Remover.' });
      }
      const { data: current, error } = await admin.from('tratto_members')
        .select('company_id, role').eq('user_id', userId).in('company_id', [...allowed]);
      if (error) throw error;
      const has = new Map(current.map(m => [m.company_id, m.role]));
      const toRemove = [...has.keys()].filter(id => !wanted.includes(id));
      if (toRemove.some(id => has.get(id) === 'admin')) {
        return res.status(400).json({ error: 'A pessoa é administradora em uma das empresas desmarcadas. Mude para Membro lá antes.' });
      }
      const toAdd = wanted.filter(id => !has.has(id));
      if (toAdd.length) {
        const { error: addError } = await admin.from('tratto_members').insert(toAdd.map(id => ({
          company_id: id, user_id: userId, email: row.email, name: row.name, role: 'member'
        })));
        if (addError) throw addError;
      }
      if (toRemove.length) {
        const { error: delError } = await admin.from('tratto_members').delete().eq('user_id', userId).in('company_id', toRemove);
        if (delError) throw delError;
      }
      const message = toAdd.length || toRemove.length ? `Acesso de ${row.email} atualizado.` : 'Nada mudou.';
      return res.status(200).json({ message, ...(await listTeam(admin, companyId, user.id)) });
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
      return res.status(200).json({ message: `${rows[0].email} ${label}.`, ...(await listTeam(admin, companyId, user.id)) });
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
      return res.status(200).json({ message: 'Acesso removido.', ...(await listTeam(admin, companyId, user.id)) });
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

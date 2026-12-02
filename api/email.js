import { requireMember, requirePost } from './_lib/auth.js';
import { EmailError, isEmail, sendEmail } from './_lib/brevo.js';

// Recipients are never taken from the request: they come from the caller's company settings.
const FIELDS = {
  payment: ['paymentTo', 'paymentCc'],
  analysis: ['analysisTo', 'analysisCc']
};
const list = value => (Array.isArray(value) ? value : []).filter(isEmail);

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  const member = await requireMember(req, res);
  if (!member) return;

  const { kind, subject, text, html } = req.body || {};
  if (!FIELDS[kind] || typeof subject !== 'string' || !subject.trim() ||
      /[\r\n]/.test(subject) || subject.length > 300 ||
      typeof text !== 'string' || !text.trim() ||
      typeof html !== 'string' || !html.trim() ||
      text.length > 250_000 || html.length > 500_000) {
    return res.status(400).json({ error: 'Conteúdo do e-mail inválido.' });
  }

  const { data: company, error } = await member.admin.from('tratto_companies')
    .select('settings').eq('id', member.companyId).maybeSingle();
  if (error || !company) return res.status(503).json({ error: 'Não foi possível ler as configurações da empresa.' });
  const [toKey, ccKey] = FIELDS[kind];
  const to = list(company.settings[toKey]), cc = list(company.settings[ccKey]);
  if (!to.length) {
    return res.status(400).json({ error: 'Cadastre os destinatários deste e-mail em Empresa (menu lateral).' });
  }

  try {
    await sendEmail({ to, cc, subject: subject.trim(), text, html });
    return res.status(200).json({ ok: true });
  } catch (err) {
    const status = err instanceof EmailError ? err.status : 502;
    return res.status(status).json({ error: err.message || 'Não foi possível enviar o e-mail.' });
  }
}

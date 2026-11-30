import { requirePost, requireTrattoUser } from './_lib/auth.js';
import { EmailError, sendEmail } from './_lib/brevo.js';

const RECIPIENTS = {
  payment: {
    to: ['tatiana.feltran@ativosassessoria.com'],
    cc: ['joao.zippy@gmail.com', 'fernando.zippy4@gmail.com', 'pedrot.zippy@gmail.com']
  },
  analysis: {
    to: ['fernando.zippy4@gmail.com', 'joao.zippy@gmail.com'],
    cc: ['pedrot.zippy@gmail.com']
  }
};

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  if (!await requireTrattoUser(req, res)) return;

  const { kind, subject, text, html } = req.body || {};
  const recipients = RECIPIENTS[kind];
  if (!recipients || typeof subject !== 'string' || !subject.trim() ||
      /[\r\n]/.test(subject) || subject.length > 300 ||
      typeof text !== 'string' || !text.trim() ||
      typeof html !== 'string' || !html.trim() ||
      text.length > 250_000 || html.length > 500_000) {
    return res.status(400).json({ error: 'Conteúdo do e-mail inválido.' });
  }

  try {
    await sendEmail({ ...recipients, subject: subject.trim(), text, html });
    return res.status(200).json({ ok: true });
  } catch (error) {
    const status = error instanceof EmailError ? error.status : 502;
    return res.status(status).json({ error: error.message || 'Não foi possível enviar o e-mail.' });
  }
}

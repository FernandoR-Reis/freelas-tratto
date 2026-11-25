import { randomUUID } from 'node:crypto';
import { requirePost, requireTrattoUser } from './_lib/auth.js';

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

function base64Lines(value) {
  return Buffer.from(value, 'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n') || '';
}

function createRawEmail({ from, to, cc, subject, text, html }) {
  const boundary = `tratto-${randomUUID()}`;
  const encodedSubject = Buffer.from(subject, 'utf8').toString('base64');
  const parts = [
    `From: Freelas Tratto <${from}>`,
    `To: ${to.join(', ')}`,
    `Cc: ${cc.join(', ')}`,
    `Subject: =?UTF-8?B?${encodedSubject}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(html),
    `--${boundary}--`,
    ''
  ];
  return Buffer.from(parts.join('\r\n'), 'utf8').toString('base64url');
}

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  if (!await requireTrattoUser(req, res)) return;

  const credentials = [
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GMAIL_REFRESH_TOKEN,
    process.env.GMAIL_SENDER_EMAIL
  ];
  if (credentials.some(value => !value)) {
    return res.status(503).json({ error: 'A integração de e-mail ainda não está configurada.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.GMAIL_SENDER_EMAIL) ||
      /[\r\n]/.test(process.env.GMAIL_SENDER_EMAIL)) {
    return res.status(503).json({ error: 'O endereço remetente do Gmail não está configurado corretamente.' });
  }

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
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        refresh_token: process.env.GMAIL_REFRESH_TOKEN,
        grant_type: 'refresh_token'
      })
    });
    if (!tokenResponse.ok) {
      console.error('Google token refresh failed with status:', tokenResponse.status);
      return res.status(502).json({ error: 'Não foi possível autenticar o Gmail.' });
    }
    const { access_token: accessToken } = await tokenResponse.json();
    const gmailResponse = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        raw: createRawEmail({
          from: process.env.GMAIL_SENDER_EMAIL,
          ...recipients,
          subject: subject.trim(),
          text,
          html
        })
      })
    });
    if (!gmailResponse.ok) {
      console.error('Gmail API returned status:', gmailResponse.status);
      return res.status(502).json({ error: 'O Gmail recusou o envio do e-mail.' });
    }
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('Gmail send failed:', error);
    return res.status(502).json({ error: 'Não foi possível conectar ao Gmail.' });
  }
}

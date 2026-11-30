const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class EmailError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

export function isEmail(value) {
  return typeof value === 'string' && EMAIL_RE.test(value) && !/[\r\n]/.test(value);
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

/** Sends a transactional e-mail through Brevo. Throws EmailError on failure. */
export async function sendEmail({ to, cc = [], subject, text, html }) {
  const apiKey = process.env.BREVO_API_KEY;
  const sender = process.env.EMAIL_FROM;
  const senderName = process.env.EMAIL_FROM_NAME || 'Freelas Tratto';
  if (!apiKey || !sender) throw new EmailError('A integração de e-mail ainda não está configurada.', 503);
  if (!isEmail(sender)) throw new EmailError('O remetente do e-mail não está configurado corretamente.', 503);

  let response;
  try {
    response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: sender, name: senderName },
        replyTo: { email: sender, name: senderName },
        to: to.map(email => ({ email })),
        ...(cc.length ? { cc: cc.map(email => ({ email })) } : {}),
        subject,
        textContent: text,
        htmlContent: html
      })
    });
  } catch (error) {
    console.error('Brevo request failed:', error && error.message);
    throw new EmailError('Não foi possível conectar ao serviço de e-mail.');
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    console.error('Brevo API returned status:', response.status, detail.code || '', detail.message || '');
    throw new EmailError(response.status === 401
      ? 'A chave do Brevo é inválida.'
      : /sender/i.test(detail.message || '')
        ? 'O remetente ainda não foi validado no Brevo.'
        : 'O Brevo recusou o envio do e-mail.');
  }
}

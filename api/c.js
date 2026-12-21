import { adminClient } from './_lib/auth.js';

const TALLY_PREFIX = 'https://tally.so/r/';

function notFound(res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(404).send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Link não encontrado</title><p style="font-family:system-ui;padding:24px">Este link de confirmação não existe ou expirou. ' +
    'Fale com a Equipe Tratto.</p>');
}

// GET /c/<code> → redirects to the Tally confirmation form saved for that code.
export default async function handler(req, res) {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  if (!/^[a-z0-9]{6,16}$/.test(code)) return notFound(res);

  const admin = adminClient();
  if (!admin) return res.status(503).send('Serviço indisponível.');

  const { data, error } = await admin.from('tratto_documents')
    .select('data').eq('collection', 'links').eq('id', code).maybeSingle();
  if (error) {
    console.error('Short link lookup failed:', error.code || error.message);
    return res.status(503).send('Serviço indisponível. Tente de novo.');
  }
  // links novos: página de confirmação própria
  if (data && data.data && data.data.tipo === 'confirmar') {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Location', '/confirmar/' + code);
    return res.status(302).end();
  }
  const url = data && data.data && data.data.url;
  // Only ever redirect to the Tally form, never to an arbitrary address.
  if (typeof url !== 'string' || !url.startsWith(TALLY_PREFIX)) return notFound(res);

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Location', url);
  return res.status(302).end();
}

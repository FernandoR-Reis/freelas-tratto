import { requirePost, requireTrattoUser } from './_lib/auth.js';

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  if (!await requireTrattoUser(req, res)) return;

  const apiKey = process.env.TALLY_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'A integração com o Tally não está configurada.' });

  const { startDate, page = 1 } = req.body || {};
  if (typeof startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
      !Number.isInteger(page) || page < 1 || page > 5) {
    return res.status(400).json({ error: 'Período ou página inválidos.' });
  }

  const formId = process.env.TALLY_FORM_ID || 'rDaPoN';
  const params = new URLSearchParams({
    limit: '500',
    page: String(page),
    filter: 'completed',
    startDate: `${startDate}T00:00:00.000Z`
  });

  try {
    const response = await fetch(`https://api.tally.so/forms/${encodeURIComponent(formId)}/submissions?${params}`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
    });
    if (!response.ok) {
      console.error('Tally API returned status:', response.status);
      return res.status(502).json({ error: 'O Tally não conseguiu retornar as respostas.' });
    }
    return res.status(200).json(await response.json());
  } catch (error) {
    console.error('Tally request failed:', error);
    return res.status(502).json({ error: 'Não foi possível conectar ao Tally.' });
  }
}

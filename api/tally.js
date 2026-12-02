import { requireMember, requirePost } from './_lib/auth.js';

// All companies share one Tally form. Each confirmation link carries the shift ids
// (hidden fields e1..e7), and shift ids are unique across companies, so a submission
// belongs to the company that owns those shifts. Everything else is dropped here,
// on the server, before it reaches the browser.
function shiftIdsOf(submission) {
  const ids = [];
  const collect = obj => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const [key, value] of Object.entries(obj)) {
      if (/^e[1-7]$/.test(key) && typeof value === 'string' && value) ids.push(value);
    }
  };
  (submission.responses || []).forEach(r => collect(r && r.answer));
  collect(submission.hiddenFields);
  return ids;
}

async function companyShiftIds(admin, companyId) {
  const ids = new Set();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from('tratto_documents').select('id')
      .eq('company_id', companyId).eq('collection', 'escalas').range(from, from + 999);
    if (error) throw error;
    data.forEach(row => ids.add(row.id));
    if (data.length < 1000) return ids;
  }
}

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  const member = await requireMember(req, res);
  if (!member) return;

  const apiKey = process.env.TALLY_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'A integração com o Tally não está configurada.' });

  const { startDate, page = 1 } = req.body || {};
  if (typeof startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
      !Number.isInteger(page) || page < 1 || page > 5) {
    return res.status(400).json({ error: 'Período ou página inválidos.' });
  }

  const formId = process.env.TALLY_FORM_ID || 'o9Ga4M';
  const params = new URLSearchParams({
    limit: '500',
    page: String(page),
    filter: 'completed',
    startDate: `${startDate}T00:00:00.000Z`
  });

  try {
    const [response, ownShifts] = await Promise.all([
      fetch(`https://api.tally.so/forms/${encodeURIComponent(formId)}/submissions?${params}`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
      }),
      companyShiftIds(member.admin, member.companyId)
    ]);
    if (!response.ok) {
      console.error('Tally API returned status:', response.status);
      return res.status(502).json({ error: 'O Tally não conseguiu retornar as respostas.' });
    }
    const body = await response.json();
    const submissions = (body.submissions || []).filter(sub => shiftIdsOf(sub).some(id => ownShifts.has(id)));
    return res.status(200).json({
      questions: body.questions || [],
      submissions,
      hasMore: !!body.hasMore,
      page: body.page
    });
  } catch (error) {
    console.error('Tally request failed:', error && error.message);
    return res.status(502).json({ error: 'Não foi possível conectar ao Tally.' });
  }
}

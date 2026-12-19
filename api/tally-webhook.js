import crypto from 'node:crypto';
import { adminClient } from './_lib/auth.js';
import { notifyCompany, shiftUrl } from './_lib/push.js';
import { answerApplies, answersOf, describeShift, shiftStart, shortName, slotMap } from './_lib/shifts.js';

// POST /api/tally-webhook: Tally calls this on every completed submission of the
// confirmation form. We use only the submission id from the payload and read the
// submission back from the Tally API, so the data we act on always comes from Tally.
// The answer is written into the shift right away (even with the app closed) and
// the company's managers get a push notification.

async function rawBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  const chunks = [];
  try {
    for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  } catch { /* stream already consumed by the runtime */ }
  return chunks.length ? Buffer.concat(chunks).toString('utf8') : null;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Tally signs the JSON payload with HMAC-SHA256 (base64) in the Tally-Signature header. */
export function validSignature(secret, signature, raw, parsed) {
  if (!secret || typeof signature !== 'string' || !signature) return false;
  const sign = text => crypto.createHmac('sha256', secret).update(text).digest('base64');
  return (raw != null && safeEqual(signature, sign(raw))) ||
    (parsed != null && safeEqual(signature, sign(JSON.stringify(parsed))));
}

async function fetchSubmission(formId, submissionId, createdAt) {
  const since = new Date(new Date(createdAt || Date.now()).getTime() - 10 * 60_000);
  const params = new URLSearchParams({ limit: '100', filter: 'completed', startDate: since.toISOString() });
  const response = await fetch(`https://api.tally.so/forms/${encodeURIComponent(formId)}/submissions?${params}`, {
    headers: { Authorization: `Bearer ${process.env.TALLY_API_KEY}`, Accept: 'application/json' }
  });
  if (!response.ok) throw new Error(`Tally API returned ${response.status}`);
  const body = await response.json();
  const submission = (body.submissions || []).find(s => s.id === submissionId);
  return submission ? { submission, slots: slotMap(body.questions) } : null;
}

const LABEL = { sim: 'confirmou', nao: 'avisou que não vai' };

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Método não permitido.' });
  }
  const secret = process.env.TALLY_WEBHOOK_SECRET;
  if (!secret || !process.env.TALLY_API_KEY) return res.status(503).json({ error: 'Webhook não configurado.' });

  const raw = await rawBody(req);
  let payload = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : null;
  if (!payload && raw) { try { payload = JSON.parse(raw); } catch { payload = null; } }
  if (!validSignature(secret, req.headers['tally-signature'], raw, payload)) {
    return res.status(401).json({ error: 'Assinatura inválida.' });
  }
  if (!payload || payload.eventType !== 'FORM_RESPONSE') return res.status(200).json({ ignored: true });

  const data = payload.data || {};
  const formId = process.env.TALLY_FORM_ID || 'o9Ga4M';
  const submissionId = typeof data.submissionId === 'string' ? data.submissionId : data.responseId;
  if (data.formId !== formId || typeof submissionId !== 'string' || !/^[A-Za-z0-9]{3,32}$/.test(submissionId)) {
    return res.status(200).json({ ignored: true });
  }

  const admin = adminClient();
  if (!admin) return res.status(503).json({ error: 'O servidor não está configurado.' });

  try {
    const found = await fetchSubmission(formId, submissionId, data.createdAt);
    // Not visible in the API yet: a non-2xx makes Tally retry later.
    if (!found) return res.status(503).json({ error: 'Resposta ainda não disponível.' });
    const answers = answersOf(found.submission, found.slots);
    if (!answers.length) return res.status(200).json({ ignored: true });

    const { data: rows, error } = await admin.from('tratto_documents').select('id, company_id, data')
      .eq('collection', 'escalas').in('id', answers.map(a => a.escala));
    if (error) throw error;
    const shifts = new Map(rows.map(r => [r.id, r]));

    // groups[company|freela|ans] → shifts, so one submission gives one alert per answer type
    const groups = new Map();
    const cutoff = Date.now() - 12 * 3600_000;
    for (const a of answers) {
      const row = shifts.get(a.escala);
      if (!row) continue;
      const shift = row.data || {};
      if (!answerApplies(shift, a.at)) continue;
      // A newer answer from the link is already recorded: this one is stale.
      if (!shift.confirmacaoManual && shift.confirmacaoEm && a.at && new Date(shift.confirmacaoEm) > new Date(a.at)) continue;
      if (shift.confirmacao !== a.ans || shift.confirmacaoManual) {
        const { error: updateError } = await admin.rpc('merge_tratto_document_service', {
          target_company: row.company_id, target_collection: 'escalas', target_id: row.id,
          changes: { confirmacao: a.ans, confirmacaoEm: a.at, confirmacaoManual: false }
        });
        if (updateError) throw updateError;
      }
      const start = shiftStart(shift);
      if (start && start.getTime() < cutoff) continue; // answer for a shift long past: no alert
      const key = `${row.company_id}|${shift.freelaId || ''}|${a.ans}`;
      if (!groups.has(key)) groups.set(key, { companyId: row.company_id, freelaId: shift.freelaId, ans: a.ans, items: [] });
      groups.get(key).items.push({ id: row.id, shift });
    }

    let sent = 0;
    for (const g of groups.values()) {
      let name = 'Freela';
      if (g.freelaId) {
        const { data: freela } = await admin.from('tratto_documents').select('data')
          .eq('company_id', g.companyId).eq('collection', 'freelas').eq('id', g.freelaId).maybeSingle();
        if (freela && freela.data) name = shortName(freela.data.nome);
      }
      g.items.sort((x, y) => (x.shift.data + (x.shift.inicio || '')).localeCompare(y.shift.data + (y.shift.inicio || '')));
      const icon = g.ans === 'sim' ? '✅' : '❌';
      const days = g.items.map(i => describeShift(i.shift));
      const body = days.join('\n') + (g.ans === 'nao' ? '\nToque para marcar outra pessoa no lugar.' : '');
      const result = await notifyCompany(admin, {
        key: `answer:${submissionId}:${g.companyId}:${g.ans}`,
        companyId: g.companyId,
        kind: g.ans === 'sim' ? 'confirmed' : 'declined',
        escalaIds: g.items.map(i => i.id),
        title: `${icon} ${name} ${LABEL[g.ans]}${g.items.length > 1 ? ` (${g.items.length} dias)` : ''}`,
        body,
        url: shiftUrl(g.companyId, g.items.length === 1 ? g.items[0].id : null)
      });
      sent += result.sent;
    }
    return res.status(200).json({ ok: true, alerts: groups.size, sent });
  } catch (error) {
    console.error('Tally webhook failed:', error && (error.message || error.code));
    return res.status(500).json({ error: 'Falha ao processar a resposta.' });
  }
}

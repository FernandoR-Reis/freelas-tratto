import { requireMember, requirePost } from './_lib/auth.js';
import { notifyCompany, shiftUrl } from './_lib/push.js';
import { describeShift, shortName } from './_lib/shifts.js';

// POST /api/limit-alert { companyId, escalaIds }: someone just scheduled freelas above the
// company's weekly limit and gave a reason (saved on the shifts as `excesso`). The
// browser only says which shifts; the week total is recomputed here from the database,
// so a tampered request can never send a false alert.

const money = v => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Monday (YYYY-MM-DD) of the week of a YYYY-MM-DD date. */
export function mondayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}
const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dm = ymd => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`;
export const shiftCost = s => (s.presenca === 'faltou' ? 0 : Number(s.valor) || 0);

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  const member = await requireMember(req, res);
  if (!member) return;

  const { escalaIds } = req.body || {};
  if (!Array.isArray(escalaIds) || !escalaIds.length || escalaIds.length > 60 ||
      !escalaIds.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id))) {
    return res.status(400).json({ error: 'Turnos inválidos.' });
  }
  const { admin, companyId } = member;

  try {
    const { data: company, error } = await admin.from('tratto_companies')
      .select('settings').eq('id', companyId).maybeSingle();
    if (error) throw error;
    const limit = Number(company && company.settings && company.settings.weeklyLimit);
    if (!(limit > 0)) return res.status(200).json({ ok: true, alerts: 0 });

    const { data: rows, error: rowsError } = await admin.from('tratto_documents').select('id, data')
      .eq('company_id', companyId).eq('collection', 'escalas').in('id', escalaIds);
    if (rowsError) throw rowsError;
    const flagged = rows.filter(r => r.data && r.data.excesso && r.data.excesso.motivo && /^\d{4}-\d{2}-\d{2}$/.test(r.data.data || ''));

    const weeks = new Map();
    for (const r of flagged) {
      const wk = mondayOf(r.data.data);
      if (!weeks.has(wk)) weeks.set(wk, []);
      weeks.get(wk).push(r);
    }

    let alerts = 0, sent = 0;
    for (const [wk, list] of weeks) {
      const { data: weekRows, error: weekError } = await admin.from('tratto_documents').select('data')
        .eq('company_id', companyId).eq('collection', 'escalas')
        .gte('data->>data', wk).lte('data->>data', addDays(wk, 6));
      if (weekError) throw weekError;
      const total = weekRows.reduce((sum, r) => sum + shiftCost(r.data || {}), 0);
      if (total <= limit) continue; // not actually over the limit: no alert

      const excesso = list.map(r => r.data.excesso).sort((a, b) => String(b.em).localeCompare(String(a.em)))[0];
      const freelaIds = [...new Set(list.map(r => r.data.freelaId).filter(Boolean))];
      const { data: freelas } = freelaIds.length
        ? await admin.from('tratto_documents').select('id, data').eq('company_id', companyId).eq('collection', 'freelas').in('id', freelaIds)
        : { data: [] };
      const names = new Map((freelas || []).map(f => [f.id, shortName(f.data && f.data.nome)]));
      const who = list.slice(0, 3).map(r => `${names.get(r.data.freelaId) || 'Freela'} (${describeShift(r.data).split(' · ')[0]})`).join(', ')
        + (list.length > 3 ? ` +${list.length - 3}` : '');

      const reason = String(excesso.motivo).slice(0, 80) + (excesso.obs ? ` — ${String(excesso.obs).slice(0, 140)}` : '');
      const by = String(excesso.por || member.user.email || 'Equipe').slice(0, 60);
      const result = await notifyCompany(admin, {
        key: `excess:${companyId}:${wk}:${String(excesso.em || '').slice(0, 30)}`,
        companyId,
        kind: 'over_limit',
        escalaIds: list.map(r => r.id),
        title: `💸 Limite semanal passou ${money(total - limit)}`,
        body: `Semana ${dm(wk)} a ${dm(addDays(wk, 6))}: ${money(total)} de ${money(limit)}\nMotivo: ${reason}\n${by} marcou ${who}`,
        url: shiftUrl(companyId, list.length === 1 ? list[0].id : null),
        excludeUserId: member.user.id
      });
      alerts++;
      sent += result.sent;
    }
    return res.status(200).json({ ok: true, alerts, sent });
  } catch (error) {
    console.error('Limit alert failed:', error && (error.message || error.code));
    return res.status(500).json({ error: 'Não foi possível avisar os gestores.' });
  }
}

import { requireMember, requirePost } from './_lib/auth.js';
import { notifyStaff, staffUrl } from './_lib/staff.js';
import { clientIp } from './ponto.js';
import { DIAS_CURTOS, addDays, isDate, planFor, weekday } from '../lib/escala.js';

// Ações do gerente sobre a equipe fixa:
//   publish: avisa no celular de cada colaborador a escala da semana (weekStart = segunda)
//   myip:    IP público de quem chama (para cadastrar o Wi-Fi do restaurante no ponto)
const short = t => (t.endsWith(':00') ? String(+t.slice(0, 2)) + 'h' : t.replace(':', 'h'));

export function weekText(fixo, fixoId, weekStart, turnos) {
  const parts = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(weekStart, i), p = planFor(fixo, fixoId, date, turnos);
    const label = p.vac ? 'férias' : p.off ? 'folga' : p.per.map(x => short(x.ini) + '–' + short(x.fim)).join(' + ');
    parts.push(DIAS_CURTOS[weekday(date)] + ' ' + label);
  }
  return parts.join(' · ');
}

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  const who = await requireMember(req, res);
  if (!who) return;
  const { admin, companyId } = who;
  const { action } = req.body || {};

  if (action === 'myip') return res.status(200).json({ ip: clientIp(req) });

  if (action === 'publish') {
    const weekStart = req.body.weekStart;
    if (!isDate(weekStart) || weekday(weekStart) !== 1) return res.status(400).json({ error: 'Semana inválida.' });
    try {
      const { data: subs, error } = await admin.from('tratto_staff_push').select('fixo_id').eq('company_id', companyId);
      if (error) throw error;
      const ids = [...new Set((subs || []).map(s => s.fixo_id))];
      if (!ids.length) return res.status(200).json({ ok: true, people: 0, sent: 0 });
      const { data: fixos, error: fe } = await admin.from('tratto_documents').select('id, data')
        .eq('company_id', companyId).eq('collection', 'fixos').in('id', ids);
      if (fe) throw fe;
      const { data: trows, error: te } = await admin.from('tratto_documents').select('id, data')
        .eq('company_id', companyId).eq('collection', 'turnos')
        .gte('data->>data', weekStart).lte('data->>data', addDays(weekStart, 6)).limit(2000);
      if (te) throw te;
      const turnos = Object.fromEntries((trows || []).map(r => [r.id, r.data]));
      const [, m, d] = weekStart.split('-');
      const stamp = Date.now();
      let people = 0, sent = 0;
      for (const f of fixos || []) {
        const fixo = f.data || {};
        if (fixo.ativo === false || !fixo.token) continue;
        const r = await notifyStaff(admin, {
          key: `schedule:${f.id}:${weekStart}:${stamp}`, companyId, fixoId: f.id, kind: 'staff_schedule',
          title: `📅 Sua escala da semana de ${d}/${m}`, body: weekText(fixo, f.id, weekStart, turnos), url: staffUrl(fixo.token)
        });
        people++; sent += r.sent;
      }
      return res.status(200).json({ ok: true, people, sent });
    } catch (error) {
      console.error('Publishing schedule failed:', error && (error.message || error.code));
      return res.status(503).json({ error: 'Não foi possível enviar a escala agora.' });
    }
  }

  return res.status(400).json({ error: 'Ação inválida.' });
}

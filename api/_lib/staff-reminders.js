// Lembretes no celular dos colaboradores fixos (roda junto com /api/reminders):
//   - X minutos antes de cada horário da escala do dia: "Seu turno começa às 17:00"
//   - Y minutos depois do fim do turno, se ainda não marcou a saída: "Registre a saída"
// Cada aviso sai uma vez só (chave em tratto_notifications).
import { notifyStaff, staffUrl } from './staff.js';
import { addDays, brtDate, brtInstant, marksSummary, planFor, pontoId, pontoRules, span } from '../../lib/escala.js';

const WINDOW_MS = 45 * 60_000; // tolera atraso do agendador sem mandar aviso velho

/** Avisos devidos agora para um colaborador num dia. Puro, para testar. */
export function dueStaffAlerts({ fixo, fixoId, date, turnos, rec, rules, now }) {
  const plan = planFor(fixo, fixoId, date, turnos);
  if (!plan.per) return [];
  const sum = marksSummary((rec && rec.marcas) || []);
  const out = [];
  plan.per.forEach((p, i) => {
    const start = brtInstant(date, p.ini);
    // o horário termina no dia seguinte quando atravessa a meia-noite
    const end = new Date(start.getTime() + span(p.ini, p.fim) * 60_000);
    const remindAt = start.getTime() - rules.lembreteAntes * 60_000;
    const notWorking = sum.state === 'fora' || (i > 0 && sum.state === 'saiu');
    if (notWorking && now.getTime() >= remindAt && now.getTime() < remindAt + WINDOW_MS) {
      out.push({ kind: 'staff_start', key: `staff_start:${fixoId}:${date}:${p.ini}`,
        title: `⏰ Seu turno começa às ${p.ini}`, body: 'Quando chegar, toque aqui para registrar a entrada.' });
    }
    const last = i === plan.per.length - 1;
    const endAlert = end.getTime() + rules.lembreteSaida * 60_000;
    const working = sum.state === 'trabalhando' || sum.state === 'pausa';
    if (last && working && now.getTime() >= endAlert && now.getTime() < endAlert + WINDOW_MS) {
      out.push({ kind: 'staff_end', key: `staff_end:${fixoId}:${date}:${p.fim}`,
        title: `🕐 Seu turno terminou às ${p.fim}`, body: 'Não esqueça de registrar a saída.' });
    }
  });
  return out;
}

export async function runStaffReminders(admin, now = new Date()) {
  const { data: subs, error } = await admin.from('tratto_staff_push').select('company_id, fixo_id');
  if (error) throw error;
  const byCompany = new Map();
  for (const s of subs || []) {
    if (!byCompany.has(s.company_id)) byCompany.set(s.company_id, new Set());
    byCompany.get(s.company_id).add(s.fixo_id);
  }
  const today = brtDate(now), yesterday = addDays(today, -1);
  let alerts = 0, sent = 0;
  for (const [companyId, idSet] of byCompany) {
    const ids = [...idSet];
    const [{ data: co }, { data: fixos }, { data: trows }, { data: prows }] = await Promise.all([
      admin.from('tratto_companies').select('settings').eq('id', companyId).limit(1),
      admin.from('tratto_documents').select('id, data').eq('company_id', companyId).eq('collection', 'fixos').in('id', ids),
      admin.from('tratto_documents').select('id, data').eq('company_id', companyId).eq('collection', 'turnos')
        .gte('data->>data', yesterday).lte('data->>data', today).limit(2000),
      admin.from('tratto_documents').select('id, data').eq('company_id', companyId).eq('collection', 'ponto')
        .gte('data->>data', yesterday).lte('data->>data', today).limit(2000)
    ]);
    const rules = pontoRules(co && co[0] ? co[0].settings : {});
    const turnos = Object.fromEntries((trows || []).map(r => [r.id, r.data]));
    const ponto = Object.fromEntries((prows || []).map(r => [r.id, r.data]));
    for (const f of fixos || []) {
      const fixo = f.data || {};
      if (fixo.ativo === false || !fixo.token) continue;
      for (const date of [yesterday, today]) {
        const due = dueStaffAlerts({ fixo, fixoId: f.id, date, turnos, rec: ponto[pontoId(f.id, date)], rules, now });
        for (const a of due) {
          const r = await notifyStaff(admin, { ...a, companyId, fixoId: f.id, url: staffUrl(fixo.token) });
          if (!r.duplicate) { alerts++; sent += r.sent; }
        }
      }
    }
  }
  return { alerts, sent };
}


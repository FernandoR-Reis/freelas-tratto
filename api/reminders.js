import crypto from 'node:crypto';
import { adminClient } from './_lib/auth.js';
import { notifyCompany, shiftUrl } from './_lib/push.js';
import { describeShift, shiftStart, shortName } from './_lib/shifts.js';
import { runStaffReminders } from './_lib/staff-reminders.js';

// Scheduled job (every 15 minutes, see README): warns each company about shifts that
// start within REMINDER_HOURS and still have no answer from the freela. Each shift is
// warned about once per person scheduled (a swap starts over). Protected by CRON_SECRET,
// sent as "Authorization: Bearer <secret>" (the same header Vercel Cron uses).

const ymdBrt = date => new Date(date.getTime() - 3 * 3600_000).toISOString().slice(0, 10);

function authorized(req) {
  const secret = process.env.CRON_SECRET;
  const header = String(req.headers.authorization || '');
  if (!secret || !header.startsWith('Bearer ')) return false;
  const a = Buffer.from(header.slice(7)), b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function reminderHours() {
  const value = Number(process.env.REMINDER_HOURS);
  return Number.isFinite(value) && value > 0 && value <= 72 ? value : 24;
}

/** Shifts that need a "no answer" alert now. */
export function dueShifts(rows, now = new Date(), hours = reminderHours()) {
  const limit = now.getTime() + hours * 3600_000;
  return rows.filter(row => {
    const s = row.data || {};
    if (!s.freelaId || s.confirmacao === 'sim' || s.confirmacao === 'nao' || s.presenca) return false;
    const start = shiftStart(s);
    return start && start.getTime() > now.getTime() && start.getTime() <= limit;
  });
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Método não permitido.' });
  }
  if (!authorized(req)) return res.status(401).json({ error: 'Não autorizado.' });
  const admin = adminClient();
  if (!admin) return res.status(503).json({ error: 'O servidor não está configurado.' });

  try {
    const now = new Date();
    const hours = reminderHours();
    const { data: rows, error } = await admin.from('tratto_documents').select('id, company_id, data')
      .eq('collection', 'escalas')
      .gte('data->>data', ymdBrt(now))
      .lte('data->>data', ymdBrt(new Date(now.getTime() + hours * 3600_000)))
      .limit(2000);
    if (error) throw error;

    const byCompany = new Map();
    for (const row of dueShifts(rows, now, hours)) {
      if (!byCompany.has(row.company_id)) byCompany.set(row.company_id, []);
      byCompany.get(row.company_id).push(row);
    }

    let alerts = 0, sent = 0;
    for (const [companyId, list] of byCompany) {
      // Drop shifts already warned about for the same person.
      const keys = list.map(r => `noanswer:${r.id}:${r.data.freelaId}:${r.data.data}:${r.data.inicio || ''}`);
      const { data: done, error: doneError } = await admin.from('tratto_notifications').select('key').in('key', keys);
      if (doneError) throw doneError;
      const already = new Set(done.map(d => d.key));
      const fresh = list.filter((_, i) => !already.has(keys[i]));
      if (!fresh.length) continue;

      const freelaIds = [...new Set(fresh.map(r => r.data.freelaId))];
      const { data: freelas } = await admin.from('tratto_documents').select('id, data')
        .eq('company_id', companyId).eq('collection', 'freelas').in('id', freelaIds);
      const names = new Map((freelas || []).map(f => [f.id, shortName(f.data && f.data.nome)]));

      fresh.sort((a, b) => shiftStart(a.data) - shiftStart(b.data));
      const lines = fresh.map(r => `${names.get(r.data.freelaId) || 'Freela'}: ${describeShift(r.data)}`);
      const title = fresh.length === 1
        ? `⏳ ${names.get(fresh[0].data.freelaId) || 'Freela'} ainda não confirmou`
        : `⏳ ${fresh.length} freelas ainda não confirmaram`;
      // Mark every shift as warned (one row each) before the grouped push goes out.
      for (const r of fresh.slice(1)) {
        await admin.from('tratto_notifications').insert({
          key: `noanswer:${r.id}:${r.data.freelaId}:${r.data.data}:${r.data.inicio || ''}`,
          company_id: companyId, kind: 'no_answer', escala_ids: [r.id], title, body: '(agrupado)'
        });
      }
      const first = fresh[0];
      const result = await notifyCompany(admin, {
        key: `noanswer:${first.id}:${first.data.freelaId}:${first.data.data}:${first.data.inicio || ''}`,
        companyId, kind: 'no_answer', escalaIds: fresh.map(r => r.id), title,
        body: lines.slice(0, 6).join('\n') + (lines.length > 6 ? `\n+${lines.length - 6} outros` : ''),
        url: shiftUrl(companyId, fresh.length === 1 ? first.id : null)
      });
      alerts++;
      sent += result.sent;
    }
    // Lembretes do ponto para os colaboradores fixos. Uma falha aqui não derruba os avisos acima.
    let staff = { alerts: 0, sent: 0 };
    try { staff = await runStaffReminders(admin, now); }
    catch (error) { console.error('Staff reminders failed:', error && (error.message || error.code)); }
    return res.status(200).json({ ok: true, alerts, sent, staff });
  } catch (error) {
    console.error('Reminder job failed:', error && (error.message || error.code));
    return res.status(500).json({ error: 'Falha ao verificar os turnos.' });
  }
}

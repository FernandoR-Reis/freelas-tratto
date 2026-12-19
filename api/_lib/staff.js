// Colaboradores fixos e ponto pelo celular: funções do servidor.
import webpush from 'web-push';
import { configurePush, pushConfigured } from './push.js';
import {
  addDays, brtDate, daySituation, marksSummary, mondayOf, nextActions, planFor,
  pontoId, pontoRules, weekday
} from '../../lib/escala.js';

export const isToken = t => typeof t === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(t);

/** Colaborador pelo token do link do ponto: { id, companyId, fixo } ou null. */
export async function fixoByToken(admin, token) {
  if (!isToken(token)) return null;
  const { data, error } = await admin.from('tratto_documents').select('id, company_id, data')
    .eq('collection', 'fixos').eq('data->>token', token).limit(2);
  if (error) throw error;
  if (!data || data.length !== 1) return null;
  return { id: data[0].id, companyId: data[0].company_id, fixo: data[0].data || {} };
}

export async function companyOf(admin, companyId) {
  const { data, error } = await admin.from('tratto_companies').select('name, settings').eq('id', companyId).limit(1);
  if (error) throw error;
  return data && data[0] ? { name: data[0].name, settings: data[0].settings || {} } : null;
}

/** Documentos de uma coleção cujo id começa com "<fixoId>_" entre duas datas (turnos, ponto). */
export async function docsByFixo(admin, companyId, collection, fixoId, from, to) {
  const { data, error } = await admin.from('tratto_documents').select('id, data')
    .eq('company_id', companyId).eq('collection', collection)
    .gte('id', fixoId + '_' + from).lte('id', fixoId + '_' + to).limit(400);
  if (error) throw error;
  return Object.fromEntries((data || []).map(r => [r.id, r.data || {}]));
}

/** Grava o documento inteiro (cria se não existir). */
export async function saveDoc(admin, companyId, collection, id, data) {
  const { error } = await admin.from('tratto_documents')
    .upsert({ company_id: companyId, collection, id, data }, { onConflict: 'collection,id' });
  if (error) throw error;
}

/**
 * Dia de trabalho ao qual uma marcação pertence: hoje, ou ontem se o turno de ontem
 * ainda está aberto (atravessou a meia-noite) e começou há menos de 16 horas.
 */
export function workdayFor(now, yesterdayRec) {
  const today = brtDate(now);
  const ys = marksSummary((yesterdayRec && yesterdayRec.marcas) || []);
  if (ys.open && ys.entAt && now.getTime() - new Date(ys.entAt).getTime() < 16 * 3600_000) return addDays(today, -1);
  return today;
}

/** Tudo o que a página do colaborador mostra. */
export async function staffView(admin, who, company, now = new Date()) {
  const rules = pontoRules(company.settings);
  const today = brtDate(now);
  const monthStart = today.slice(0, 8) + '01';
  const [y, m] = today.split('-').map(Number);
  const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const week0 = mondayOf(today), week1 = addDays(week0, 6);
  const from = [monthStart, week0, addDays(today, -1)].sort()[0];
  const to = [monthEnd, week1].sort()[1];
  const [turnos, ponto] = await Promise.all([
    docsByFixo(admin, who.companyId, 'turnos', who.id, from, to),
    docsByFixo(admin, who.companyId, 'ponto', who.id, from, to)
  ]);
  const workday = workdayFor(now, ponto[pontoId(who.id, addDays(today, -1))]);
  const day = date => {
    const plan = planFor(who.fixo, who.id, date, turnos);
    const rec = ponto[pontoId(who.id, date)];
    const sit = daySituation(plan, rec, { date, today, now, tol: rules.tol });
    return {
      date, wd: weekday(date), st: sit.st, chg: !!plan.chg,
      turno: plan.per ? { label: plan.label, per: plan.per, interv: plan.interv, prev: plan.prev, dobra: plan.dobra } : null,
      ent: sit.sum.ent, sai: sit.sum.sai, late: sit.late, saldo: sit.saldo, pendente: sit.sum.pendente
    };
  };
  const days = [];
  for (let d = monthStart; d <= monthEnd; d = addDays(d, 1)) days.push(day(d));
  const week = [];
  for (let d = week0; d <= week1; d = addDays(d, 1)) week.push(day(d));
  const rec = ponto[pontoId(who.id, workday)] || {};
  const marks = marksSummary(rec.marcas || []).marks.map(x => ({ tipo: x.tipo, em: x.em, pendente: !!x.pendente, fonte: x.fonte || 'celular' }));
  const past = days.filter(d => d.date < today || (d.date === today && d.saldo != null));
  return {
    nome: who.fixo.nome || '', setor: who.fixo.funcaoPadrao || '', cargo: who.fixo.cargo || '',
    empresa: company.name, today, now: now.toISOString(), workday,
    hoje: day(workday), marks, actions: nextActions(rec.marcas || []),
    local: !!rules.local, raio: rules.raio, localNome: rules.local ? rules.local.endereco : '',
    month: { start: monthStart, days }, week,
    resumo: {
      dias: past.filter(d => d.st === 'P' || d.st === 'A').length,
      faltas: past.filter(d => d.st === 'F').length,
      saldo: past.reduce((a, d) => a + (d.saldo || 0), 0)
    }
  };
}

/**
 * Envia push aos aparelhos de um colaborador fixo e registra o aviso. `key` evita repetir
 * o mesmo aviso. Devolve { sent, duplicate }.
 */
export async function notifyStaff(admin, { key, companyId, fixoId, kind, title, body, url }) {
  const { error: insertError } = await admin.from('tratto_notifications')
    .insert({ key, company_id: companyId, kind, escala_ids: [], title, body });
  if (insertError) {
    if (insertError.code === '23505') return { sent: 0, duplicate: true };
    throw insertError;
  }
  if (!pushConfigured()) return { sent: 0, duplicate: false };
  const { data: subs, error } = await admin.from('tratto_staff_push').select('endpoint, p256dh, auth')
    .eq('company_id', companyId).eq('fixo_id', fixoId);
  if (error) throw error;
  if (!subs || !subs.length) return { sent: 0, duplicate: false };
  configurePush();
  const payload = JSON.stringify({ title, body, url, tag: key, kind });
  let sent = 0;
  const gone = [];
  await Promise.all(subs.map(async sub => {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload, { TTL: 2 * 3600, urgency: 'high' });
      sent++;
    } catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) gone.push(sub.endpoint);
      else console.error('Staff push failed:', e && (e.statusCode || e.message));
    }
  }));
  if (gone.length) await admin.from('tratto_staff_push').delete().in('endpoint', gone);
  return { sent, duplicate: false };
}

export const staffUrl = token => '/ponto.html?t=' + encodeURIComponent(token);

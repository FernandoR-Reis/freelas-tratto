import { adminClient, requirePost } from './_lib/auth.js';
import { pushConfigured } from './_lib/push.js';
import { companyOf, fixoByToken, docsByFixo, saveDoc, staffView, workdayFor } from './_lib/staff.js';
import { addDays, brtDate, distanceMeters, nextActions, pontoId, pontoRules } from '../lib/escala.js';

// Página do ponto do colaborador fixo (ponto.html). Ele não tem conta: entra pelo link
// pessoal (?t=<token>), que o gerente envia. Todas as ações exigem esse token.
//   me:          dados da página (turno de hoje, marcações, escala da semana e do mês)
//   marcar:      registra entrada / pausa / volta / saída com a hora do servidor e a
//                distância até o restaurante (as coordenadas não são guardadas)
//   key / subscribe / unsubscribe: notificações deste aparelho
const isPushEndpoint = v => typeof v === 'string' && v.length <= 1000 && /^https:\/\/[^\s]+$/.test(v);
const isKey = v => typeof v === 'string' && v.length >= 16 && v.length <= 200 && /^[A-Za-z0-9_\-=]+$/.test(v);
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req.headers['x-real-ip'] || '');
}

/**
 * Onde o colaborador está em relação ao restaurante.
 * ok: pode registrar · dist: metros (null se sem localização) · via: gps | wifi | sem-local
 */
export function checkPlace(rules, { lat, lng, acc }, ip) {
  if (!rules.local) return { ok: true, dist: null, via: 'sem-local' };
  const wifi = !!ip && rules.ips.includes(ip);
  if (lat == null || lng == null) return { ok: wifi, dist: null, via: wifi ? 'wifi' : 'sem-gps' };
  const dist = distanceMeters(rules.local, { lat, lng });
  // a precisão do GPS dentro de prédios costuma ser de dezenas de metros: dá essa folga (até 100 m)
  const slack = Math.min(Math.max(acc || 0, 0), 100);
  if (dist - slack <= rules.raio) return { ok: true, dist, via: 'gps' };
  return { ok: wifi, dist, via: wifi ? 'wifi' : 'gps' };
}

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  res.setHeader('Cache-Control', 'no-store');
  const admin = adminClient();
  if (!admin) return res.status(503).json({ error: 'O servidor não está configurado.' });
  const body = req.body || {};
  const action = body.action;

  try {
    const who = await fixoByToken(admin, body.t);
    if (!who) return res.status(404).json({ error: 'Link do ponto inválido. Peça um novo ao seu gerente.' });
    if (who.fixo.ativo === false) return res.status(403).json({ error: 'Seu cadastro está inativo. Fale com o gerente.' });
    const company = await companyOf(admin, who.companyId);
    if (!company) return res.status(404).json({ error: 'Empresa não encontrada.' });

    if (action === 'me') return res.status(200).json(await staffView(admin, who, company));

    if (action === 'marcar') {
      const tipo = body.tipo;
      const now = new Date();
      const today = brtDate(now), yesterday = addDays(today, -1);
      const recs = await docsByFixo(admin, who.companyId, 'ponto', who.id, yesterday, today);
      const workday = workdayFor(now, recs[pontoId(who.id, yesterday)]);
      const id = pontoId(who.id, workday);
      const rec = recs[id] || { fixoId: who.id, data: workday, marcas: [] };
      const marcas = Array.isArray(rec.marcas) ? rec.marcas : [];
      if (!nextActions(marcas).includes(tipo)) {
        return res.status(409).json({ error: 'Essa marcação não cabe agora. Atualize a página.', view: await staffView(admin, who, company, now) });
      }
      const last = marcas[marcas.length - 1];
      if (last && now.getTime() - new Date(last.em).getTime() < 30_000) {
        return res.status(429).json({ error: 'Aguarde alguns segundos entre uma marcação e outra.' });
      }
      const rules = pontoRules(company.settings);
      const place = checkPlace(rules, { lat: num(body.lat), lng: num(body.lng), acc: num(body.acc) }, clientIp(req));
      let pendente = false;
      if (!place.ok) {
        if (rules.foraRaio === 'bloquear') {
          return res.status(403).json({ error: place.dist == null
            ? 'Não foi possível confirmar que você está no restaurante. Ative a localização e tente de novo.'
            : `Você está a ${place.dist} m do restaurante. O ponto só pode ser registrado a até ${rules.raio} m.`, dist: place.dist });
        }
        if (!body.force) return res.status(200).json({ needsConfirm: true, dist: place.dist, raio: rules.raio });
        pendente = true;
      }
      const mark = { tipo, em: now.toISOString(), fonte: place.via === 'wifi' ? 'wifi' : 'celular' };
      if (place.dist != null) mark.dist = place.dist;
      if (num(body.acc) != null) mark.acc = Math.round(num(body.acc));
      if (pendente) mark.pendente = true;
      await saveDoc(admin, who.companyId, 'ponto', id, { ...rec, fixoId: who.id, data: workday, marcas: [...marcas, mark], atualizado: now.toISOString() });
      return res.status(200).json({ ok: true, pendente, view: await staffView(admin, who, company, now) });
    }

    if (action === 'key') {
      if (!pushConfigured()) return res.status(503).json({ error: 'As notificações ainda não estão configuradas.' });
      return res.status(200).json({ publicKey: process.env.VAPID_PUBLIC_KEY });
    }
    if (action === 'subscribe') {
      const sub = body.subscription, keys = sub && sub.keys;
      if (!sub || !isPushEndpoint(sub.endpoint) || !keys || !isKey(keys.p256dh) || !isKey(keys.auth)) {
        return res.status(400).json({ error: 'Inscrição de notificação inválida.' });
      }
      const { error } = await admin.from('tratto_staff_push').upsert({
        endpoint: sub.endpoint, company_id: who.companyId, fixo_id: who.id, p256dh: keys.p256dh, auth: keys.auth,
        user_agent: String(req.headers['user-agent'] || '').slice(0, 300)
      }, { onConflict: 'endpoint' });
      if (error) throw error;
      return res.status(200).json({ ok: true });
    }
    if (action === 'unsubscribe') {
      if (!isPushEndpoint(body.endpoint)) return res.status(400).json({ error: 'Aparelho não informado.' });
      await admin.from('tratto_staff_push').delete().eq('endpoint', body.endpoint).eq('fixo_id', who.id);
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'Ação inválida.' });
  } catch (error) {
    console.error('Ponto failed:', error && (error.message || error.code));
    return res.status(503).json({ error: 'Não foi possível concluir agora. Tente de novo.' });
  }
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import pontoHandler, { checkPlace } from '../api/ponto.js';
import { dueStaffAlerts } from '../api/_lib/staff-reminders.js';
import { workdayFor } from '../api/_lib/staff.js';
import { weekText } from '../api/staff.js';
import {
  coverage, daySituation, distanceMeters, marksSummary, nextActions, overlaps, parseShift, planFor,
  pontoRules, shiftString, weekday
} from '../lib/escala.js';

const COMPANY = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'tok_abcdefghijklmnopqrstuv';
const RESTAURANTE = { lat: -22.9056, lng: -47.0608 };

test('turno: um horário, dobra e pausa', () => {
  const a = parseShift('10:00-18:20');
  assert.equal(a.interv, 60); assert.equal(a.prev, 440); assert.equal(a.dobra, false);
  const b = parseShift('10:00-15:00,18:00-23:00');
  assert.equal(b.interv, 0); assert.equal(b.prev, 600); assert.equal(b.dobra, true); assert.equal(b.label, '10:00–15:00 + 18:00–23:00');
  const c = parseShift('17:00-01:00|30');
  assert.equal(c.bruto, 480); assert.equal(c.prev, 450);
  assert.equal(parseShift('25:00-10:00'), null);
  assert.equal(parseShift('10:00-10:00'), null);
  assert.equal(shiftString([{ ini: '10:00', fim: '18:20' }], 60), '10:00-18:20');
  assert.equal(shiftString([{ ini: '10:00', fim: '18:20' }], 30), '10:00-18:20|30');
  assert.equal(overlaps([{ ini: '10:00', fim: '15:00' }, { ini: '14:00', fim: '20:00' }]), true);
  assert.equal(overlaps([{ ini: '10:00', fim: '15:00' }, { ini: '18:00', fim: '01:00' }]), false);
});

test('escala do dia: padrão, troca pontual, folga e férias', () => {
  const fixo = { padrao: { 4: '10:00-18:20', 5: '11:00-19:20' }, ferias: [{ de: '2026-12-28', ate: '2026-12-31' }] };
  assert.equal(weekday('2026-12-17'), 4);
  assert.equal(planFor(fixo, 'f1', '2026-12-17', {}).label, '10:00–18:20');
  assert.equal(planFor(fixo, 'f1', '2026-12-16', {}).off, true);
  const turnos = { 'f1_2026-12-18': { turno: '10:00-15:00,18:00-23:00' }, 'f1_2026-12-17': { turno: null } };
  assert.equal(planFor(fixo, 'f1', '2026-12-18', turnos).dobra, true);
  assert.equal(planFor(fixo, 'f1', '2026-12-18', turnos).chg, true);
  assert.equal(planFor(fixo, 'f1', '2026-12-17', turnos).off, true);
  assert.equal(planFor(fixo, 'f1', '2026-12-31', {}).vac, true);
});

test('marcações: horas trabalhadas, pausa, atraso e saldo', () => {
  const marcas = [
    { tipo: 'entrada', em: '2026-12-16T13:12:00.000Z' }, // 10:12 BRT
    { tipo: 'pausa', em: '2026-12-16T16:00:00.000Z' },
    { tipo: 'volta', em: '2026-12-16T17:00:00.000Z' },
    { tipo: 'saida', em: '2026-12-16T21:40:00.000Z' }     // 18:40 BRT
  ];
  const s = marksSummary(marcas);
  assert.equal(s.ent, '10:12'); assert.equal(s.sai, '18:40'); assert.equal(s.pausa, 60); assert.equal(s.worked, 448);
  const plan = parseShift('10:00-18:20');
  const sit = daySituation(plan, { marcas }, { date: '2026-12-16', today: '2026-12-17', tol: 10 });
  assert.equal(sit.st, 'A'); assert.equal(sit.late, 12); assert.equal(sit.saldo, 448 - 440);
  assert.deepEqual(nextActions(marcas), ['entrada']);
  assert.deepEqual(nextActions(marcas.slice(0, 1)), ['pausa', 'saida']);
  assert.deepEqual(nextActions(marcas.slice(0, 2)), ['volta', 'saida']);
  assert.equal(daySituation(plan, { status: 'F' }, { date: '2026-12-16', today: '2026-12-17' }).saldo, -440);
  assert.equal(daySituation(plan, { status: 'J' }, { date: '2026-12-16', today: '2026-12-17' }).saldo, 0);
  assert.equal(daySituation(plan, null, { date: '2026-12-16', today: '2026-12-17' }).st, 'S');
  const noon = new Date('2026-12-17T15:00:00.000Z');
  assert.equal(daySituation(plan, null, { date: '2026-12-17', today: '2026-12-17', now: noon }).st, 'N');
});

test('turno que atravessa a meia-noite fica no dia em que começou', () => {
  const ontem = { marcas: [{ tipo: 'entrada', em: '2026-12-16T21:00:00.000Z' }] }; // 18:00 BRT do dia 16
  assert.equal(workdayFor(new Date('2026-12-17T03:30:00.000Z'), ontem), '2026-12-16'); // 00:30 BRT do dia 17
  assert.equal(workdayFor(new Date('2026-12-17T15:30:00.000Z'), ontem), '2026-12-17'); // muito depois: dia novo
  assert.equal(workdayFor(new Date('2026-12-17T03:30:00.000Z'), null), '2026-12-17');
});

test('mínimo por setor: conta quem cobre o horário todo, inclusive freela', () => {
  const rules = [{ nome: 'Jantar', dias: [5, 6], ini: '19:30', fim: '23:30', min: { Cozinha: 2, 'Salão': 2, Bar: 1 } }];
  const people = [
    { nome: 'Ana', setor: 'Cozinha', per: [{ ini: '16:00', fim: '00:20' }] },
    { nome: 'Bia', setor: 'Cozinha', per: [{ ini: '12:00', fim: '20:20' }] },
    { nome: 'Caio', setor: 'Salão', per: [{ ini: '18:00', fim: '00:00' }], freela: true },
    { nome: 'Igor', setor: 'Bar', per: [{ ini: '18:00', fim: '02:00' }] }
  ];
  const [c] = coverage(rules, '2026-12-18', people); // sexta
  assert.equal(c.set.Cozinha.full.length, 1); assert.equal(c.set.Cozinha.part.length, 1);
  assert.deepEqual(c.faltas, [{ setor: 'Cozinha', falta: 1 }, { setor: 'Salão', falta: 1 }]);
  assert.equal(coverage(rules, '2026-12-17', people).length, 0); // quinta: regra não vale
});

test('local do ponto: raio, folga da precisão do GPS e Wi-Fi', () => {
  const rules = pontoRules({ ponto: { local: RESTAURANTE, raio: 150, ips: ['200.1.2.3'] } });
  assert.equal(checkPlace(rules, { ...RESTAURANTE, acc: 20 }, '').ok, true);
  const longe = { lat: RESTAURANTE.lat + 0.01, lng: RESTAURANTE.lng }; // ~1,1 km
  assert.ok(distanceMeters(RESTAURANTE, longe) > 1000);
  assert.equal(checkPlace(rules, { ...longe, acc: 10 }, '').ok, false);
  assert.equal(checkPlace(rules, { ...longe, acc: 10 }, '200.1.2.3').ok, true);
  assert.equal(checkPlace(rules, { lat: null, lng: null }, '').ok, false);
  assert.equal(checkPlace(pontoRules({}), { lat: null, lng: null }, '').ok, true); // sem local cadastrado
});

test('lembretes do colaborador: antes do turno e saída esquecida, uma vez cada', () => {
  const fixo = { padrao: { 4: '17:00-23:00' } };
  const rules = pontoRules({ ponto: { lembreteAntes: 10, lembreteSaida: 5 } });
  const at = iso => new Date(iso);
  const before = dueStaffAlerts({ fixo, fixoId: 'f1', date: '2026-12-17', turnos: {}, rec: null, rules, now: at('2026-12-17T19:52:00.000Z') }); // 16:52
  assert.deepEqual(before.map(a => a.kind), ['staff_start']);
  const tooEarly = dueStaffAlerts({ fixo, fixoId: 'f1', date: '2026-12-17', turnos: {}, rec: null, rules, now: at('2026-12-17T19:40:00.000Z') });
  assert.equal(tooEarly.length, 0);
  const working = { marcas: [{ tipo: 'entrada', em: '2026-12-17T19:58:00.000Z' }] };
  const after = dueStaffAlerts({ fixo, fixoId: 'f1', date: '2026-12-17', turnos: {}, rec: working, rules, now: at('2026-12-18T02:10:00.000Z') }); // 23:10
  assert.deepEqual(after.map(a => a.kind), ['staff_end']);
  const done = { marcas: [...working.marcas, { tipo: 'saida', em: '2026-12-18T02:01:00.000Z' }] };
  assert.equal(dueStaffAlerts({ fixo, fixoId: 'f1', date: '2026-12-17', turnos: {}, rec: done, rules, now: at('2026-12-18T02:10:00.000Z') }).length, 0);
});

test('texto da escala enviada ao celular', () => {
  const fixo = { padrao: { 1: '10:00-18:20', 3: '18:00-00:00', 6: '10:00-15:00,18:00-23:00' } };
  assert.equal(weekText(fixo, 'f1', '2026-12-14', {}), 'Seg 10h–18h20 · Ter folga · Qua 18h–0h · Qui folga · Sex folga · Sáb 10h–15h + 18h–23h · Dom folga');
});

// ---------- rota do ponto com um Supabase de mentira ----------
function responseStub() {
  return { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, setHeader(n, v) { this.headers[n] = v; }, json(b) { this.body = b; return this; } };
}
function withBackend({ fixo, settings = {}, ponto = [] }) {
  const env = { SUPABASE_URL: 'https://test-project.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service-role', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' };
  const original = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  const docs = [{ collection: 'fixos', id: 'fx1', company_id: COMPANY, data: { nome: 'Eduarda Rocha', token: TOKEN, ...fixo } }, ...ponto];
  const saved = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = decodeURIComponent(String(input));
    const method = init.method || 'GET';
    if (url.includes('/rest/v1/tratto_companies')) return Response.json([{ name: 'Tratto', settings }]);
    if (url.includes('/rest/v1/tratto_documents') && method === 'GET') {
      const collection = /collection=eq\.(\w+)/.exec(url)[1];
      let rows = docs.filter(d => d.collection === collection);
      const token = /data->>token=eq\.([^&]+)/.exec(url);
      if (token) rows = rows.filter(d => d.data.token === token[1]);
      const gte = /[?&]id=gte\.([^&]+)/.exec(url), lte = /[?&]id=lte\.([^&]+)/.exec(url);
      if (gte) rows = rows.filter(d => d.id >= gte[1]);
      if (lte) rows = rows.filter(d => d.id <= lte[1]);
      return Response.json(rows.map(({ id, company_id, data }) => ({ id, company_id, data })));
    }
    if (url.includes('/rest/v1/tratto_documents') && method === 'POST') {
      const row = JSON.parse(init.body);
      saved.push(row);
      const i = docs.findIndex(d => d.collection === row.collection && d.id === row.id);
      if (i >= 0) docs[i] = row; else docs.push(row);
      return new Response(null, { status: 201 });
    }
    throw new Error('Unexpected upstream request: ' + method + ' ' + url);
  };
  return { saved, restore() { globalThis.fetch = originalFetch; for (const [k, v] of Object.entries(original)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } } };
}
const call = async (body, ip = '') => { const res = responseStub(); await pontoHandler({ method: 'POST', headers: { 'x-forwarded-for': ip }, body }, res); return res; };

test('ponto: link inválido não acessa nada', async () => {
  const backend = withBackend({ fixo: {} });
  try {
    assert.equal((await call({ action: 'me', t: 'tok_errado_aaaaaaaaaaaaaaaa' })).statusCode, 404);
    assert.equal((await call({ action: 'me', t: 'curto' })).statusCode, 404);
    assert.equal(backend.saved.length, 0);
  } finally { backend.restore(); }
});

test('ponto: colaborador inativo não registra', async () => {
  const backend = withBackend({ fixo: { ativo: false } });
  try {
    assert.equal((await call({ action: 'marcar', t: TOKEN, tipo: 'entrada' })).statusCode, 403);
    assert.equal(backend.saved.length, 0);
  } finally { backend.restore(); }
});

test('ponto: no restaurante registra com a hora do servidor e só a distância', async () => {
  const backend = withBackend({ fixo: { padrao: {} }, settings: { ponto: { local: RESTAURANTE, raio: 150 } } });
  try {
    const res = await call({ action: 'marcar', t: TOKEN, tipo: 'entrada', ...RESTAURANTE, acc: 15 });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.pendente, false);
    const row = backend.saved[0];
    assert.equal(row.company_id, COMPANY); assert.equal(row.collection, 'ponto');
    const mark = row.data.marcas[0];
    assert.equal(mark.tipo, 'entrada'); assert.equal(mark.dist, 0); assert.equal(mark.lat, undefined);
    assert.ok(Math.abs(new Date(mark.em).getTime() - Date.now()) < 5000);
    assert.deepEqual(res.body.view.actions, ['pausa', 'saida']);
    // logo em seguida: evita toque duplo
    assert.equal((await call({ action: 'marcar', t: TOKEN, tipo: 'pausa', ...RESTAURANTE })).statusCode, 429);
    // marcação fora de ordem
    assert.equal((await call({ action: 'marcar', t: TOKEN, tipo: 'volta', ...RESTAURANTE })).statusCode, 409);
  } finally { backend.restore(); }
});

test('ponto: longe do restaurante pede confirmação e fica pendente para o gerente', async () => {
  const backend = withBackend({ fixo: { padrao: {} }, settings: { ponto: { local: RESTAURANTE, raio: 150 } } });
  const longe = { lat: RESTAURANTE.lat + 0.01, lng: RESTAURANTE.lng, acc: 10 };
  try {
    const ask = await call({ action: 'marcar', t: TOKEN, tipo: 'entrada', ...longe });
    assert.equal(ask.body.needsConfirm, true); assert.ok(ask.body.dist > 1000);
    assert.equal(backend.saved.length, 0);
    const forced = await call({ action: 'marcar', t: TOKEN, tipo: 'entrada', ...longe, force: true });
    assert.equal(forced.body.pendente, true);
    assert.equal(backend.saved[0].data.marcas[0].pendente, true);
  } finally { backend.restore(); }
});

test('ponto: com a regra "não deixa registrar", longe é bloqueado', async () => {
  const backend = withBackend({ fixo: { padrao: {} }, settings: { ponto: { local: RESTAURANTE, raio: 150, foraRaio: 'bloquear' } } });
  try {
    const res = await call({ action: 'marcar', t: TOKEN, tipo: 'entrada', lat: RESTAURANTE.lat + 0.01, lng: RESTAURANTE.lng, force: true });
    assert.equal(res.statusCode, 403);
    assert.equal(backend.saved.length, 0);
  } finally { backend.restore(); }
});

test('ponto: página do colaborador traz escala do mês e da semana', async () => {
  const backend = withBackend({ fixo: { padrao: { 1: '10:00-18:20', 2: '10:00-18:20', 3: '10:00-18:20', 4: '10:00-18:20', 5: '10:00-18:20', 6: '10:00-15:00,18:00-23:00' } } });
  try {
    const res = await call({ action: 'me', t: TOKEN });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.nome, 'Eduarda Rocha'); assert.equal(res.body.empresa, 'Tratto');
    assert.equal(res.body.week.length, 7);
    assert.ok(res.body.month.days.length >= 28);
    assert.ok(res.body.week.some(d => d.turno && d.turno.dobra));
    assert.deepEqual(res.body.actions, ['entrada']);
  } finally { backend.restore(); }
});

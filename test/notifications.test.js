import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import webhookHandler, { validSignature } from '../api/tally-webhook.js';
import remindersHandler, { dueShifts } from '../api/reminders.js';
import pushHandler from '../api/push.js';
import limitHandler, { mondayOf } from '../api/limit-alert.js';
import { answersOf, describeShift, shiftStart, slotMap } from '../api/_lib/shifts.js';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const SECRET = 'whsec-test';

function responseStub() {
  return {
    statusCode: 200, headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; },
    json(body) { this.body = body; return this; }
  };
}

function withEnv(values) {
  const original = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  return () => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  };
}

const BASE_ENV = {
  SUPABASE_URL: 'https://test-project.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service-role',
  TALLY_API_KEY: 'tally-secret', TALLY_FORM_ID: 'o9Ga4M', TALLY_WEBHOOK_SECRET: SECRET, CRON_SECRET: 'cron-secret',
  VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: ''
};

/** Fake Supabase REST + Tally API. `docs` are tratto_documents rows; `notified` is the set of existing keys. */
function withBackend({ docs = [], submissions = [], notified = new Set(), settings = {} } = {}) {
  const restoreEnv = withEnv(BASE_ENV);
  const originalFetch = globalThis.fetch;
  const calls = { merges: [], notifications: [], tally: [] };
  globalThis.fetch = async (input, init = {}) => {
    const url = decodeURIComponent(String(input));
    const method = init.method || 'GET';
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: 'user-1', email: 'team@example.com', user_metadata: {} });
    if (url.includes('/rest/v1/tratto_members') && url.includes('select=role')) {
      return Response.json(url.includes(`company_id=eq.${COMPANY_A}`) ? [{ role: 'member' }] : []);
    }
    if (url.includes('/rest/v1/tratto_companies') && url.includes('select=settings')) {
      return Response.json(url.includes(`id=eq.${COMPANY_A}`) ? [{ settings }] : []);
    }
    if (url.startsWith('https://api.tally.so/')) {
      calls.tally.push({ url, auth: init.headers.Authorization });
      return Response.json({
        questions: [{ id: 'H', type: 'HIDDEN_FIELDS' }, { id: 'Q1', type: 'MULTIPLE_CHOICE', label: '@d1' }, { id: 'Q2', type: 'MULTIPLE_CHOICE', label: '@d2' }],
        submissions
      });
    }
    if (url.includes('/rest/v1/rpc/merge_tratto_document_service')) {
      calls.merges.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    if (url.includes('/rest/v1/tratto_notifications') && method === 'POST') {
      const row = JSON.parse(init.body);
      if (notified.has(row.key)) return Response.json({ code: '23505', message: 'duplicate key' }, { status: 409 });
      notified.add(row.key); calls.notifications.push(row);
      return new Response(null, { status: 201 });
    }
    if (url.includes('/rest/v1/tratto_notifications') && method === 'GET') {
      return Response.json([...notified].filter(k => url.includes(k)).map(key => ({ key })));
    }
    if (url.includes('/rest/v1/tratto_documents') && method === 'GET') {
      const collection = /collection=eq\.(\w+)/.exec(url)[1];
      let rows = docs.filter(d => d.collection === collection);
      const ids = /id=in\.\(([^)]*)\)/.exec(url);
      if (ids) { const wanted = ids[1].split(',').map(s => s.replace(/"/g, '')); rows = rows.filter(d => wanted.includes(d.id)); }
      const one = /[?&]id=eq\.([^&]+)/.exec(url);
      if (one) rows = rows.filter(d => d.id === one[1]);
      const accept = (init.headers && (init.headers.Accept || init.headers.accept)) || '';
      const out = rows.map(({ id, company_id, data }) => ({ id, company_id, data }));
      return Response.json(/vnd\.pgrst\.object/.test(accept) ? (out[0] || null) : out);
    }
    throw new Error('Unexpected upstream request: ' + method + ' ' + url);
  };
  return { calls, notified, restore() { globalThis.fetch = originalFetch; restoreEnv(); } };
}

const daysFromNow = n => new Date(Date.now() + n * 86400_000 - 3 * 3600_000).toISOString().slice(0, 10);

function signedRequest(payload, secret = SECRET) {
  const raw = JSON.stringify(payload);
  const signature = crypto.createHmac('sha256', secret).update(raw).digest('base64');
  return { method: 'POST', headers: { 'tally-signature': signature }, body: payload };
}
const event = submissionId => ({
  eventId: 'evt-1', eventType: 'FORM_RESPONSE', createdAt: new Date().toISOString(),
  data: { submissionId, responseId: submissionId, formId: 'o9Ga4M', createdAt: new Date().toISOString(), fields: [] }
});

test('shift helpers read Tally answers and Brazil times like the app', () => {
  const slots = slotMap([{ id: 'Q1', type: 'MULTIPLE_CHOICE', label: '@d1' }, { id: 'Q2', type: 'MULTIPLE_CHOICE', label: '@d2' }]);
  const sub = { submittedAt: '2026-12-10T12:00:00.000Z', responses: [
    { questionId: 'H', answer: { e1: 's1', e2: 's2' } }, { questionId: 'Q1', answer: ['✅ Confirmo'] }, { questionId: 'Q2', answer: ['❌ Não vou'] }] };
  assert.deepEqual(answersOf(sub, slots).map(a => [a.escala, a.ans]), [['s1', 'sim'], ['s2', 'nao']]);
  assert.equal(shiftStart({ data: '2026-12-12', inicio: '18:00' }).toISOString(), '2026-12-12T21:00:00.000Z');
  assert.equal(describeShift({ data: '2026-12-12', funcao: 'Salão', inicio: '18:00', fim: '00:00' }), 'Sábado 12/12 · Salão · 18h–0h');
});

test('webhook rejects unsigned or wrongly signed calls without touching anything', async () => {
  const backend = withBackend();
  try {
    let res = responseStub();
    await webhookHandler({ method: 'POST', headers: {}, body: event('abc123') }, res);
    assert.equal(res.statusCode, 401);
    res = responseStub();
    await webhookHandler(signedRequest(event('abc123'), 'other-secret'), res);
    assert.equal(res.statusCode, 401);
    assert.equal(backend.calls.tally.length, 0);
    assert.equal(validSignature(SECRET, 'x', '{}', {}), false);
  } finally { backend.restore(); }
});

test('webhook records the answers and alerts the company once per answer type', async () => {
  const day = daysFromNow(2);
  const backend = withBackend({
    docs: [
      { collection: 'escalas', id: 's1', company_id: COMPANY_A, data: { data: day, inicio: '18:00', fim: '00:00', funcao: 'Salão', freelaId: 'f1' } },
      { collection: 'escalas', id: 's2', company_id: COMPANY_A, data: { data: day, inicio: '12:00', fim: '16:00', funcao: 'Cozinha', freelaId: 'f1' } },
      { collection: 'freelas', id: 'f1', company_id: COMPANY_A, data: { nome: 'ana beatriz de souza' } }
    ],
    submissions: [{ id: 'abc123', submittedAt: new Date().toISOString(), responses: [
      { questionId: 'H', answer: { e1: 's1', e2: 's2' } }, { questionId: 'Q1', answer: ['✅ Confirmo'] }, { questionId: 'Q2', answer: ['❌ Não vou'] }] }]
  });
  try {
    const res = responseStub();
    await webhookHandler(signedRequest(event('abc123')), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(backend.calls.tally[0].auth, 'Bearer tally-secret');
    assert.deepEqual(backend.calls.merges.map(m => [m.target_id, m.changes.confirmacao, m.target_company]),
      [['s1', 'sim', COMPANY_A], ['s2', 'nao', COMPANY_A]]);
    const kinds = Object.fromEntries(backend.calls.notifications.map(n => [n.kind, n]));
    assert.match(kinds.confirmed.title, /Ana Beatriz confirmou/);
    assert.match(kinds.declined.title, /Ana Beatriz avisou que não vai/);
    assert.match(kinds.declined.body, /Cozinha/);

    // Tally retries the same event: nothing is alerted twice.
    const again = responseStub();
    await webhookHandler(signedRequest(event('abc123')), again);
    assert.equal(again.statusCode, 200);
    assert.equal(backend.calls.notifications.length, 2);
  } finally { backend.restore(); }
});

test('webhook ignores an answer older than a manual change or a swap', async () => {
  const day = daysFromNow(2);
  const later = new Date(Date.now() + 60_000).toISOString();
  const backend = withBackend({
    docs: [
      { collection: 'escalas', id: 's1', company_id: COMPANY_A, data: { data: day, freelaId: 'f1', confirmacao: 'sim', confirmacaoManual: true, confirmacaoEm: later } },
      { collection: 'escalas', id: 's2', company_id: COMPANY_A, data: { data: day, freelaId: 'f2', trocadoEm: later } }
    ],
    submissions: [{ id: 'old999', submittedAt: new Date().toISOString(), responses: [
      { questionId: 'H', answer: { e1: 's1', e2: 's2' } }, { questionId: 'Q1', answer: ['❌ Não vou'] }, { questionId: 'Q2', answer: ['❌ Não vou'] }] }]
  });
  try {
    const res = responseStub();
    await webhookHandler(signedRequest(event('old999')), res);
    assert.equal(res.statusCode, 200);
    assert.equal(backend.calls.merges.length, 0);
    assert.equal(backend.calls.notifications.length, 0);
  } finally { backend.restore(); }
});

test('reminders need the cron secret', async () => {
  const backend = withBackend();
  try {
    const res = responseStub();
    await remindersHandler({ method: 'GET', headers: { authorization: 'Bearer wrong' } }, res);
    assert.equal(res.statusCode, 401);
  } finally { backend.restore(); }
});

test('only unanswered shifts starting soon are due, each warned once', async () => {
  const now = new Date('2026-12-12T15:00:00.000Z'); // 12h in Brazil
  const row = (id, data) => ({ id, company_id: COMPANY_A, data: { freelaId: 'f1', data: '2026-12-12', ...data } });
  const due = dueShifts([
    row('soon', { inicio: '18:00' }),
    row('answered', { inicio: '18:00', confirmacao: 'sim' }),
    row('declined', { inicio: '18:00', confirmacao: 'nao' }),
    row('started', { inicio: '11:00' }),
    row('far', { data: '2026-12-14', inicio: '18:00' }),
    row('nobody', { inicio: '18:00', freelaId: '' })
  ], now, 24);
  assert.deepEqual(due.map(r => r.id), ['soon']);

  const day = daysFromNow(0);
  const soon = new Date(Date.now() + 3 * 3600_000 - 3 * 3600_000).toISOString().slice(11, 16);
  if (shiftStart({ data: day, inicio: soon }) <= new Date()) return; // near midnight: skip the integration half
  const backend = withBackend({
    docs: [
      { collection: 'escalas', id: 's1', company_id: COMPANY_A, data: { data: day, inicio: soon, funcao: 'Salão', freelaId: 'f1' } },
      { collection: 'freelas', id: 'f1', company_id: COMPANY_A, data: { nome: 'Bruno Lima' } }
    ]
  });
  try {
    const req = { method: 'GET', headers: { authorization: 'Bearer cron-secret' } };
    let res = responseStub();
    await remindersHandler(req, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(backend.calls.notifications.length, 1);
    assert.match(backend.calls.notifications[0].title, /Bruno Lima ainda não confirmou/);
    res = responseStub();
    await remindersHandler(req, res);
    assert.equal(backend.calls.notifications.length, 1, 'second run does not warn again');
  } finally { backend.restore(); }
});

const member = body => ({ method: 'POST', headers: { authorization: 'Bearer user-token' }, body });
const excesso = { motivo: 'Evento ou reserva grande', obs: '', por: 'Gestora Ana', em: '2026-12-14T10:00:00.000Z' };

test('over-limit alert is sent when the week really passes the limit', async () => {
  const backend = withBackend({
    settings: { weeklyLimit: 300 },
    docs: [
      { collection: 'escalas', id: 's1', company_id: COMPANY_A, data: { data: '2026-12-15', valor: 150, freelaId: 'f1' } },
      { collection: 'escalas', id: 's2', company_id: COMPANY_A, data: { data: '2026-12-17', valor: 120, freelaId: 'f2', presenca: 'faltou' } },
      { collection: 'escalas', id: 's3', company_id: COMPANY_A, data: { data: '2026-12-19', valor: 200, freelaId: 'f2', funcao: 'Salão', excesso } },
      { collection: 'freelas', id: 'f2', company_id: COMPANY_A, data: { nome: 'Carla Dias' } }
    ]
  });
  try {
    const res = responseStub();
    await limitHandler(member({ companyId: COMPANY_A, escalaIds: ['s3'] }), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(backend.calls.notifications.length, 1);
    const n = backend.calls.notifications[0];
    assert.equal(n.kind, 'over_limit');
    assert.match(n.title, /passou R\$\s?50,00/); // 150 + 200 (the absence does not count) = 350 of 300
    assert.match(n.body, /Evento ou reserva grande/);
    assert.match(n.body, /Gestora Ana marcou Carla Dias/);
  } finally { backend.restore(); }
});

test('over-limit alert is not sent when the week is within the limit', async () => {
  const backend = withBackend({
    settings: { weeklyLimit: 1000 },
    docs: [{ collection: 'escalas', id: 's3', company_id: COMPANY_A, data: { data: '2026-12-19', valor: 200, freelaId: 'f2', excesso } }]
  });
  try {
    const res = responseStub();
    await limitHandler(member({ companyId: COMPANY_A, escalaIds: ['s3'] }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(backend.calls.notifications.length, 0);
    const bad = responseStub();
    await limitHandler(member({ companyId: COMPANY_A, escalaIds: 'x' }), bad);
    assert.equal(bad.statusCode, 400);
  } finally { backend.restore(); }
});

test('week of a shift starts on Monday', () => {
  assert.equal(mondayOf('2026-12-14'), '2026-12-14');
  assert.equal(mondayOf('2026-12-20'), '2026-12-14');
  assert.equal(mondayOf('2027-01-01'), '2026-12-28');
});

test('push endpoint requires a signed-in person', async () => {
  const backend = withBackend();
  try {
    const res = responseStub();
    await pushHandler({ method: 'POST', headers: {}, body: { action: 'key' } }, res);
    assert.equal(res.statusCode, 401);
  } finally { backend.restore(); }
});

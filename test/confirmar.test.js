import { test } from 'node:test';
import assert from 'node:assert/strict';
import handler, { canAnswer } from '../api/confirmar.js';
import cHandler from '../api/c.js';

// Página de confirmação do freela (/confirmar/<código>) com um Supabase de mentira.
const COMPANY = '11111111-1111-4111-8111-111111111111';
const CODE = 'abc123xyz';
const FUTURE = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
const PAST = new Date(Date.now() - 3 * 86400_000).toISOString().slice(0, 10);
const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);

function withBackend({ semana = addDays(FUTURE, -1), escalas }) {
  const env = { SUPABASE_URL: 'https://test-project.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service-role', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' };
  const original = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  const docs = [
    { collection: 'links', id: CODE, company_id: COMPANY, data: { tipo: 'confirmar', freelaId: 'f1', semana } },
    { collection: 'links', id: 'tally00001', company_id: COMPANY, data: { url: 'https://tally.so/r/o9Ga4M?x=1' } },
    { collection: 'freelas', id: 'f1', company_id: COMPANY, data: { nome: 'taís fernanda lima rocha' } },
    ...escalas.map(e => ({ collection: 'escalas', company_id: COMPANY, ...e }))
  ];
  const merged = [], notified = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = decodeURIComponent(String(input));
    const method = init.method || 'GET';
    if (url.includes('/rest/v1/tratto_companies')) return Response.json([{ name: 'Tratto', settings: {} }]);
    if (url.includes('/rest/v1/rpc/merge_tratto_document_service')) {
      const b = JSON.parse(init.body); merged.push(b);
      const d = docs.find(x => x.collection === b.target_collection && x.id === b.target_id);
      Object.assign(d.data, b.changes);
      return Response.json(null);
    }
    if (url.includes('/rest/v1/tratto_notifications')) { notified.push(JSON.parse(init.body)); return new Response(null, { status: 201 }); }
    if (url.includes('/rest/v1/tratto_documents') && method === 'GET') {
      const collection = /collection=eq\.(\w+)/.exec(url)[1];
      let rows = docs.filter(d => d.collection === collection);
      const id = /[?&]id=eq\.([^&]+)/.exec(url); if (id) rows = rows.filter(d => d.id === id[1]);
      const co = /company_id=eq\.([^&]+)/.exec(url); if (co) rows = rows.filter(d => d.company_id === co[1]);
      const fr = /data->>freelaId=eq\.([^&]+)/.exec(url); if (fr) rows = rows.filter(d => d.data.freelaId === fr[1]);
      const gte = /data->>data=gte\.([^&]+)/.exec(url); if (gte) rows = rows.filter(d => d.data.data >= gte[1]);
      const lte = /data->>data=lte\.([^&]+)/.exec(url); if (lte) rows = rows.filter(d => d.data.data <= lte[1]);
      return Response.json(rows.map(({ id: i, company_id, data }) => ({ id: i, company_id, data })));
    }
    throw new Error('Unexpected upstream request: ' + method + ' ' + url);
  };
  return { docs, merged, notified, restore() { globalThis.fetch = originalFetch; for (const [k, v] of Object.entries(original)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } } };
}
function resStub() {
  return { statusCode: 200, headers: {}, status(c) { this.statusCode = c; return this; }, setHeader(n, v) { this.headers[n] = v; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; }, end() { return this; } };
}
const call = async body => { const res = resStub(); await handler({ method: 'POST', headers: {}, body }, res); return res; };

test('confirmar: pode responder só até o início do turno', () => {
  assert.equal(canAnswer({ data: FUTURE, inicio: '18:00' }), true);
  assert.equal(canAnswer({ data: PAST, inicio: '18:00' }), false);
  assert.equal(canAnswer({ data: 'x' }), false);
});

test('confirmar: mostra os turnos da semana da pessoa, sem faltas nem turnos de outros', async () => {
  const b = withBackend({ escalas: [
    { id: 'e1', data: { freelaId: 'f1', data: FUTURE, inicio: '18:00', fim: '23:00', funcao: 'Salão', valor: 120, confirmacao: 'sim' } },
    { id: 'e2', data: { freelaId: 'f2', data: FUTURE, inicio: '18:00', fim: '23:00', funcao: 'Bar' } },
    { id: 'e3', data: { freelaId: 'f1', data: FUTURE, inicio: '10:00', fim: '15:00', presenca: 'faltou' } },
    { id: 'e4', data: { freelaId: 'f1', data: addDays(FUTURE, 14), inicio: '10:00', fim: '15:00' } }
  ] });
  try {
    const res = await call({ code: CODE, action: 'ver' });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.nome, 'Taís Fernanda');
    assert.equal(res.body.empresa, 'Tratto');
    assert.deepEqual(res.body.turnos.map(t => [t.id, t.resposta, t.aberto, t.valor]), [['e1', 'sim', true, 120]]);
  } finally { b.restore(); }
});

test('confirmar: resposta grava no turno, como resposta pelo link, e avisa a equipe', async () => {
  const b = withBackend({ escalas: [{ id: 'e1', data: { freelaId: 'f1', data: FUTURE, inicio: '18:00', fim: '23:00', funcao: 'Salão', confirmacao: 'sim', confirmacaoManual: true } }] });
  try {
    const res = await call({ code: CODE, action: 'responder', escalaId: 'e1', resposta: 'nao' });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.turno.resposta, 'nao');
    assert.equal(b.merged.length, 1);
    assert.equal(b.merged[0].target_company, COMPANY);
    assert.equal(b.merged[0].changes.confirmacao, 'nao');
    assert.equal(b.merged[0].changes.confirmacaoManual, false);
    assert.equal(b.notified.length, 1);
    assert.match(b.notified[0].title, /Taís Fernanda avisou que não vai/);
  } finally { b.restore(); }
});

test('confirmar: não aceita turno de outra pessoa, turno já começado nem resposta inválida', async () => {
  const b = withBackend({ semana: addDays(PAST, -1), escalas: [
    { id: 'e1', data: { freelaId: 'f1', data: PAST, inicio: '18:00', fim: '23:00' } },
    { id: 'e2', data: { freelaId: 'f2', data: PAST, inicio: '18:00', fim: '23:00' } }
  ] });
  try {
    assert.equal((await call({ code: CODE, action: 'responder', escalaId: 'e2', resposta: 'sim' })).statusCode, 404);
    assert.equal((await call({ code: CODE, action: 'responder', escalaId: 'e1', resposta: 'sim' })).statusCode, 409);
    assert.equal((await call({ code: CODE, action: 'responder', escalaId: 'e1', resposta: 'talvez' })).statusCode, 400);
    assert.equal((await call({ code: 'naoexiste1', action: 'ver' })).statusCode, 404);
    assert.equal((await call({ code: 'tally00001', action: 'ver' })).statusCode, 404);
    assert.equal((await call({ code: '../x', action: 'ver' })).statusCode, 404);
    assert.equal(b.merged.length, 0);
  } finally { b.restore(); }
});

test('link curto: novos vão para /confirmar, antigos continuam no Tally', async () => {
  const b = withBackend({ escalas: [] });
  try {
    let res = resStub(); await cHandler({ query: { code: CODE } }, res);
    assert.equal(res.statusCode, 302); assert.equal(res.headers.Location, '/confirmar/' + CODE);
    res = resStub(); await cHandler({ query: { code: 'tally00001' } }, res);
    assert.equal(res.statusCode, 302); assert.match(res.headers.Location, /^https:\/\/tally\.so\/r\//);
  } finally { b.restore(); }
});

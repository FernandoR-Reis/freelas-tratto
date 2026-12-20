import assert from 'node:assert/strict';
import { test } from 'node:test';
import emailHandler from '../api/email.js';
import tallyHandler from '../api/tally.js';
import teamHandler from '../api/team.js';
import companiesHandler from '../api/companies.js';

const COMPANY_A = '11111111-1111-4111-8111-111111111111';
const COMPANY_B = '22222222-2222-4222-8222-222222222222';

function responseStub() {
  return {
    statusCode: 200,
    headers: {},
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
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

/**
 * Fake Supabase + upstream APIs. The signed-in caller is `user-1`, who belongs only
 * to COMPANY_A with `role`. `extra(url, init)` handles anything else the test needs.
 */
function withBackend({ role = 'member', settings = {}, shiftIds = [], extra } = {}) {
  const restoreEnv = withEnv({
    SUPABASE_URL: 'https://test-project.supabase.co',
    SUPABASE_ANON_KEY: 'test-anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role',
    APP_URL: 'https://app.example.com'
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = init.method || 'GET';
    calls.push({ url, method, body: init.body });
    if (url.endsWith('/auth/v1/user')) {
      return Response.json({ id: 'user-1', email: 'team@example.com', user_metadata: { name: 'Team Member' } });
    }
    if (url.includes('/rest/v1/tratto_members') && method === 'GET' && url.includes('select=role')) {
      return Response.json(url.includes(`company_id=eq.${COMPANY_A}`) ? [{ role }] : []);
    }
    if (url.includes('/rest/v1/tratto_companies') && method === 'GET' && url.includes('select=settings')) {
      return Response.json(url.includes(`id=eq.${COMPANY_A}`) ? [{ settings }] : []);
    }
    if (url.includes('/rest/v1/tratto_documents') && method === 'GET') {
      return Response.json(url.includes(`company_id=eq.${COMPANY_A}`) ? shiftIds.map(id => ({ id })) : []);
    }
    const handled = extra && await extra(url, init, method);
    if (handled) return handled;
    throw new Error('Unexpected upstream request: ' + method + ' ' + url);
  };
  return {
    calls,
    restore() { globalThis.fetch = originalFetch; restoreEnv(); }
  };
}

const post = (body, auth = true) => ({ method: 'POST', headers: auth ? { authorization: 'Bearer user-token' } : {}, body });

test('company endpoints reject unauthenticated requests before contacting providers', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Unauthenticated request reached an upstream API'); };
  try {
    for (const handler of [emailHandler, tallyHandler, teamHandler]) {
      const res = responseStub();
      await handler(post({ companyId: COMPANY_A }, false), res);
      assert.equal(res.statusCode, 401);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a member of one company cannot use another company (e-mail, Tally, team)', async () => {
  const backend = withBackend({ role: 'admin' });
  try {
    for (const [handler, body] of [
      [emailHandler, { companyId: COMPANY_B, kind: 'payment', subject: 'x', text: 'x', html: '<p>x</p>' }],
      [tallyHandler, { companyId: COMPANY_B, startDate: '2026-11-01' }],
      [teamHandler, { companyId: COMPANY_B, action: 'list' }]
    ]) {
      const res = responseStub();
      await handler(post(body), res);
      assert.equal(res.statusCode, 403);
    }
    assert.ok(!backend.calls.some(c => /brevo|tally\.so|\/auth\/v1\/admin/.test(c.url)), 'no provider reached for a foreign company');
  } finally {
    backend.restore();
  }
});

test('requests without a valid company id are rejected', async () => {
  const backend = withBackend();
  try {
    const res = responseStub();
    await emailHandler(post({ companyId: 'not-a-uuid', kind: 'payment' }), res);
    assert.equal(res.statusCode, 400);
  } finally {
    backend.restore();
  }
});

test('e-mail goes only to the recipients saved for the caller company', async () => {
  const restoreKeys = withEnv({ BREVO_API_KEY: 'xkeysib-test', EMAIL_FROM: 'sender@example.com' });
  let sentMail, brevoHeaders;
  const backend = withBackend({
    settings: { paymentTo: ['finance@a.example'], paymentCc: ['boss@a.example', 'not-an-email'] },
    extra: async (url, init) => {
      if (url !== 'https://api.brevo.com/v3/smtp/email') return null;
      brevoHeaders = init.headers; sentMail = JSON.parse(init.body);
      return Response.json({ messageId: 'm-1' }, { status: 201 });
    }
  });
  try {
    const res = responseStub();
    await emailHandler(post({ companyId: COMPANY_A, kind: 'payment', subject: 'Pagamento', text: 'Resumo', html: '<p>Resumo</p>', to: ['attacker@example.com'] }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(brevoHeaders['api-key'], 'xkeysib-test');
    assert.deepEqual(sentMail.to, [{ email: 'finance@a.example' }]);
    assert.deepEqual(sentMail.cc.map(c => c.email), ['boss@a.example']);
    assert.doesNotMatch(JSON.stringify(sentMail), /attacker@example\.com/);
  } finally {
    backend.restore(); restoreKeys();
  }
});

test('e-mail without configured recipients asks to configure the company', async () => {
  const restoreKeys = withEnv({ BREVO_API_KEY: 'xkeysib-test', EMAIL_FROM: 'sender@example.com' });
  const backend = withBackend({ settings: {} });
  try {
    const res = responseStub();
    await emailHandler(post({ companyId: COMPANY_A, kind: 'analysis', subject: 'A', text: 'A', html: '<p>A</p>' }), res);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /Empresa/);
  } finally {
    backend.restore(); restoreKeys();
  }
});

test('Tally returns only submissions for the caller company shifts', async () => {
  const restoreKeys = withEnv({ TALLY_API_KEY: 'tally-secret', TALLY_FORM_ID: 'o9Ga4M' });
  let tallyRequest;
  const own = { id: 'sub-a', responses: [{ questionId: 'h', answer: { nome: 'Ana', e1: 'shift-a1' } }] };
  const foreign = { id: 'sub-b', responses: [{ questionId: 'h', answer: { nome: 'Bia', e1: 'shift-b1' } }] };
  const viaHidden = { id: 'sub-c', responses: [], hiddenFields: { e2: 'shift-a2' } };
  const backend = withBackend({
    shiftIds: ['shift-a1', 'shift-a2'],
    extra: async (url, init) => {
      if (!url.startsWith('https://api.tally.so/')) return null;
      tallyRequest = { url, init };
      return Response.json({ questions: [{ id: 'q1' }], submissions: [own, foreign, viaHidden], hasMore: false });
    }
  });
  try {
    const res = responseStub();
    await tallyHandler(post({ companyId: COMPANY_A, startDate: '2026-11-01', page: 2 }), res);
    assert.equal(res.statusCode, 200);
    assert.match(tallyRequest.url, /\/forms\/o9Ga4M\/submissions\?/);
    assert.equal(tallyRequest.init.headers.Authorization, 'Bearer tally-secret');
    assert.deepEqual(res.body.submissions.map(s => s.id), ['sub-a', 'sub-c']);
    assert.doesNotMatch(JSON.stringify(res.body), /Bia|shift-b1/);

    const invalid = responseStub();
    await tallyHandler(post({ companyId: COMPANY_A, startDate: '2026-11-01', page: 6 }), invalid);
    assert.equal(invalid.statusCode, 400);
  } finally {
    backend.restore(); restoreKeys();
  }
});

const COMPANY_C = '33333333-3333-4333-8333-333333333333';
const isSelect = (url, cols) => url.includes('select=' + cols.join('%2C')) || url.includes('select=' + cols.join(','));

/** Team mock: the caller (user-1) is admin of `adminOf`; user-2 is a member of COMPANY_A (+ `user2In`). */
function teamMock({ adminOf = [COMPANY_A], user2In = [] } = {}) {
  return (url, init, method) => {
    if (url.includes('/rest/v1/tratto_members') && method === 'GET') {
      if (url.includes('user_id=eq.user-1') && url.includes('role=eq.admin')) return Response.json(adminOf.map(id => ({ company_id: id })));
      if (isSelect(url, ['email', 'name'])) return Response.json([{ email: 'ana@example.com', name: 'Ana' }]);
      if (url.includes('user_id=eq.user-2')) return Response.json([COMPANY_A, ...user2In].map(id => ({ company_id: id, role: 'member' })));
    }
    if (url.includes('/rest/v1/tratto_companies') && method === 'GET' && isSelect(url, ['id', 'name'])) {
      return Response.json(adminOf.map(id => ({ id, name: 'Empresa ' + id[0] })));
    }
    return teamExtra(url, init, method);
  };
}

function teamExtra(url, init, method) {
  if (url.includes('/rest/v1/tratto_members') && method === 'GET') {
    if (url.includes('role=eq.admin')) return Response.json([{ company_id: COMPANY_A }]);
    if (isSelect(url, ['user_id', 'company_id'])) return Response.json([]);
    return Response.json([{ user_id: 'user-1', email: 'team@example.com', name: 'Team', role: 'admin' }]);
  }
  if (url.includes('/rest/v1/tratto_companies') && method === 'GET' && isSelect(url, ['id', 'name'])) {
    return Response.json([{ id: COMPANY_A, name: 'Empresa A' }]);
  }
  if (url.includes('/rest/v1/tratto_members')) return new Response(null, { status: 201 });
  if (url.includes('/rest/v1/tratto_companies') && method === 'GET') return Response.json([{ name: 'Empresa A' }]);
  if (url.includes('/auth/v1/admin/users') && method === 'GET') {
    return Response.json({ users: [{ id: 'user-1', email: 'team@example.com', last_sign_in_at: '2026-11-01T00:00:00Z' }], aud: 'authenticated' });
  }
  if (url.includes('/auth/v1/invite')) return Response.json({ id: 'new-user', email: 'new@example.com', user_metadata: { name: 'Nova' } });
  return null;
}

test('team endpoint is admin-only', async () => {
  const backend = withBackend({ role: 'member', extra: teamExtra });
  try {
    const res = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'invite', email: 'x@example.com' }), res);
    assert.equal(res.statusCode, 403);
    assert.ok(!backend.calls.some(c => c.url.includes('/auth/v1/invite')), 'non-admin must not reach the invite API');
  } finally {
    backend.restore();
  }
});

test('admin invite adds the new account to the admin company only', async () => {
  const backend = withBackend({ role: 'admin', extra: teamExtra });
  try {
    const res = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'invite', email: ' New@Example.com ', name: 'Nova' }), res);
    assert.equal(res.statusCode, 200);
    const inviteCall = backend.calls.find(c => c.url.includes('/auth/v1/invite'));
    const invite = JSON.parse(inviteCall.body);
    assert.equal(invite.email, 'new@example.com');
    assert.equal(invite.data.company, 'Empresa A');
    assert.match(inviteCall.url, /redirect_to=https%3A%2F%2Fapp\.example\.com/);
    const grant = backend.calls.find(c => c.url.includes('tratto_members') && c.method === 'POST');
    const row = JSON.parse(grant.body);
    assert.equal(row.user_id, 'new-user');
    assert.equal(row.company_id, COMPANY_A);
    assert.equal(row.role, 'member');
    assert.ok(backend.calls.filter(c => c.url.includes('/rest/v1/tratto_members') && c.method === 'GET' && isSelect(c.url, ['user_id', 'email', 'name', 'role']))
      .every(c => c.url.includes(`company_id=eq.${COMPANY_A}`)), 'member list is filtered by company');
  } finally {
    backend.restore();
  }
});

test('admin cannot remove themselves', async () => {
  const backend = withBackend({ role: 'admin', extra: teamExtra });
  try {
    const res = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'remove', userId: 'user-1' }), res);
    assert.equal(res.statusCode, 400);
    assert.ok(!backend.calls.some(c => c.method === 'DELETE'));
  } finally {
    backend.restore();
  }
});

test('admin can promote another member, only inside the admin company', async () => {
  const backend = withBackend({
    role: 'admin',
    extra: (url, init, method) => {
      if (url.includes('/rest/v1/tratto_members') && method === 'PATCH') return Response.json([{ email: 'ana@example.com' }]);
      return teamExtra(url, init, method);
    }
  });
  try {
    const res = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'role', userId: 'user-2', role: 'admin' }), res);
    assert.equal(res.statusCode, 200);
    const patch = backend.calls.find(c => c.method === 'PATCH');
    assert.deepEqual(JSON.parse(patch.body), { role: 'admin' });
    assert.match(patch.url, new RegExp(`company_id=eq\\.${COMPANY_A}`));
    assert.match(patch.url, /user_id=eq\.user-2/);

    const invalid = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'role', userId: 'user-2', role: 'owner' }), invalid);
    assert.equal(invalid.statusCode, 400);
    const self = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'role', userId: 'user-1', role: 'member' }), self);
    assert.equal(self.statusCode, 400);
    assert.equal(backend.calls.filter(c => c.method === 'PATCH').length, 1, 'invalid and self changes never reach the database');
  } finally {
    backend.restore();
  }
});

test('a member cannot change permissions', async () => {
  const backend = withBackend({ role: 'member', extra: teamExtra });
  try {
    const res = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'role', userId: 'user-1', role: 'admin' }), res);
    assert.equal(res.statusCode, 403);
    assert.ok(!backend.calls.some(c => c.method === 'PATCH'));
  } finally {
    backend.restore();
  }
});

test('admin gives a member access to another of their companies without e-mail', async () => {
  const backend = withBackend({ role: 'admin', extra: teamMock({ adminOf: [COMPANY_A, COMPANY_C] }) });
  try {
    const res = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'access', userId: 'user-2', companyIds: [COMPANY_A, COMPANY_C] }), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const insert = backend.calls.find(c => c.url.includes('tratto_members') && c.method === 'POST');
    assert.deepEqual(JSON.parse(insert.body).map(r => [r.company_id, r.user_id, r.role]), [[COMPANY_C, 'user-2', 'member']]);
    assert.ok(!backend.calls.some(c => /\/auth\/v1\/(invite|recover)/.test(c.url)), 'no e-mail sent');
    assert.deepEqual(res.body.companies.map(c => c.id), [COMPANY_A, COMPANY_C]);
  } finally {
    backend.restore();
  }
});

test('admin cannot grant a company where they are not admin, nor leave someone without any company', async () => {
  const backend = withBackend({ role: 'admin', extra: teamMock({ adminOf: [COMPANY_A, COMPANY_C] }) });
  try {
    const foreign = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'access', userId: 'user-2', companyIds: [COMPANY_A, COMPANY_B] }), foreign);
    assert.equal(foreign.statusCode, 403);
    const none = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'access', userId: 'user-2', companyIds: [] }), none);
    assert.equal(none.statusCode, 400);
    const inviteForeign = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'invite', email: 'x@example.com', companyIds: [COMPANY_B] }), inviteForeign);
    assert.equal(inviteForeign.statusCode, 403);
    assert.ok(!backend.calls.some(c => ['POST', 'DELETE'].includes(c.method) || c.url.includes('/auth/v1/invite')), 'nothing written');
  } finally {
    backend.restore();
  }
});

test('admin can drop the current company while keeping another one', async () => {
  const mock = teamMock({ adminOf: [COMPANY_A, COMPANY_C], user2In: [COMPANY_C] });
  const backend = withBackend({ role: 'admin', extra: (url, init, method) => method === 'DELETE' ? new Response(null, { status: 204 }) : mock(url, init, method) });
  try {
    const res = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'access', userId: 'user-2', companyIds: [COMPANY_C] }), res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    const del = backend.calls.find(c => c.method === 'DELETE');
    assert.match(del.url, /user_id=eq\.user-2/);
    assert.match(del.url, new RegExp(COMPANY_A));
    assert.doesNotMatch(del.url, new RegExp(COMPANY_C));
    assert.ok(!backend.calls.some(c => c.url.includes('tratto_members') && c.method === 'POST'), 'nothing added');
  } finally {
    backend.restore();
  }
});

test('removing access to another company deletes only that membership', async () => {
  const mock = teamMock({ adminOf: [COMPANY_A, COMPANY_C], user2In: [COMPANY_C] });
  const backend = withBackend({ role: 'admin', extra: (url, init, method) => method === 'DELETE' ? new Response(null, { status: 204 }) : mock(url, init, method) });
  try {
    const res = responseStub();
    await teamHandler(post({ companyId: COMPANY_A, action: 'access', userId: 'user-2', companyIds: [COMPANY_A] }), res);
    assert.equal(res.statusCode, 200);
    const del = backend.calls.find(c => c.method === 'DELETE');
    assert.match(del.url, /user_id=eq\.user-2/);
    assert.match(del.url, new RegExp(COMPANY_C));
    assert.doesNotMatch(del.url, new RegExp(COMPANY_A));
  } finally {
    backend.restore();
  }
});

test('company sign-up ignores bots and validates input', async () => {
  const backend = withBackend();
  try {
    const bot = responseStub();
    await companiesHandler(post({ action: 'signup', company: 'Spam', name: 'Bot', email: 'bot@example.com', website: 'http://spam' }, false), bot);
    assert.equal(bot.statusCode, 200);
    const invalid = responseStub();
    await companiesHandler(post({ action: 'signup', company: 'A', name: 'Ana', email: 'ana@example.com' }, false), invalid);
    assert.equal(invalid.statusCode, 400);
    assert.ok(!backend.calls.some(c => /\/auth\/v1\/invite|tratto_companies/.test(c.url)), 'nothing created');
  } finally {
    backend.restore();
  }
});

test('company sign-up creates the company with the new person as its admin', async () => {
  const backend = withBackend({
    extra: async (url, init, method) => {
      if (url.includes('/rest/v1/tratto_companies') && method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'content-range': '*/0' } });
      }
      if (url.includes('/auth/v1/invite')) return Response.json({ id: 'owner-1', email: 'owner@b.example', user_metadata: {} });
      if (url.includes('/rest/v1/tratto_companies') && method === 'POST') return Response.json({ id: COMPANY_B, name: 'Bistrô B' }, { status: 201 });
      if (url.includes('/rest/v1/tratto_members') && method === 'POST') return new Response(null, { status: 201 });
      return null;
    }
  });
  try {
    const res = responseStub();
    await companiesHandler(post({ action: 'signup', company: 'Bistrô B', name: 'Dona B', email: 'Owner@B.example' }, false), res);
    assert.equal(res.statusCode, 200);
    const invite = JSON.parse(backend.calls.find(c => c.url.includes('/auth/v1/invite')).body);
    assert.equal(invite.email, 'owner@b.example');
    assert.equal(invite.data.signup, true);
    const member = JSON.parse(backend.calls.find(c => c.url.includes('tratto_members') && c.method === 'POST').body);
    assert.equal(member.company_id, COMPANY_B);
    assert.equal(member.user_id, 'owner-1');
    assert.equal(member.role, 'admin');
  } finally {
    backend.restore();
  }
});

test('endpoints reject unsupported methods', async () => {
  for (const handler of [emailHandler, tallyHandler, teamHandler, companiesHandler]) {
    const res = responseStub();
    await handler({ method: 'GET', headers: {} }, res);
    assert.equal(res.statusCode, 405);
    assert.equal(res.headers.Allow, 'POST');
  }
});

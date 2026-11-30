import assert from 'node:assert/strict';
import { test } from 'node:test';
import emailHandler from '../api/email.js';
import tallyHandler from '../api/tally.js';
import teamHandler from '../api/team.js';

function responseStub() {
  return {
    statusCode: 200,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; },
    json(body) { this.body = body; return this; }
  };
}

function withIntegrationAuth(fetchHandler) {
  const originalFetch = globalThis.fetch;
  const keys = ['SUPABASE_URL', 'SUPABASE_ANON_KEY'];
  const originalEnv = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.SUPABASE_URL = 'https://test-project.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'test-anon-key';
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/auth/v1/user')) {
      return Response.json({id:'user-1',email:'team@example.com',user_metadata:{full_name:'Team Member'}});
    }
    if (url.endsWith('/rest/v1/rpc/is_tratto_allowed')) return Response.json(true);
    return fetchHandler(url, init);
  };
  return () => {
    globalThis.fetch = originalFetch;
    for (const [key,value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

test('email and Tally endpoints reject unauthenticated requests before contacting providers', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Unauthenticated request reached an upstream API'); };
  try {
    for (const handler of [emailHandler, tallyHandler]) {
      const res = responseStub();
      await handler({ method: 'POST', headers: {}, body: {} }, res);
      assert.equal(res.statusCode, 401);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('email endpoint sends through Brevo only to configured recipients', async () => {
  const keys = {
    BREVO_API_KEY:'xkeysib-test',
    EMAIL_FROM:'sender@example.com'
  };
  const originalEnv = Object.fromEntries(Object.keys(keys).map(key => [key,process.env[key]]));
  Object.assign(process.env,keys);
  let brevoRequest, sentMail;
  const restore = withIntegrationAuth(async (url,init) => {
    if (url !== 'https://api.brevo.com/v3/smtp/email') throw new Error('Unexpected upstream request: ' + url);
    brevoRequest = init;
    sentMail = JSON.parse(init.body);
    return Response.json({messageId:'message-1'},{status:201});
  });
  try {
    const res = responseStub();
    await emailHandler({
      method:'POST',
      headers:{authorization:'Bearer test-user-token'},
      body:{kind:'payment',subject:'Pagamento da semana',text:'Resumo',html:'<p>Resumo</p>',to:['attacker@example.com']}
    },res);
    assert.equal(res.statusCode,200);
    assert.equal(brevoRequest.headers['api-key'],'xkeysib-test');
    assert.equal(sentMail.sender.email,'sender@example.com');
    assert.deepEqual(sentMail.to,[{email:'tatiana.feltran@ativosassessoria.com'}]);
    assert.deepEqual(sentMail.cc.map(c => c.email),['joao.zippy@gmail.com','fernando.zippy4@gmail.com','pedrot.zippy@gmail.com']);
    assert.doesNotMatch(JSON.stringify(sentMail),/attacker@example\.com/);
  } finally {
    restore();
    for (const [key,value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('Tally endpoint keeps API credentials server-side and bounds pagination', async () => {
  const keys = {TALLY_API_KEY:'tally-secret',TALLY_FORM_ID:'o9Ga4M'};
  const originalEnv = Object.fromEntries(Object.keys(keys).map(key => [key,process.env[key]]));
  Object.assign(process.env,keys);
  let tallyRequest;
  const restore = withIntegrationAuth(async (url,init) => {
    tallyRequest = {url,init};
    return Response.json({questions:[],submissions:[],hasMore:false});
  });
  try {
    const res = responseStub();
    await tallyHandler({
      method:'POST',
      headers:{authorization:'Bearer test-user-token'},
      body:{startDate:'2026-11-01',page:2}
    },res);
    assert.equal(res.statusCode,200);
    assert.match(tallyRequest.url,/\/forms\/o9Ga4M\/submissions\?/);
    assert.match(tallyRequest.url,/filter=completed/);
    assert.equal(tallyRequest.init.headers.Authorization,'Bearer tally-secret');

    const invalid = responseStub();
    await tallyHandler({
      method:'POST',
      headers:{authorization:'Bearer test-user-token'},
      body:{startDate:'2026-11-01',page:6}
    },invalid);
    assert.equal(invalid.statusCode,400);
  } finally {
    restore();
    for (const [key,value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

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

const TEAM_ENV = {
  SUPABASE_SERVICE_ROLE_KEY:'service-role',
  APP_URL:'https://app.example.com'
};

// Stubs Supabase for /api/team: the caller is approved, and `role` decides whether they are admin.
function withTeamBackend(role, calls) {
  return withIntegrationAuth(async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ url, method, body: init.body });
    if (url.includes('/rest/v1/tratto_access_requests') && method === 'GET' && url.includes('select=role')) {
      return Response.json({ role });
    }
    if (url.includes('/rest/v1/tratto_access_requests') && method === 'GET') {
      return Response.json([{ user_id:'user-1', email:'team@example.com', name:'Team', status:'approved', role }]);
    }
    if (url.includes('/rest/v1/tratto_access_requests')) return new Response(null, { status: 201 });
    if (url.includes('/auth/v1/admin/users') && method === 'GET') {
      return Response.json({ users:[{ id:'user-1', email:'team@example.com', last_sign_in_at:'2026-11-01T00:00:00Z' }], aud:'authenticated' });
    }
    if (url.includes('/auth/v1/invite')) {
      return Response.json({ id:'new-user', email:'new@example.com', user_metadata:{ name:'Nova' } });
    }
    throw new Error('Unexpected upstream request: ' + method + ' ' + url);
  });
}

test('team endpoint is admin-only', async () => {
  const restoreEnv = withEnv(TEAM_ENV);
  const calls = [];
  const restore = withTeamBackend('member', calls);
  try {
    const res = responseStub();
    await teamHandler({ method:'POST', headers:{ authorization:'Bearer user-token' }, body:{ action:'invite', email:'x@example.com' } }, res);
    assert.equal(res.statusCode, 403);
    assert.ok(!calls.some(c => c.url.includes('/auth/v1/invite')), 'non-admin must not reach the invite API');
  } finally {
    restore();
    restoreEnv();
  }
});

test('admin invite sends a Supabase invite and grants access to the new account', async () => {
  const restoreEnv = withEnv(TEAM_ENV);
  const calls = [];
  const restore = withTeamBackend('admin', calls);
  try {
    const res = responseStub();
    await teamHandler({ method:'POST', headers:{ authorization:'Bearer user-token' }, body:{ action:'invite', email:' New@Example.com ', name:'Nova' } }, res);
    assert.equal(res.statusCode, 200);
    const inviteCall = calls.find(c => c.url.includes('/auth/v1/invite'));
    assert.ok(inviteCall, 'invite API called');
    const invite = JSON.parse(inviteCall.body);
    assert.equal(invite.email, 'new@example.com');
    assert.match(inviteCall.url, /redirect_to=https%3A%2F%2Fapp\.example\.com/);
    const grant = calls.find(c => c.url.includes('tratto_access_requests') && c.method === 'POST');
    const row = JSON.parse(grant.body);
    assert.equal(row.user_id, 'new-user');
    assert.equal(row.status, 'approved');
    assert.equal(row.role, 'member');
    assert.ok(Array.isArray(res.body.members));
  } finally {
    restore();
    restoreEnv();
  }
});

test('admin cannot remove themselves', async () => {
  const restoreEnv = withEnv(TEAM_ENV);
  const calls = [];
  const restore = withTeamBackend('admin', calls);
  try {
    const res = responseStub();
    await teamHandler({ method:'POST', headers:{ authorization:'Bearer user-token' }, body:{ action:'remove', userId:'user-1' } }, res);
    assert.equal(res.statusCode, 400);
    assert.ok(!calls.some(c => c.method === 'DELETE'));
  } finally {
    restore();
    restoreEnv();
  }
});


test('email and Tally endpoints reject unsupported methods', async () => {
  for (const handler of [emailHandler, tallyHandler]) {
    const res = responseStub();
    await handler({ method: 'GET', headers: {} }, res);
    assert.equal(res.statusCode, 405);
    assert.equal(res.headers.Allow, 'POST');
  }
});

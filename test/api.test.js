import assert from 'node:assert/strict';
import { test } from 'node:test';
import emailHandler from '../api/email.js';
import tallyHandler from '../api/tally.js';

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

test('email endpoint sends through Gmail only to configured recipients', async () => {
  const keys = {
    GOOGLE_CLIENT_ID:'google-client',
    GOOGLE_CLIENT_SECRET:'google-secret',
    GMAIL_REFRESH_TOKEN:'refresh-token',
    GMAIL_SENDER_EMAIL:'sender@example.com'
  };
  const originalEnv = Object.fromEntries(Object.keys(keys).map(key => [key,process.env[key]]));
  Object.assign(process.env,keys);
  let gmailRequest;
  const restore = withIntegrationAuth(async (url,init) => {
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({access_token:'access-token'});
    if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
      gmailRequest = JSON.parse(init.body);
      return Response.json({id:'message-1'});
    }
    throw new Error('Unexpected upstream request: ' + url);
  });
  try {
    const res = responseStub();
    await emailHandler({
      method:'POST',
      headers:{authorization:'Bearer test-user-token'},
      body:{kind:'payment',subject:'Pagamento da semana',text:'Resumo',html:'<p>Resumo</p>'}
    },res);
    assert.equal(res.statusCode,200);
    const raw = Buffer.from(gmailRequest.raw,'base64url').toString('utf8');
    assert.match(raw,/To: tatiana\.feltran@ativosassessoria\.com/);
    assert.match(raw,/Cc: joao\.zippy@gmail\.com, fernando\.zippy4@gmail\.com, pedrot\.zippy@gmail\.com/);
    assert.doesNotMatch(raw,/attacker@example\.com/);
  } finally {
    restore();
    for (const [key,value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('Tally endpoint keeps API credentials server-side and bounds pagination', async () => {
  const keys = {TALLY_API_KEY:'tally-secret',TALLY_FORM_ID:'rDaPoN'};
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
    assert.match(tallyRequest.url,/\/forms\/rDaPoN\/submissions\?/);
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

test('email and Tally endpoints reject unsupported methods', async () => {
  for (const handler of [emailHandler, tallyHandler]) {
    const res = responseStub();
    await handler({ method: 'GET', headers: {} }, res);
    assert.equal(res.statusCode, 405);
    assert.equal(res.headers.Allow, 'POST');
  }
});

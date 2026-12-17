const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server');
const { mapPolicies } = require('../lib/providers');

function iso(daysFromNow) {
  return new Date(Date.now() + daysFromNow * 864e5).toISOString().slice(0, 10);
}

async function start(opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coi-'));
  const server = createApp({ dataDir, ...opts }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (p, method = 'GET', body) => {
    const res = await fetch(base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  return { server, call, dataDir };
}

test('compliance: missing, deficient, expiring, compliant, expired', async () => {
  const { server, call } = await start();
  try {
    const sub = (await call('/companies', 'POST', { name: 'Acme Electric', trade: 'Electrical' })).body;
    const proj = (await call('/projects', 'POST', {
      name: 'Main St Tower',
      companyIds: [sub.id],
      requirements: [{ coverageType: 'General Liability', minEachOccurrence: '1,000,000', additionalInsured: true }],
    })).body;
    assert.equal(proj.requirements[0].minEachOccurrence, 1000000);

    let d = (await call('/dashboard')).body;
    assert.equal(d.companies[0].status, 'missing');

    const cert = (await call('/certificates', 'POST', { companyId: sub.id, coverageType: 'General Liability', expirationDate: iso(200), eachOccurrence: '500000', additionalInsured: true })).body;
    d = (await call('/dashboard')).body;
    assert.equal(d.companies[0].status, 'deficient');
    assert.match(d.companies[0].checks[0].problems[0], /below required/);

    await call('/certificates/' + cert.id, 'PUT', { eachOccurrence: 1000000, expirationDate: iso(10) });
    d = (await call('/dashboard')).body;
    assert.equal(d.companies[0].status, 'expiring');

    await call('/certificates/' + cert.id, 'PUT', { expirationDate: iso(300) });
    d = (await call('/dashboard')).body;
    assert.equal(d.companies[0].status, 'compliant');
    assert.equal(d.counts.compliant, 1);

    await call('/certificates/' + cert.id, 'PUT', { expirationDate: iso(-1) });
    d = (await call('/dashboard')).body;
    assert.equal(d.companies[0].status, 'expired');
  } finally {
    server.close();
  }
});

test('certificate file upload and download', async () => {
  const { server, call } = await start();
  try {
    const sub = (await call('/companies', 'POST', { name: 'Beta Concrete' })).body;
    const data = Buffer.from('%PDF-1.4 fake').toString('base64');
    const cert = (await call('/certificates', 'POST', { companyId: sub.id, coverageType: 'General Liability', expirationDate: iso(90), file: { name: 'coi.pdf', type: 'application/pdf', data: 'data:application/pdf;base64,' + data } })).body;
    assert.equal(cert.fileName, 'coi.pdf');
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/certificates/${cert.id}/file`);
    assert.equal(await res.text(), '%PDF-1.4 fake');
  } finally {
    server.close();
  }
});

test('insurer connection: key is encrypted, masked, sent correctly, and policies sync', async () => {
  let seen;
  const fakeFetch = async (url, opts) => {
    seen = { url, headers: opts.headers };
    return new Response(JSON.stringify({ data: { items: [
      { pid: 'p1', num: 'GL-1', lob: 'CGL', exp: '2027-05-01', lim: { occ: 1000000 } },
      { pid: 'p2', num: 'WC-9', lob: 'Workers Comp', exp: '2027-02-01', lim: { occ: 500000 } },
    ] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const { server, call, dataDir } = await start({ fetchImpl: fakeFetch });
  try {
    const conn = (await call('/connections', 'POST', {
      name: 'Carrier', provider: 'generic-rest', apiKey: 'sk_live_supersecret1234',
      config: { baseUrl: 'https://api.example-insurer.test/v1/', policiesPath: 'policies', authType: 'header', authHeader: 'X-Api-Key',
        fieldMap: { list: 'data.items', externalId: 'pid', policyNumber: 'num', coverageType: 'lob', expirationDate: 'exp', eachOccurrence: 'lim.occ' } },
    })).body;
    assert.equal(conn.apiKeyMasked, '••••1234');
    assert.equal(conn.apiKeyEnc, undefined);
    const raw = fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8');
    assert.ok(!raw.includes('supersecret'), 'key must not be stored in plain text');

    const sync = (await call(`/connections/${conn.id}/sync`, 'POST')).body;
    assert.deepEqual([sync.added, sync.updated], [2, 0]);
    assert.equal(seen.headers['X-Api-Key'], 'sk_live_supersecret1234');
    assert.equal(seen.url, 'https://api.example-insurer.test/v1/policies');

    const pols = (await call('/policies')).body;
    assert.deepEqual(pols.map((p) => p.coverageType).sort(), ['General Liability', "Workers' Compensation"]);

    const again = (await call(`/connections/${conn.id}/sync`, 'POST')).body;
    assert.deepEqual([again.added, again.updated], [0, 2]);
  } finally {
    server.close();
  }
});

test('insurer errors are reported, not thrown', async () => {
  const fakeFetch = async () => new Response('unauthorized', { status: 401 });
  const { server, call } = await start({ fetchImpl: fakeFetch });
  try {
    const conn = (await call('/connections', 'POST', { name: 'Bad', provider: 'generic-rest', apiKey: 'x', config: { baseUrl: 'https://x.test' } })).body;
    const r = await call(`/connections/${conn.id}/sync`, 'POST');
    assert.equal(r.status, 502);
    assert.match(r.body.error, /401/);
    const list = (await call('/connections')).body;
    assert.match(list[0].lastError, /401/);
  } finally {
    server.close();
  }
});

test('mapPolicies handles a bare array response', () => {
  const out = mapPolicies([{ policy_number: 'A1', line_of_business: 'Auto', expiration_date: '2027-01-01T00:00:00Z' }], { list: '' });
  assert.equal(out[0].coverageType, 'Automobile Liability');
  assert.equal(out[0].expirationDate, '2027-01-01');
});

test('health check answers without the site password', async () => {
  process.env.APP_PASSWORD = 'pw-for-test';
  const { server } = await start();
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(base + '/healthz')).status, 200);
    assert.equal((await fetch(base + '/api/meta')).status, 401);
  } finally {
    server.close();
    delete process.env.APP_PASSWORD;
  }
});

test('sign-in page: wrong password refused, right password (with stray spaces) gives a session cookie', async () => {
  process.env.APP_PASSWORD = 'pw-for-test';
  const { server } = await start();
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const page = await fetch(base + '/', { redirect: 'manual' });
    assert.equal(page.status, 303);
    assert.equal(page.headers.get('location'), '/login');
    assert.equal(page.headers.get('www-authenticate'), null); // no browser pop-up
    const form = (pw) => fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=' + encodeURIComponent(pw) });
    assert.equal((await form('nope')).status, 401);
    const ok = await form('  pw-for-test ');
    assert.equal(ok.status, 303);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(base + '/api/companies', { headers: { cookie } })).status, 200);
    assert.equal((await fetch(base + '/api/companies', { headers: { cookie: cookie.slice(0, -2) + 'xx' } })).status, 401);
    assert.equal((await fetch(base + '/api/companies', { headers: { authorization: 'Basic ' + Buffer.from('any:pw-for-test').toString('base64') } })).status, 200);
  } finally {
    server.close();
    delete process.env.APP_PASSWORD;
  }
});

test('connection errors explain what to fix', async () => {
  let seenUrl;
  let reply = () => new Response('<html>Welcome</html>', { status: 200 });
  const fakeFetch = async (url) => { seenUrl = url; return reply(); };
  const { server, call } = await start({ fetchImpl: fakeFetch });
  try {
    const noUrl = await call('/connections', 'POST', { name: 'X', provider: 'generic-rest', apiKey: 'k', config: {} });
    assert.equal(noUrl.status, 400);
    assert.match(noUrl.body.error, /API address/);

    const conn = (await call('/connections', 'POST', { name: 'X', provider: 'generic-rest', apiKey: 'secretkey99', config: { baseUrl: 'https://api.ins.test/v1', policiesPath: '/policies', authType: 'query' } })).body;
    let r = await call(`/connections/${conn.id}/test`, 'POST');
    assert.equal(seenUrl.split('?')[0], 'https://api.ins.test/v1/policies', 'keeps the /v1 part of the base URL');
    assert.match(r.body.error, /web page, not API data/);
    assert.ok(!r.body.error.includes('secretkey99'), 'never echoes the key');
    assert.match((await call('/connections')).body[0].lastError, /web page/);

    reply = () => new Response('{"error":"bad key secretkey99"}', { status: 401 });
    r = await call(`/connections/${conn.id}/test`, 'POST');
    assert.match(r.body.error, /turned down the API key/);
    assert.ok(!r.body.error.includes('secretkey99'));

    reply = () => new Response('{"results":[]}', { status: 200 });
    r = await call(`/connections/${conn.id}/test`, 'POST');
    assert.match(r.body.error, /no "policies" list.*results/);

    reply = () => { throw new TypeError('fetch failed'); };
    r = await call(`/connections/${conn.id}/test`, 'POST');
    assert.match(r.body.error, /Couldn't connect/);
  } finally {
    server.close();
  }
});

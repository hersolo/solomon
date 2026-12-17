// Runs only when TEST_DATABASE_URL points at a throwaway Postgres database.
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { createApp } = require('../server');
const { Store } = require('../lib/store');
const { openPostgres } = require('../lib/pg');

const url = process.env.TEST_DATABASE_URL;

async function boot() {
  const pg = await openPostgres(url);
  const db = new Store(null, { backend: pg, initial: await pg.loadDb() });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coi-pg-'));
  const server = createApp({ dataDir, db, files: pg.files }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const stop = async () => { server.close(); await pg.close(); };
  return { base, stop };
}

test('data and certificate files survive a restart when stored in Postgres', { skip: !url && 'set TEST_DATABASE_URL' }, async () => {
  const setup = await openPostgres(url);
  await setup.saveDb({});
  await setup.close();

  let app = await boot();
  const post = (p, body) => fetch(app.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const sub = await post('/companies', { name: 'Acme Electric' });
  const pdf = Buffer.from('%PDF-1.4 test certificate');
  const cert = await post('/certificates', {
    companyId: sub.id, coverageType: 'General Liability', expirationDate: '2030-01-01',
    file: { name: 'coi.pdf', type: 'application/pdf', data: pdf.toString('base64') },
  });
  await app.stop();

  app = await boot();
  try {
    const companies = await fetch(app.base + '/companies').then((r) => r.json());
    assert.deepEqual(companies.map((c) => c.name), ['Acme Electric']);
    const file = await fetch(`${app.base}/certificates/${cert.id}/file`);
    assert.equal(file.status, 200);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
    assert.equal((await fetch(`${app.base}/certificates/${cert.id}`, { method: 'DELETE' })).status, 204);
    assert.equal((await fetch(`${app.base}/certificates/${cert.id}/file`)).status, 404);
  } finally {
    await app.stop();
  }
});

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { FileStore } = require('./lib/store');
const { makeVault, mask } = require('./lib/secrets');
const { PROVIDERS, COVERAGE_TYPES, DEFAULT_MAP } = require('./lib/providers');
const { evaluate } = require('./lib/compliance');
const { isSignedIn, makeSessionCookie, clearSessionCookie, loginPage, sameText } = require('./lib/auth');

// Uploaded certificate files on local disk. On Cloudflare the same three methods are
// backed by Workers KV instead (see worker.js).
function diskFiles(filesDir) {
  fs.mkdirSync(filesDir, { recursive: true });
  return {
    put: (id, buf) => fs.promises.writeFile(path.join(filesDir, id), buf),
    get: (id) => fs.promises.readFile(path.join(filesDir, id)).catch(() => null),
    del: (id) => fs.promises.rm(path.join(filesDir, id), { force: true }),
  };
}

// Options let the hosting environment plug in its own pieces:
//   db       storage (FileStore by default, D1Store on Cloudflare)
//   files    certificate file storage (disk by default, KV on Cloudflare)
//   secret   APP_SECRET, the passphrase that encrypts insurer API keys
//   password APP_PASSWORD, the site password
//   secureCookies  mark the sign-in cookie HTTPS-only
//   serveStatic  whether Express serves public/ (Cloudflare serves it from its own asset store)
function createApp({
  dataDir = process.env.DATA_DIR || path.join(__dirname, 'data'),
  fetchImpl,
  db,
  files,
  secret = process.env.APP_SECRET,
  password = process.env.APP_PASSWORD,
  serveStatic = true,
  secureCookies = process.env.NODE_ENV === 'production', // HTTPS-only cookie when the site is online
} = {}) {
  db = db || new FileStore(dataDir);
  files = files || diskFiles(path.join(dataDir, 'files'));
  const vault = makeVault(dataDir, secret);

  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // Health check for the hosting provider. Sits before the password gate and reveals nothing.
  app.get('/healthz', (req, res) => res.send('ok'));

  // Optional password gate: set APP_PASSWORD to require it. /login shows a sign-in page.
  if (password) {
    app.get('/login', (req, res) => res.type('html').send(loginPage()));
    app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
      if (!sameText(req.body && req.body.password, password)) {
        return res.status(401).type('html').send(loginPage('That password is not right. Try again.'));
      }
      res.set('Set-Cookie', makeSessionCookie(password, secret, { secure: secureCookies }));
      res.redirect(303, '/');
    });
    app.get('/logout', (req, res) => {
      res.set('Set-Cookie', clearSessionCookie());
      res.redirect(303, '/login');
    });
    app.use((req, res, next) => {
      if (isSignedIn(req.headers, password, secret)) return next();
      if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Please sign in again' });
      res.redirect(303, '/login');
    });
  }

  if (serveStatic) app.use(express.static(path.join(__dirname, 'public')));
  // Express 4 doesn't catch errors thrown by async handlers on its own.
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  const pickFields = (body, fields) => Object.fromEntries(fields.filter((f) => f in body).map((f) => [f, body[f]]));
  const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(/[$,]/g, '')));

  // ---- meta ----
  app.get('/api/meta', (req, res) => {
    res.json({
      coverageTypes: COVERAGE_TYPES,
      providers: Object.values(PROVIDERS).map((p) => ({ id: p.id, name: p.name })),
      defaultFieldMap: DEFAULT_MAP,
    });
  });

  app.get('/api/dashboard', wrap(async (req, res) => {
    // The compliance check works on a plain snapshot of the three collections it needs.
    const [companies, projects, certificates, policies] = await Promise.all(
      ['companies', 'projects', 'certificates', 'policies'].map((c) => db.all(c)),
    );
    const snapshot = { companies, projects, certificates };
    const result = evaluate({ all: (c) => snapshot[c] });
    res.json({ ...result, projectCount: projects.length, policyCount: policies.length });
  }));

  // ---- companies (subcontractors / vendors) ----
  const COMPANY_FIELDS = ['name', 'trade', 'contactName', 'email', 'phone', 'address', 'notes'];
  app.get('/api/companies', wrap(async (req, res) => res.json(await db.all('companies'))));
  app.post('/api/companies', wrap(async (req, res) => {
    if (!req.body.name) return res.status(400).json({ error: 'Name is required' });
    res.status(201).json(await db.insert('companies', pickFields(req.body, COMPANY_FIELDS)));
  }));
  app.put('/api/companies/:id', wrap(async (req, res) => {
    const row = await db.update('companies', req.params.id, pickFields(req.body, COMPANY_FIELDS));
    row ? res.json(row) : res.sendStatus(404);
  }));
  app.delete('/api/companies/:id', wrap(async (req, res) => {
    const id = req.params.id;
    const certs = (await db.all('certificates')).filter((c) => c.companyId === id);
    for (const c of certs) await deleteFile(c.fileId);
    await db.removeWhere('certificates', (c) => c.companyId === id);
    // Take the company off any project it was assigned to.
    for (const p of await db.all('projects')) {
      if ((p.companyIds || []).includes(id)) await db.update('projects', p.id, { companyIds: p.companyIds.filter((x) => x !== id) });
    }
    (await db.remove('companies', id)) ? res.sendStatus(204) : res.sendStatus(404);
  }));

  // ---- projects ----
  const cleanReqs = (reqs) =>
    (Array.isArray(reqs) ? reqs : [])
      .filter((r) => r && r.coverageType)
      .map((r) => ({
        coverageType: r.coverageType,
        minEachOccurrence: num(r.minEachOccurrence),
        minAggregate: num(r.minAggregate),
        additionalInsured: !!r.additionalInsured,
        waiverOfSubrogation: !!r.waiverOfSubrogation,
      }));
  const projectBody = (b) => {
    const out = pickFields(b, ['name', 'number', 'address', 'status', 'startDate', 'endDate']);
    if ('requirements' in b) out.requirements = cleanReqs(b.requirements);
    if ('companyIds' in b) out.companyIds = Array.isArray(b.companyIds) ? b.companyIds : [];
    return out;
  };
  app.get('/api/projects', wrap(async (req, res) => res.json(await db.all('projects'))));
  app.post('/api/projects', wrap(async (req, res) => {
    if (!req.body.name) return res.status(400).json({ error: 'Name is required' });
    res.status(201).json(await db.insert('projects', { status: 'Active', requirements: [], companyIds: [], ...projectBody(req.body) }));
  }));
  app.put('/api/projects/:id', wrap(async (req, res) => {
    const row = await db.update('projects', req.params.id, projectBody(req.body));
    row ? res.json(row) : res.sendStatus(404);
  }));
  app.delete('/api/projects/:id', wrap(async (req, res) => ((await db.remove('projects', req.params.id)) ? res.sendStatus(204) : res.sendStatus(404))));

  // ---- certificates of insurance ----
  const CERT_FIELDS = ['companyId', 'coverageType', 'carrier', 'policyNumber', 'effectiveDate', 'expirationDate', 'producer', 'notes'];
  function certBody(b) {
    const out = pickFields(b, CERT_FIELDS);
    for (const f of ['eachOccurrence', 'aggregate']) if (f in b) out[f] = num(b[f]);
    for (const f of ['additionalInsured', 'waiverOfSubrogation']) if (f in b) out[f] = !!b[f];
    return out;
  }
  // The browser sends the PDF as base64 text inside the JSON body.
  async function saveFile(file) {
    if (!file || !file.data) return {};
    const fileId = crypto.randomUUID();
    const buf = Buffer.from(String(file.data).replace(/^data:[^,]*,/, ''), 'base64');
    await files.put(fileId, buf);
    return { fileId, fileName: String(file.name || 'certificate.pdf').slice(0, 200), fileType: String(file.type || 'application/pdf') };
  }
  async function deleteFile(fileId) {
    if (fileId && /^[0-9a-f-]{36}$/.test(fileId)) await files.del(fileId);
  }
  app.get('/api/certificates', wrap(async (req, res) => {
    const list = await db.all('certificates');
    res.json(req.query.companyId ? list.filter((c) => c.companyId === req.query.companyId) : list);
  }));
  app.post('/api/certificates', wrap(async (req, res) => {
    const b = certBody(req.body);
    if (!b.companyId || !(await db.get('companies', b.companyId))) return res.status(400).json({ error: 'Pick a company' });
    if (!b.coverageType || !b.expirationDate) return res.status(400).json({ error: 'Coverage type and expiration date are required' });
    res.status(201).json(await db.insert('certificates', { ...b, ...(await saveFile(req.body.file)) }));
  }));
  app.put('/api/certificates/:id', wrap(async (req, res) => {
    const existing = await db.get('certificates', req.params.id);
    if (!existing) return res.sendStatus(404);
    const patch = certBody(req.body);
    if (req.body.file && req.body.file.data) {
      Object.assign(patch, await saveFile(req.body.file));
      await deleteFile(existing.fileId);
    }
    res.json(await db.update('certificates', req.params.id, patch));
  }));
  app.delete('/api/certificates/:id', wrap(async (req, res) => {
    const c = await db.get('certificates', req.params.id);
    if (!c) return res.sendStatus(404);
    await deleteFile(c.fileId);
    await db.remove('certificates', c.id);
    res.sendStatus(204);
  }));
  app.get('/api/certificates/:id/file', wrap(async (req, res) => {
    const c = await db.get('certificates', req.params.id);
    if (!c || !c.fileId) return res.sendStatus(404);
    const buf = await files.get(c.fileId);
    if (!buf) return res.sendStatus(404);
    res.type(c.fileType || 'application/pdf');
    res.set('Content-Disposition', `inline; filename="${c.fileName.replace(/"/g, '')}"`);
    res.send(Buffer.from(buf));
  }));

  // ---- insurer connections (API keys) ----
  const publicConn = (c) => {
    const { apiKeyEnc, ...rest } = c;
    return { ...rest, apiKeyMasked: c.apiKeyHint || '' };
  };
  const connBody = (b) => {
    const out = pickFields(b, ['name', 'provider', 'carrierName']);
    if (b.config && typeof b.config === 'object') {
      const cfg = pickFields(b.config, ['baseUrl', 'policiesPath', 'authType', 'authHeader', 'authQueryParam', 'accountId', 'accountParam', 'nextPagePath']);
      if (b.config.fieldMap && typeof b.config.fieldMap === 'object') cfg.fieldMap = b.config.fieldMap;
      out.config = cfg;
    }
    if (b.apiKey) {
      out.apiKeyEnc = vault.encrypt(b.apiKey);
      out.apiKeyHint = mask(b.apiKey);
    }
    return out;
  };
  app.get('/api/connections', wrap(async (req, res) => res.json((await db.all('connections')).map(publicConn))));
  app.post('/api/connections', wrap(async (req, res) => {
    const b = connBody(req.body);
    if (!b.name) return res.status(400).json({ error: 'Name is required' });
    if (!PROVIDERS[b.provider]) return res.status(400).json({ error: 'Unknown provider' });
    if (b.provider !== 'demo' && !b.apiKeyEnc) return res.status(400).json({ error: 'API key is required' });
    if (b.provider === 'generic-rest' && !(b.config && b.config.baseUrl)) return res.status(400).json({ error: "Enter your insurer's API address (base URL). Your insurer gives it to you with the key." });
    res.status(201).json(publicConn(await db.insert('connections', { config: {}, lastSync: null, lastError: null, ...b })));
  }));
  app.put('/api/connections/:id', wrap(async (req, res) => {
    const row = await db.update('connections', req.params.id, connBody(req.body));
    row ? res.json(publicConn(row)) : res.sendStatus(404);
  }));
  app.delete('/api/connections/:id', wrap(async (req, res) => {
    await db.removeWhere('policies', (p) => p.connectionId === req.params.id);
    (await db.remove('connections', req.params.id)) ? res.sendStatus(204) : res.sendStatus(404);
  }));

  async function pull(conn) {
    const provider = PROVIDERS[conn.provider];
    const key = conn.apiKeyEnc ? vault.decrypt(conn.apiKeyEnc) : '';
    return provider.fetchPolicies(conn, key, fetchImpl);
  }
  app.post('/api/connections/:id/test', wrap(async (req, res) => {
    const conn = await db.get('connections', req.params.id);
    if (!conn) return res.sendStatus(404);
    try {
      const policies = await pull(conn);
      await db.update('connections', conn.id, { lastError: null });
      res.json({ ok: true, count: policies.length, sample: policies.slice(0, 3) });
    } catch (e) {
      // Keep the reason on the connection so it stays on screen, not only in a pop-up.
      await db.update('connections', conn.id, { lastError: e.message });
      res.status(502).json({ ok: false, error: e.message });
    }
  }));
  app.post('/api/connections/:id/sync', wrap(async (req, res) => {
    const conn = await db.get('connections', req.params.id);
    if (!conn) return res.sendStatus(404);
    let pulled;
    try {
      pulled = await pull(conn);
    } catch (e) {
      await db.update('connections', conn.id, { lastError: e.message });
      return res.status(502).json({ ok: false, error: e.message });
    }
    const existing = (await db.all('policies')).filter((p) => p.connectionId === conn.id);
    let added = 0;
    let updated = 0;
    for (const p of pulled) {
      const match = existing.find((e) => e.externalId === p.externalId);
      if (match) {
        await db.update('policies', match.id, p);
        updated++;
      } else {
        await db.insert('policies', { ...p, connectionId: conn.id, source: conn.name });
        added++;
      }
    }
    const ids = new Set(pulled.map((p) => p.externalId));
    const removed = existing.filter((e) => !ids.has(e.externalId)).length;
    await db.removeWhere('policies', (p) => p.connectionId === conn.id && !ids.has(p.externalId));
    await db.update('connections', conn.id, { lastSync: new Date().toISOString(), lastError: null });
    res.json({ ok: true, added, updated, removed });
  }));

  // ---- your own policies (synced from insurer or entered by hand) ----
  const POLICY_FIELDS = ['policyNumber', 'coverageType', 'carrier', 'insuredName', 'effectiveDate', 'expirationDate', 'status', 'notes'];
  app.get('/api/policies', wrap(async (req, res) => res.json(await db.all('policies'))));
  app.post('/api/policies', wrap(async (req, res) => {
    const b = pickFields(req.body, POLICY_FIELDS);
    for (const f of ['eachOccurrence', 'aggregate', 'premium']) if (f in req.body) b[f] = num(req.body[f]);
    if (!b.policyNumber) return res.status(400).json({ error: 'Policy number is required' });
    res.status(201).json(await db.insert('policies', { ...b, connectionId: null, source: 'Manual' }));
  }));
  app.delete('/api/policies/:id', wrap(async (req, res) => ((await db.remove('policies', req.params.id)) ? res.sendStatus(204) : res.sendStatus(404))));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  return app;
}

// Running with Node (your computer or any server): data goes in DATA_DIR.
// On Cloudflare, worker.js is the entry point instead and this block doesn't run.
if (require.main === module) {
  if (process.env.NODE_ENV === 'production' && !process.env.APP_PASSWORD) {
    console.error('Refusing to start: set APP_PASSWORD before putting the site on the internet.');
    process.exit(1);
  }
  const port = Number(process.env.PORT) || 3000;
  createApp().listen(port, () => console.log(`COI Tracker running at http://localhost:${port}`));
}

module.exports = { createApp };

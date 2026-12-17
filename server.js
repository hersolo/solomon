const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { Store } = require('./lib/store');
const { makeVault, mask } = require('./lib/secrets');
const { PROVIDERS, COVERAGE_TYPES, DEFAULT_MAP } = require('./lib/providers');
const { evaluate } = require('./lib/compliance');

// Uploaded certificate files on local disk (the default when there's no database).
function diskFiles(filesDir) {
  fs.mkdirSync(filesDir, { recursive: true });
  return {
    put: (id, buf) => fs.promises.writeFile(path.join(filesDir, id), buf),
    get: (id) => fs.promises.readFile(path.join(filesDir, id)).catch(() => null),
    del: (id) => fs.promises.rm(path.join(filesDir, id), { force: true }),
  };
}

function createApp({ dataDir = process.env.DATA_DIR || path.join(__dirname, 'data'), fetchImpl, db, files } = {}) {
  db = db || new Store(dataDir);
  files = files || diskFiles(path.join(dataDir, 'files'));
  const vault = makeVault(dataDir);

  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // Health check for the hosting provider. Sits before the password gate and reveals nothing.
  app.get('/healthz', (req, res) => res.send('ok'));

  // Optional password gate: set APP_PASSWORD to require it (any username).
  if (process.env.APP_PASSWORD) {
    app.use((req, res, next) => {
      const [, b64] = (req.headers.authorization || '').split(' ');
      const pass = b64 ? Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':') : '';
      const a = Buffer.from(pass);
      const b = Buffer.from(process.env.APP_PASSWORD);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return next();
      res.set('WWW-Authenticate', 'Basic realm="COI Tracker"').status(401).send('Password required');
    });
  }

  app.use(express.static(path.join(__dirname, 'public')));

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

  app.get('/api/dashboard', (req, res) => {
    const result = evaluate(db);
    const policies = db.all('policies');
    res.json({ ...result, projectCount: db.all('projects').length, policyCount: policies.length });
  });

  // ---- companies (subcontractors / vendors) ----
  const COMPANY_FIELDS = ['name', 'trade', 'contactName', 'email', 'phone', 'address', 'notes'];
  app.get('/api/companies', (req, res) => res.json(db.all('companies')));
  app.post('/api/companies', (req, res) => {
    if (!req.body.name) return res.status(400).json({ error: 'Name is required' });
    res.status(201).json(db.insert('companies', pickFields(req.body, COMPANY_FIELDS)));
  });
  app.put('/api/companies/:id', (req, res) => {
    const row = db.update('companies', req.params.id, pickFields(req.body, COMPANY_FIELDS));
    row ? res.json(row) : res.sendStatus(404);
  });
  app.delete('/api/companies/:id', (req, res) => {
    const id = req.params.id;
    for (const c of db.all('certificates').filter((c) => c.companyId === id)) deleteFile(c.fileId);
    db.removeWhere('certificates', (c) => c.companyId === id);
    for (const p of db.all('projects')) p.companyIds = (p.companyIds || []).filter((x) => x !== id);
    db.remove('companies', id) ? res.sendStatus(204) : res.sendStatus(404);
  });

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
  app.get('/api/projects', (req, res) => res.json(db.all('projects')));
  app.post('/api/projects', (req, res) => {
    if (!req.body.name) return res.status(400).json({ error: 'Name is required' });
    res.status(201).json(db.insert('projects', { status: 'Active', requirements: [], companyIds: [], ...projectBody(req.body) }));
  });
  app.put('/api/projects/:id', (req, res) => {
    const row = db.update('projects', req.params.id, projectBody(req.body));
    row ? res.json(row) : res.sendStatus(404);
  });
  app.delete('/api/projects/:id', (req, res) => (db.remove('projects', req.params.id) ? res.sendStatus(204) : res.sendStatus(404)));

  // ---- certificates of insurance ----
  const CERT_FIELDS = ['companyId', 'coverageType', 'carrier', 'policyNumber', 'effectiveDate', 'expirationDate', 'producer', 'notes'];
  function certBody(b) {
    const out = pickFields(b, CERT_FIELDS);
    for (const f of ['eachOccurrence', 'aggregate']) if (f in b) out[f] = num(b[f]);
    for (const f of ['additionalInsured', 'waiverOfSubrogation']) if (f in b) out[f] = !!b[f];
    return out;
  }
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
  // Express 4 doesn't catch errors from async handlers on its own.
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  app.get('/api/certificates', (req, res) => {
    const list = db.all('certificates');
    res.json(req.query.companyId ? list.filter((c) => c.companyId === req.query.companyId) : list);
  });
  app.post('/api/certificates', wrap(async (req, res) => {
    const b = certBody(req.body);
    if (!b.companyId || !db.get('companies', b.companyId)) return res.status(400).json({ error: 'Pick a company' });
    if (!b.coverageType || !b.expirationDate) return res.status(400).json({ error: 'Coverage type and expiration date are required' });
    res.status(201).json(db.insert('certificates', { ...b, ...(await saveFile(req.body.file)) }));
  }));
  app.put('/api/certificates/:id', wrap(async (req, res) => {
    const existing = db.get('certificates', req.params.id);
    if (!existing) return res.sendStatus(404);
    const patch = certBody(req.body);
    if (req.body.file && req.body.file.data) {
      Object.assign(patch, await saveFile(req.body.file));
      await deleteFile(existing.fileId);
    }
    res.json(db.update('certificates', req.params.id, patch));
  }));
  app.delete('/api/certificates/:id', wrap(async (req, res) => {
    const c = db.get('certificates', req.params.id);
    if (!c) return res.sendStatus(404);
    await deleteFile(c.fileId);
    db.remove('certificates', c.id);
    res.sendStatus(204);
  }));
  app.get('/api/certificates/:id/file', wrap(async (req, res) => {
    const c = db.get('certificates', req.params.id);
    if (!c || !c.fileId) return res.sendStatus(404);
    const buf = await files.get(c.fileId);
    if (!buf) return res.sendStatus(404);
    res.type(c.fileType || 'application/pdf');
    res.set('Content-Disposition', `inline; filename="${c.fileName.replace(/"/g, '')}"`);
    res.send(buf);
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
  app.get('/api/connections', (req, res) => res.json(db.all('connections').map(publicConn)));
  app.post('/api/connections', (req, res) => {
    const b = connBody(req.body);
    if (!b.name) return res.status(400).json({ error: 'Name is required' });
    if (!PROVIDERS[b.provider]) return res.status(400).json({ error: 'Unknown provider' });
    if (b.provider !== 'demo' && !b.apiKeyEnc) return res.status(400).json({ error: 'API key is required' });
    res.status(201).json(publicConn(db.insert('connections', { config: {}, lastSync: null, lastError: null, ...b })));
  });
  app.put('/api/connections/:id', (req, res) => {
    const row = db.update('connections', req.params.id, connBody(req.body));
    row ? res.json(publicConn(row)) : res.sendStatus(404);
  });
  app.delete('/api/connections/:id', (req, res) => {
    db.removeWhere('policies', (p) => p.connectionId === req.params.id);
    db.remove('connections', req.params.id) ? res.sendStatus(204) : res.sendStatus(404);
  });

  async function pull(conn) {
    const provider = PROVIDERS[conn.provider];
    const key = conn.apiKeyEnc ? vault.decrypt(conn.apiKeyEnc) : '';
    return provider.fetchPolicies(conn, key, fetchImpl);
  }
  app.post('/api/connections/:id/test', async (req, res) => {
    const conn = db.get('connections', req.params.id);
    if (!conn) return res.sendStatus(404);
    try {
      const policies = await pull(conn);
      res.json({ ok: true, count: policies.length, sample: policies.slice(0, 3) });
    } catch (e) {
      res.status(502).json({ ok: false, error: e.message });
    }
  });
  app.post('/api/connections/:id/sync', async (req, res) => {
    const conn = db.get('connections', req.params.id);
    if (!conn) return res.sendStatus(404);
    try {
      const pulled = await pull(conn);
      const existing = db.all('policies').filter((p) => p.connectionId === conn.id);
      let added = 0;
      let updated = 0;
      for (const p of pulled) {
        const match = existing.find((e) => e.externalId === p.externalId);
        if (match) {
          db.update('policies', match.id, p);
          updated++;
        } else {
          db.insert('policies', { ...p, connectionId: conn.id, source: conn.name });
          added++;
        }
      }
      const ids = new Set(pulled.map((p) => p.externalId));
      const removed = existing.filter((e) => !ids.has(e.externalId)).length;
      db.removeWhere('policies', (p) => p.connectionId === conn.id && !ids.has(p.externalId));
      db.update('connections', conn.id, { lastSync: new Date().toISOString(), lastError: null });
      res.json({ ok: true, added, updated, removed });
    } catch (e) {
      db.update('connections', conn.id, { lastError: e.message });
      res.status(502).json({ ok: false, error: e.message });
    }
  });

  // ---- your own policies (synced from insurer or entered by hand) ----
  const POLICY_FIELDS = ['policyNumber', 'coverageType', 'carrier', 'insuredName', 'effectiveDate', 'expirationDate', 'status', 'notes'];
  app.get('/api/policies', (req, res) => res.json(db.all('policies')));
  app.post('/api/policies', (req, res) => {
    const b = pickFields(req.body, POLICY_FIELDS);
    for (const f of ['eachOccurrence', 'aggregate', 'premium']) if (f in req.body) b[f] = num(req.body[f]);
    if (!b.policyNumber) return res.status(400).json({ error: 'Policy number is required' });
    res.status(201).json(db.insert('policies', { ...b, connectionId: null, source: 'Manual' }));
  });
  app.delete('/api/policies/:id', (req, res) => (db.remove('policies', req.params.id) ? res.sendStatus(204) : res.sendStatus(404)));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  return app;
}

async function main() {
  if (process.env.NODE_ENV === 'production' && !process.env.APP_PASSWORD) {
    throw new Error('Refusing to start: set APP_PASSWORD before putting the site on the internet.');
  }
  const opts = {};
  if (process.env.DATABASE_URL) {
    // Without APP_SECRET the key that encrypts insurer API keys would live on a disk the host throws away.
    if (!process.env.APP_SECRET) throw new Error('Refusing to start: DATABASE_URL needs APP_SECRET to be set too.');
    const { openPostgres } = require('./lib/pg');
    const pg = await openPostgres(process.env.DATABASE_URL);
    opts.db = new Store(null, { backend: pg, initial: await pg.loadDb() });
    opts.files = pg.files;
    const stop = () => pg.close().finally(() => process.exit(0));
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    console.log('Storing data in Postgres');
  }
  const port = Number(process.env.PORT) || 3000;
  createApp(opts).listen(port, () => console.log(`COI Tracker running at http://localhost:${port}`));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { createApp };

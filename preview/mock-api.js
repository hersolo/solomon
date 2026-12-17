/* In-browser stand-in for the server, used only by the clickable preview.
   It answers the same /api routes from memory, seeded with sample data. */
(() => {
  const { evaluate } = __mods.compliance;
  const { PROVIDERS, COVERAGE_TYPES, DEFAULT_MAP } = __mods.providers;
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));
  const now = () => new Date().toISOString();
  const data = { companies: [], projects: [], certificates: [], connections: [], policies: [] };
  const files = {};
  const db = {
    all: (c) => data[c],
    get: (c, id) => data[c].find((r) => r.id === id),
    insert: (c, r) => { const row = { id: uid(), createdAt: now(), updatedAt: now(), ...r }; data[c].push(row); return row; },
    update: (c, id, p) => { const r = db.get(c, id); if (r) Object.assign(r, p, { updatedAt: now() }); return r; },
    remove: (c, id) => { const n = data[c].length; data[c] = data[c].filter((r) => r.id !== id); return n !== data[c].length; },
  };
  const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(/[$,]/g, '')));
  const pick = (b, f) => Object.fromEntries(f.filter((k) => k in b).map((k) => [k, b[k]]));
  const reqs = (r) => (r || []).filter((x) => x.coverageType).map((x) => ({ coverageType: x.coverageType, minEachOccurrence: num(x.minEachOccurrence), minAggregate: num(x.minAggregate), additionalInsured: !!x.additionalInsured, waiverOfSubrogation: !!x.waiverOfSubrogation }));
  const certBody = (b) => {
    const o = pick(b, ['companyId', 'coverageType', 'carrier', 'policyNumber', 'effectiveDate', 'expirationDate', 'producer', 'notes']);
    for (const f of ['eachOccurrence', 'aggregate']) if (f in b) o[f] = num(b[f]);
    for (const f of ['additionalInsured', 'waiverOfSubrogation']) if (f in b) o[f] = !!b[f];
    if (b.file && b.file.data) { const id = uid(); files[id] = b.file.data; Object.assign(o, { fileId: id, fileName: b.file.name, fileType: b.file.type }); }
    return o;
  };
  const pubConn = ({ apiKeyEnc, ...c }) => ({ ...c, apiKeyMasked: c.apiKeyHint || '' });

  async function handle(method, path, body) {
    const [p, q] = path.split('?');
    const seg = p.split('/').filter(Boolean);
    const [col, id, action] = seg;
    if (col === 'meta') return { coverageTypes: COVERAGE_TYPES, providers: Object.values(PROVIDERS).map((x) => ({ id: x.id, name: x.name })), defaultFieldMap: DEFAULT_MAP };
    if (col === 'dashboard') return { ...evaluate(db), projectCount: data.projects.length, policyCount: data.policies.length };
    if (col === 'connections' && action) {
      const conn = db.get('connections', id);
      if (conn.provider !== 'demo') throw [502, 'The preview can only reach the demo insurer. Real insurer APIs work once the site runs on your server.'];
      const pulled = await PROVIDERS.demo.fetchPolicies(conn);
      if (action === 'test') return { ok: true, count: pulled.length };
      let added = 0, updated = 0;
      for (const pol of pulled) {
        const m = data.policies.find((e) => e.connectionId === id && e.externalId === pol.externalId);
        if (m) { Object.assign(m, pol); updated++; } else { db.insert('policies', { ...pol, connectionId: id, source: conn.name }); added++; }
      }
      db.update('connections', id, { lastSync: now(), lastError: null });
      return { ok: true, added, updated, removed: 0 };
    }
    if (method === 'GET') {
      if (col === 'connections') return data.connections.map(pubConn);
      if (col === 'certificates' && q) { const cid = new URLSearchParams(q).get('companyId'); return data.certificates.filter((c) => c.companyId === cid); }
      return data[col];
    }
    if (method === 'DELETE') {
      if (col === 'companies') { data.certificates = data.certificates.filter((c) => c.companyId !== id); data.projects.forEach((pr) => (pr.companyIds = pr.companyIds.filter((x) => x !== id))); }
      if (col === 'connections') data.policies = data.policies.filter((x) => x.connectionId !== id);
      db.remove(col, id); return null;
    }
    let rec;
    if (col === 'companies') { if (!body.name) throw [400, 'Name is required']; rec = pick(body, ['name', 'trade', 'contactName', 'email', 'phone', 'address', 'notes']); }
    if (col === 'projects') { if (method === 'POST' && !body.name) throw [400, 'Name is required']; rec = { ...pick(body, ['name', 'number', 'address', 'status', 'startDate']), requirements: reqs(body.requirements), companyIds: body.companyIds || [] }; }
    if (col === 'certificates') { rec = certBody(body); if (method === 'POST' && (!rec.coverageType || !rec.expirationDate)) throw [400, 'Coverage type and expiration date are required']; }
    if (col === 'policies') { rec = pick(body, ['policyNumber', 'coverageType', 'carrier', 'effectiveDate', 'expirationDate']); for (const f of ['eachOccurrence', 'aggregate', 'premium']) rec[f] = num(body[f]); rec.source = 'Manual'; if (!rec.policyNumber) throw [400, 'Policy number is required']; }
    if (col === 'connections') {
      rec = { ...pick(body, ['name', 'provider', 'carrierName']), config: body.config || {} };
      if (body.apiKey) { rec.apiKeyEnc = 'x'; rec.apiKeyHint = '••••' + String(body.apiKey).slice(-4); }
      if (method === 'POST' && rec.provider !== 'demo' && !body.apiKey) throw [400, 'API key is required'];
    }
    return method === 'POST' ? db.insert(col, rec) : db.update(col, id, rec);
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    if (typeof url !== 'string' || !url.startsWith('/api')) return realFetch(url, opts);
    try {
      const out = await handle(opts.method || 'GET', url.slice(4), opts.body ? JSON.parse(opts.body) : {});
      return out === null ? new Response(null, { status: 204 }) : new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
    } catch (e) {
      const [status, msg] = Array.isArray(e) ? e : [500, e.message];
      return new Response(JSON.stringify({ error: msg }), { status });
    }
  };
  // The preview frame blocks confirm() dialogs; treat them as "yes".
  window.confirm = () => true;
  // Uploaded files open from memory instead of the server.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="/api/certificates/"]');
    if (!a) return;
    e.preventDefault();
    const c = data.certificates.find((x) => x.id === a.getAttribute('href').split('/')[3]);
    if (c && files[c.fileId]) { const w = document.createElement('a'); w.href = files[c.fileId]; w.target = '_blank'; w.click(); }
  }, true);

  // ---- sample data (same as scripts/seed.js) ----
  const iso = (d) => { const t = new Date(Date.now() + d * 864e5); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
  const S = {};
  for (const [name, trade, contactName, email] of [
    ['Ridgeline Electric', 'Electrical', 'Maria Lopez', 'maria@ridgeline.example'],
    ['Summit Concrete', 'Concrete', 'Dan Whitaker', 'dan@summitconcrete.example'],
    ['BlueLine Plumbing', 'Plumbing', 'Priya Shah', 'priya@blueline.example'],
    ['Ironworks Steel', 'Structural steel', 'Tom Becker', 'tom@ironworks.example'],
    ['Clearview Glazing', 'Glazing', 'Ana Ruiz', 'ana@clearview.example'],
  ]) S[name] = db.insert('companies', { name, trade, contactName, email });
  let n = 401200;
  const cert = (co, type, days, occ, agg, ai, wos, carrier) => db.insert('certificates', { companyId: S[co].id, coverageType: type, carrier, policyNumber: type.slice(0, 2).toUpperCase() + '-' + n++, effectiveDate: iso(days - 365), expirationDate: iso(days), eachOccurrence: occ, aggregate: agg, additionalInsured: ai, waiverOfSubrogation: wos });
  const GL = 'General Liability', WC = "Workers' Compensation", AU = 'Automobile Liability';
  cert('Ridgeline Electric', GL, 210, 1e6, 2e6, true, true, 'Sample Casualty Co.'); cert('Ridgeline Electric', WC, 190, 1e6, null, false, true, 'Sample Comp Mutual'); cert('Ridgeline Electric', AU, 240, 1e6, null, true, false, 'Sample Auto Ins.');
  cert('Summit Concrete', GL, 18, 1e6, 2e6, true, true, 'Sample Casualty Co.'); cert('Summit Concrete', WC, 150, 1e6, null, false, true, 'Sample Comp Mutual'); cert('Summit Concrete', AU, 120, 1e6, null, true, false, 'Sample Auto Ins.');
  cert('BlueLine Plumbing', GL, 160, 5e5, 1e6, true, true, 'Sample Casualty Co.'); cert('BlueLine Plumbing', WC, 300, 1e6, null, false, true, 'Sample Comp Mutual');
  cert('Ironworks Steel', GL, -12, 1e6, 2e6, true, true, 'Sample Casualty Co.'); cert('Ironworks Steel', WC, 80, 1e6, null, false, true, 'Sample Comp Mutual'); cert('Ironworks Steel', AU, 80, 1e6, null, true, false, 'Sample Auto Ins.');
  const R = reqs([
    { coverageType: GL, minEachOccurrence: 1e6, minAggregate: 2e6, additionalInsured: true, waiverOfSubrogation: true },
    { coverageType: AU, minEachOccurrence: 1e6, additionalInsured: true },
    { coverageType: WC, minEachOccurrence: 1e6, waiverOfSubrogation: true },
  ]);
  db.insert('projects', { name: 'Harbor View Medical Office', number: '24-108', address: '400 Harbor Blvd', status: 'Active', startDate: iso(-90), requirements: R, companyIds: Object.values(S).slice(0, 4).map((s) => s.id) });
  db.insert('projects', { name: 'Oak Street Residences', number: '25-012', address: '1200 Oak St', status: 'Pre-construction', startDate: iso(30), requirements: [R[0], R[2]], companyIds: [S['Ridgeline Electric'].id, S['Clearview Glazing'].id] });
  const demo = db.insert('connections', { name: 'Demo insurer', provider: 'demo', carrierName: 'Demo Mutual', config: {}, lastSync: now(), lastError: null });
  PROVIDERS.demo.fetchPolicies(demo).then((ps) => ps.forEach((pol) => db.insert('policies', { ...pol, connectionId: demo.id, source: demo.name })));
})();

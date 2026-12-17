// Insurer connectors. Each provider takes a saved connection (with its decrypted
// API key) and returns a list of normalized policies.
//
// Normalized policy shape:
//   { externalId, policyNumber, coverageType, carrier, insuredName,
//     effectiveDate, expirationDate, eachOccurrence, aggregate, premium, status }

const COVERAGE_TYPES = [
  'General Liability',
  'Automobile Liability',
  'Umbrella / Excess',
  "Workers' Compensation",
  'Professional Liability',
  "Builder's Risk",
  'Pollution Liability',
  'Inland Marine / Equipment',
  'Other',
];

// Read "a.b.0.c" style paths out of a JSON object.
function pick(obj, pathStr) {
  if (!pathStr) return undefined;
  return String(pathStr)
    .split('.')
    .reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
}

function toDate(v) {
  if (!v) return '';
  const d = new Date(v);
  return isNaN(d) ? String(v) : d.toISOString().slice(0, 10);
}

function toNumber(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  return isNaN(n) ? null : n;
}

function normalizeCoverage(v) {
  const s = String(v || '').toLowerCase();
  if (!s) return 'Other';
  if (s.includes('general') || s === 'gl' || s.includes('cgl')) return 'General Liability';
  if (s.includes('auto')) return 'Automobile Liability';
  if (s.includes('umbrella') || s.includes('excess')) return 'Umbrella / Excess';
  if (s.includes('worker') || s === 'wc') return "Workers' Compensation";
  if (s.includes('professional') || s.includes('e&o') || s.includes('errors')) return 'Professional Liability';
  if (s.includes('builder')) return "Builder's Risk";
  if (s.includes('pollution')) return 'Pollution Liability';
  if (s.includes('marine') || s.includes('equipment')) return 'Inland Marine / Equipment';
  return 'Other';
}

const DEFAULT_MAP = {
  list: 'policies',
  externalId: 'id',
  policyNumber: 'policy_number',
  coverageType: 'line_of_business',
  carrier: 'carrier',
  insuredName: 'insured_name',
  effectiveDate: 'effective_date',
  expirationDate: 'expiration_date',
  eachOccurrence: 'limits.each_occurrence',
  aggregate: 'limits.aggregate',
  premium: 'premium',
  status: 'status',
};

function mapPolicies(json, map, fallbackCarrier) {
  const m = { ...DEFAULT_MAP, ...(map || {}) };
  const list = m.list ? pick(json, m.list) : json;
  const rows = Array.isArray(list) ? list : Array.isArray(json) ? json : [];
  return rows.map((r, i) => {
    const policyNumber = String(pick(r, m.policyNumber) ?? '');
    return {
      externalId: String(pick(r, m.externalId) ?? policyNumber ?? i),
      policyNumber,
      coverageType: normalizeCoverage(pick(r, m.coverageType)),
      coverageRaw: String(pick(r, m.coverageType) ?? ''),
      carrier: String(pick(r, m.carrier) ?? fallbackCarrier ?? ''),
      insuredName: String(pick(r, m.insuredName) ?? ''),
      effectiveDate: toDate(pick(r, m.effectiveDate)),
      expirationDate: toDate(pick(r, m.expirationDate)),
      eachOccurrence: toNumber(pick(r, m.eachOccurrence)),
      aggregate: toNumber(pick(r, m.aggregate)),
      premium: toNumber(pick(r, m.premium)),
      status: String(pick(r, m.status) ?? ''),
    };
  });
}

// "https://x.com/v1" + "/policies" -> "https://x.com/v1/policies" (new URL() would drop /v1).
function joinUrl(base, p) {
  if (/^https?:\/\//i.test(p)) return p;
  return String(base).trim().replace(/\/+$/, '') + '/' + String(p).trim().replace(/^\/+/, '');
}

function redact(text, apiKey) {
  return apiKey ? String(text).split(apiKey).join('••••') : String(text);
}

function snippet(text, apiKey) {
  const t = redact(String(text).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(), apiKey).slice(0, 200);
  return t ? ` Insurer said: "${t}"` : '';
}

function explainStatus(status, url) {
  if (status === 401) return 'The insurer turned down the API key (401). Check that the key is right and that "How the key is sent" matches their instructions.';
  if (status === 403) return "The key was accepted but isn't allowed to read policies (403). Ask your insurer to turn on policy access for this key.";
  if (status === 404) return `Nothing found at ${url} (404). Check the API address and the policies endpoint.`;
  if (status === 429) return 'The insurer says too many requests (429). Wait a minute and try again.';
  if (status >= 500) return `The insurer's system had an error (${status}). Try again later.`;
  return `The insurer answered with error ${status}.`;
}

// Works with most insurer / broker REST APIs: you give the URL, how the key is
// sent, and (if needed) where each field lives in their JSON.
const genericRest = {
  id: 'generic-rest',
  name: 'Insurer REST API (API key)',
  async fetchPolicies(conn, apiKey, fetchImpl = fetch) {
    const cfg = conn.config || {};
    if (!cfg.baseUrl) throw new Error("Enter your insurer's API address (base URL), then save and try again.");
    if (!apiKey) throw new Error('This connection has no API key saved. Edit it and paste the key.');
    let url;
    try {
      url = new URL(joinUrl(cfg.baseUrl, cfg.policiesPath || '/policies'));
    } catch {
      throw new Error(`"${cfg.baseUrl}" isn't a web address. It should look like https://api.yourinsurer.com/v1`);
    }
    const headers = { Accept: 'application/json' };
    switch (cfg.authType || 'bearer') {
      case 'bearer':
        headers.Authorization = `Bearer ${apiKey}`;
        break;
      case 'header':
        headers[cfg.authHeader || 'X-API-Key'] = apiKey;
        break;
      case 'basic':
        headers.Authorization = 'Basic ' + Buffer.from(apiKey).toString('base64');
        break;
      case 'query':
        url.searchParams.set(cfg.authQueryParam || 'api_key', apiKey);
        break;
      default:
        throw new Error('Unknown auth type ' + cfg.authType);
    }
    if (cfg.accountId) url.searchParams.set(cfg.accountParam || 'account_id', cfg.accountId);

    const all = [];
    let next = url.toString();
    for (let page = 0; next && page < 50; page++) {
      const shown = redact(next, apiKey);
      let res;
      try {
        res = await fetchImpl(next, { headers, signal: AbortSignal.timeout(20000) });
      } catch (e) {
        const why = e && e.name === 'TimeoutError' ? 'it took longer than 20 seconds to answer' : 'the address could not be reached';
        throw new Error(`Couldn't connect to ${shown}: ${why}. Check the API address.`);
      }
      const text = await res.text();
      if (!res.ok) throw new Error(explainStatus(res.status, shown) + snippet(text, apiKey));
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`${shown} sent back a web page, not API data. This is usually the insurer's website rather than its API address. Ask your insurer for the API base URL.`);
      }
      const mapped = mapPolicies(json, cfg.fieldMap, conn.carrierName);
      if (page === 0 && !mapped.length && json && typeof json === 'object' && !Array.isArray(json)) {
        const fields = Object.keys(json).slice(0, 8).join(', ');
        const listPath = (cfg.fieldMap && cfg.fieldMap.list) || DEFAULT_MAP.list;
        if (pick(json, listPath) === undefined) {
          throw new Error(`Connected, but there is no "${listPath}" list in the answer. Its fields are: ${fields}. Open Edit, then Field mapping, and set "list" to the field that holds the policies.`);
        }
      }
      all.push(...mapped);
      const nextVal = cfg.nextPagePath ? pick(json, cfg.nextPagePath) : null;
      next = nextVal ? new URL(nextVal, cfg.baseUrl).toString() : null;
    }
    return all;
  },
};

// Sample data so the screens can be tried before real keys are in hand.
const demo = {
  id: 'demo',
  name: 'Demo insurer (sample data)',
  async fetchPolicies(conn) {
    const y = new Date().getFullYear();
    const soon = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
    return mapPolicies(
      {
        policies: [
          { id: 'D-1', policy_number: 'GL-448201', line_of_business: 'General Liability', carrier: conn.carrierName || 'Demo Mutual', insured_name: 'Your Company', effective_date: `${y}-01-01`, expiration_date: `${y + 1}-01-01`, limits: { each_occurrence: 1000000, aggregate: 2000000 }, premium: 18400, status: 'active' },
          { id: 'D-2', policy_number: 'CA-11873', line_of_business: 'Commercial Auto', carrier: conn.carrierName || 'Demo Mutual', insured_name: 'Your Company', effective_date: `${y}-03-15`, expiration_date: soon, limits: { each_occurrence: 1000000 }, premium: 9200, status: 'active' },
          { id: 'D-3', policy_number: 'UMB-20931', line_of_business: 'Umbrella', carrier: conn.carrierName || 'Demo Mutual', insured_name: 'Your Company', effective_date: `${y}-01-01`, expiration_date: `${y + 1}-01-01`, limits: { each_occurrence: 5000000, aggregate: 5000000 }, premium: 7600, status: 'active' },
          { id: 'D-4', policy_number: 'WC-77310', line_of_business: "Workers' Comp", carrier: conn.carrierName || 'Demo Mutual', insured_name: 'Your Company', effective_date: `${y - 1}-06-01`, expiration_date: `${y}-06-01`, limits: { each_occurrence: 1000000 }, premium: 22100, status: 'expired' },
        ],
      },
      null,
      conn.carrierName
    );
  },
};

const PROVIDERS = { [genericRest.id]: genericRest, [demo.id]: demo };

module.exports = { PROVIDERS, COVERAGE_TYPES, mapPolicies, normalizeCoverage, DEFAULT_MAP };

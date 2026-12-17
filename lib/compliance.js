// Works out whether each subcontractor's certificates meet each project's requirements.

const EXPIRING_DAYS = 30;
const RANK = { compliant: 0, expiring: 1, deficient: 2, missing: 3, expired: 4 };

function daysUntil(dateStr, today = new Date()) {
  if (!dateStr) return null;
  const d = new Date(dateStr + 'T00:00:00Z');
  const t = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((d - t) / 864e5);
}

function certStatus(cert, today) {
  const days = daysUntil(cert.expirationDate, today);
  if (days == null) return 'missing';
  if (days < 0) return 'expired';
  if (days <= EXPIRING_DAYS) return 'expiring';
  return 'compliant';
}

function worst(statuses) {
  return statuses.reduce((w, s) => (RANK[s] > RANK[w] ? s : w), 'compliant');
}

// Newest certificate of a given type for a company (by expiration date).
function latestCert(certs, companyId, coverageType) {
  return certs
    .filter((c) => c.companyId === companyId && c.coverageType === coverageType)
    .sort((a, b) => String(b.expirationDate).localeCompare(String(a.expirationDate)))[0];
}

function checkRequirement(req, cert, today) {
  if (!cert) return { status: 'missing', problems: ['No certificate on file'] };
  const problems = [];
  const s = certStatus(cert, today);
  if (s === 'expired') problems.push(`Expired ${cert.expirationDate}`);
  if (req.minEachOccurrence && (cert.eachOccurrence || 0) < req.minEachOccurrence)
    problems.push(`Each occurrence ${fmt(cert.eachOccurrence)} below required ${fmt(req.minEachOccurrence)}`);
  if (req.minAggregate && (cert.aggregate || 0) < req.minAggregate)
    problems.push(`Aggregate ${fmt(cert.aggregate)} below required ${fmt(req.minAggregate)}`);
  if (req.additionalInsured && !cert.additionalInsured) problems.push('Not named as additional insured');
  if (req.waiverOfSubrogation && !cert.waiverOfSubrogation) problems.push('No waiver of subrogation');
  let status = s;
  if (s !== 'expired' && problems.length) status = 'deficient';
  if (s === 'expiring' && !problems.length) problems.push(`Expires in ${daysUntil(cert.expirationDate, today)} days`);
  return { status, problems, certificateId: cert.id, expirationDate: cert.expirationDate };
}

function fmt(n) {
  return n == null ? '$0' : '$' + Number(n).toLocaleString('en-US');
}

function evaluate(db, today = new Date()) {
  const companies = db.all('companies');
  const projects = db.all('projects');
  const certs = db.all('certificates');

  const byCompany = companies.map((co) => {
    const checks = [];
    for (const p of projects.filter((p) => (p.companyIds || []).includes(co.id))) {
      for (const req of p.requirements || []) {
        const cert = latestCert(certs, co.id, req.coverageType);
        checks.push({ projectId: p.id, projectName: p.name, coverageType: req.coverageType, ...checkRequirement(req, cert, today) });
      }
    }
    // Certificates on file that no project requires still get expiry tracking.
    const required = new Set(checks.map((c) => c.coverageType));
    const types = [...new Set(certs.filter((c) => c.companyId === co.id).map((c) => c.coverageType))];
    for (const t of types.filter((t) => !required.has(t))) {
      const cert = latestCert(certs, co.id, t);
      checks.push({ projectId: null, projectName: null, coverageType: t, ...checkRequirement({}, cert, today) });
    }
    const status = checks.length ? worst(checks.map((c) => c.status)) : 'missing';
    const nextExpiry = certs
      .filter((c) => c.companyId === co.id && daysUntil(c.expirationDate, today) >= 0)
      .map((c) => c.expirationDate)
      .sort()[0] || null;
    return { companyId: co.id, companyName: co.name, trade: co.trade, status, nextExpiry, checks };
  });

  const counts = { compliant: 0, expiring: 0, deficient: 0, missing: 0, expired: 0 };
  for (const c of byCompany) counts[c.status]++;

  const upcoming = certs
    .map((c) => ({ ...c, days: daysUntil(c.expirationDate, today), companyName: (companies.find((x) => x.id === c.companyId) || {}).name }))
    .filter((c) => c.days != null && c.days <= 60)
    .sort((a, b) => a.days - b.days);

  return { companies: byCompany, counts, upcoming };
}

module.exports = { evaluate, daysUntil, certStatus, EXPIRING_DAYS };

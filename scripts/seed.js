// Fills the tracker with sample subcontractors, projects and certificates so you
// can click around. Run: npm run seed   (it starts the server on PORT, default 3000, if needed)
const base = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
const iso = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

async function call(path, body) {
  const res = await fetch(base + '/api' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

(async () => {
  const subs = {};
  for (const [name, trade, contactName, email] of [
    ['Ridgeline Electric', 'Electrical', 'Maria Lopez', 'maria@ridgeline.example'],
    ['Summit Concrete', 'Concrete', 'Dan Whitaker', 'dan@summitconcrete.example'],
    ['BlueLine Plumbing', 'Plumbing', 'Priya Shah', 'priya@blueline.example'],
    ['Ironworks Steel', 'Structural steel', 'Tom Becker', 'tom@ironworks.example'],
    ['Clearview Glazing', 'Glazing', 'Ana Ruiz', 'ana@clearview.example'],
  ]) subs[name] = await call('/companies', { name, trade, contactName, email });

  const gl = (id, days, occ = 1000000, agg = 2000000, ai = true) => call('/certificates', { companyId: id, coverageType: 'General Liability', carrier: 'Sample Casualty Co.', policyNumber: 'GL-' + Math.floor(Math.random() * 1e6), effectiveDate: iso(days - 365), expirationDate: iso(days), eachOccurrence: occ, aggregate: agg, additionalInsured: ai, waiverOfSubrogation: true });
  const wc = (id, days) => call('/certificates', { companyId: id, coverageType: "Workers' Compensation", carrier: 'Sample Comp Mutual', policyNumber: 'WC-' + Math.floor(Math.random() * 1e6), effectiveDate: iso(days - 365), expirationDate: iso(days), eachOccurrence: 1000000, waiverOfSubrogation: true });
  const auto = (id, days) => call('/certificates', { companyId: id, coverageType: 'Automobile Liability', carrier: 'Sample Auto Ins.', policyNumber: 'CA-' + Math.floor(Math.random() * 1e6), effectiveDate: iso(days - 365), expirationDate: iso(days), eachOccurrence: 1000000, additionalInsured: true });

  await gl(subs['Ridgeline Electric'].id, 210); await wc(subs['Ridgeline Electric'].id, 190); await auto(subs['Ridgeline Electric'].id, 240);
  await gl(subs['Summit Concrete'].id, 18); await wc(subs['Summit Concrete'].id, 150); await auto(subs['Summit Concrete'].id, 120);
  await gl(subs['BlueLine Plumbing'].id, 160, 500000, 1000000); await wc(subs['BlueLine Plumbing'].id, 300);
  await gl(subs['Ironworks Steel'].id, -12); await wc(subs['Ironworks Steel'].id, 80); await auto(subs['Ironworks Steel'].id, 80);

  const reqs = [
    { coverageType: 'General Liability', minEachOccurrence: 1000000, minAggregate: 2000000, additionalInsured: true, waiverOfSubrogation: true },
    { coverageType: 'Automobile Liability', minEachOccurrence: 1000000, additionalInsured: true },
    { coverageType: "Workers' Compensation", minEachOccurrence: 1000000, waiverOfSubrogation: true },
  ];
  await call('/projects', { name: 'Harbor View Medical Office', number: '24-108', address: '400 Harbor Blvd', startDate: iso(-90), requirements: reqs, companyIds: Object.values(subs).slice(0, 4).map((s) => s.id) });
  await call('/projects', { name: 'Oak Street Residences', number: '25-012', address: '1200 Oak St', status: 'Pre-construction', startDate: iso(30), requirements: reqs.slice(0, 1).concat(reqs[2]), companyIds: [subs['Ridgeline Electric'].id, subs['Clearview Glazing'].id] });

  await call('/connections', { name: 'Demo insurer', provider: 'demo', carrierName: 'Demo Mutual' });
  console.log('Sample data added. Open', base, '→ Insurer connections → Sync now to see demo policies.');
})().catch((e) => { console.error(e.message); process.exit(1); });

/* Solomon Insurance Tracker — front end (no build step). */
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (n == null || n === '' ? '—' : '$' + Number(n).toLocaleString('en-US'));
const date = (d) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const STATUS_LABEL = { compliant: 'Compliant', expiring: 'Expiring soon', deficient: 'Deficient', missing: 'Missing', expired: 'Expired' };
const badge = (s) => `<span class="badge ${esc(s)}">${esc(STATUS_LABEL[s] || s)}</span>`;
const daysUntil = (d) => {
  if (!d) return null;
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(d + 'T00:00:00') - t) / 864e5);
};
const certState = (c) => {
  const d = daysUntil(c.expirationDate);
  return d == null ? 'missing' : d < 0 ? 'expired' : d <= 30 ? 'expiring' : 'compliant';
};

let META = { coverageTypes: [], providers: [] };
let query = '';

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 204) return null;
  if (res.status === 401) {
    location.href = '/login'; // signed out (or the password changed): back to the sign-in page
    throw new Error('Please sign in again');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), bad ? 9000 : 3500);
}

function openModal(title, html, onMount) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal').classList.remove('hidden');
  onMount && onMount($('#modal-body'));
}
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type !== 'file') out[el.name] = el.value.trim();
  }
  return out;
}
function readFile(input) {
  const f = input && input.files && input.files[0];
  if (!f) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve({ name: f.name, type: f.type, data: r.result });
    r.onerror = reject;
    r.readAsDataURL(f);
  });
}
const matches = (...fields) => !query || fields.join(' ').toLowerCase().includes(query);
const coverageOptions = (sel) => META.coverageTypes.map((t) => `<option ${t === sel ? 'selected' : ''}>${esc(t)}</option>`).join('');

// ---------------- Routing ----------------
const routes = { dashboard, directory, company, projects, project, certificates, policies, connections };
async function render() {
  const [route, id] = (location.hash.replace(/^#\//, '').split('?')[0] || 'dashboard').split('/');
  document.querySelectorAll('.sidebar a').forEach((a) => a.classList.toggle('active', a.dataset.route === route || (route === 'company' && a.dataset.route === 'directory') || (route === 'project' && a.dataset.route === 'projects')));
  const view = $('#view');
  try {
    await (routes[route] || dashboard)(view, id);
  } catch (e) {
    view.innerHTML = `<div class="panel"><div class="empty">Something went wrong: ${esc(e.message)}</div></div>`;
  }
}
window.addEventListener('hashchange', () => { closeModal(); render(); });
$('#search').addEventListener('input', (e) => { query = e.target.value.trim().toLowerCase(); render(); });

// ---------------- Dashboard ----------------
async function dashboard(view) {
  const d = await api('/dashboard');
  const problems = d.companies.filter((c) => c.status !== 'compliant' && matches(c.companyName, c.trade));
  view.innerHTML = `
    <div class="page-head"><h1>Insurance compliance</h1>
      <div class="actions"><button onclick="location.hash='#/directory'">Add subcontractor</button><button class="primary" id="add-cert">Upload certificate</button></div></div>
    <div class="tiles">
      ${['compliant', 'expiring', 'deficient', 'missing', 'expired'].map((s) => `<div class="tile ${s}" data-s="${s}"><div class="n">${d.counts[s]}</div><div class="l">${STATUS_LABEL[s]}</div></div>`).join('')}
    </div>
    <div class="two-col" style="grid-template-columns:1fr 1fr">
      <div class="panel"><div class="panel-head"><h3>Needs attention</h3><span class="muted">${problems.length} companies</span></div>
        ${problems.length ? `<table><tr><th>Company</th><th>Status</th><th>Issues</th></tr>
          ${problems.map((c) => `<tr class="click" data-href="#/company/${c.companyId}"><td><b>${esc(c.companyName)}</b><div class="muted">${esc(c.trade || '')}</div></td><td>${badge(c.status)}</td>
          <td><ul class="problems">${c.checks.filter((x) => x.status !== 'compliant').slice(0, 3).map((x) => `<li>${esc(x.coverageType)}${x.projectName ? ' · ' + esc(x.projectName) : ''}: ${esc(x.problems.join('; '))}</li>`).join('') || '<li>No certificates on file</li>'}</ul></td></tr>`).join('')}</table>`
          : `<div class="empty">${d.companies.length ? 'Everyone is compliant.' : 'Add your subcontractors in the Directory to start tracking.'}</div>`}
      </div>
      <div class="panel"><div class="panel-head"><h3>Expiring in the next 60 days</h3></div>
        ${d.upcoming.length ? `<table><tr><th>Company</th><th>Coverage</th><th>Expires</th><th></th></tr>
          ${d.upcoming.filter((c) => matches(c.companyName, c.coverageType)).map((c) => `<tr class="click" data-href="#/company/${c.companyId}"><td>${esc(c.companyName)}</td><td>${esc(c.coverageType)}</td><td>${date(c.expirationDate)}</td><td>${c.days < 0 ? badge('expired') : `<span class="muted">${c.days} days</span>`}</td></tr>`).join('')}</table>`
          : '<div class="empty">Nothing expiring soon.</div>'}
      </div>
    </div>
    <div class="panel"><div class="panel-body muted">${d.projectCount} projects · ${d.policyCount} of your own policies tracked · <a href="#/policies">View my policies</a></div></div>`;
  view.querySelectorAll('[data-href]').forEach((r) => r.addEventListener('click', () => (location.hash = r.dataset.href)));
  view.querySelectorAll('.tile').forEach((t) => t.addEventListener('click', () => (location.hash = '#/directory?' + t.dataset.s)));
  $('#add-cert').onclick = () => certForm();
}

// ---------------- Directory ----------------
async function directory(view) {
  const filter = (location.hash.split('?')[1] || '').trim();
  const [companies, d] = await Promise.all([api('/companies'), api('/dashboard')]);
  const status = Object.fromEntries(d.companies.map((c) => [c.companyId, c]));
  const rows = companies.filter((c) => matches(c.name, c.trade, c.contactName, c.email) && (!filter || status[c.id]?.status === filter));
  view.innerHTML = `
    <div class="page-head"><h1>Directory <span class="muted">· subcontractors & vendors</span></h1>
      <div class="actions">${filter ? `<button onclick="location.hash='#/directory'">Clear filter: ${esc(STATUS_LABEL[filter] || filter)}</button>` : ''}<button class="primary" id="add">Add company</button></div></div>
    <div class="panel">${rows.length ? `<table><tr><th>Company</th><th>Trade</th><th>Contact</th><th>Insurance status</th><th>Next expiration</th></tr>
      ${rows.map((c) => `<tr class="click" data-id="${c.id}"><td><b>${esc(c.name)}</b></td><td>${esc(c.trade || '—')}</td><td>${esc(c.contactName || '')}<div class="muted">${esc(c.email || '')}</div></td><td>${badge(status[c.id]?.status || 'missing')}</td><td>${date(status[c.id]?.nextExpiry)}</td></tr>`).join('')}</table>`
      : '<div class="empty">No companies yet. Add the subcontractors whose insurance you need to track.</div>'}</div>`;
  view.querySelectorAll('tr[data-id]').forEach((r) => r.addEventListener('click', () => (location.hash = '#/company/' + r.dataset.id)));
  $('#add').onclick = () => companyForm();
}

function companyForm(c = {}) {
  openModal(c.id ? 'Edit company' : 'Add company', `
    <form><div class="grid">
      <label class="full">Company name<input name="name" required value="${esc(c.name)}"></label>
      <label>Trade<input name="trade" placeholder="e.g. Electrical, Concrete" value="${esc(c.trade)}"></label>
      <label>Contact name<input name="contactName" value="${esc(c.contactName)}"></label>
      <label>Email<input name="email" type="email" value="${esc(c.email)}"></label>
      <label>Phone<input name="phone" value="${esc(c.phone)}"></label>
      <label class="full">Address<input name="address" value="${esc(c.address)}"></label>
      <label class="full">Notes<textarea name="notes">${esc(c.notes)}</textarea></label>
    </div><div class="err"></div><div class="form-foot"><button type="button" data-close>Cancel</button><button class="primary">Save</button></div></form>`,
  (el) => {
    $('form', el).onsubmit = async (e) => {
      e.preventDefault();
      try {
        const saved = await api(c.id ? '/companies/' + c.id : '/companies', { method: c.id ? 'PUT' : 'POST', body: formData(e.target) });
        closeModal(); toast('Company saved');
        location.hash = '#/company/' + saved.id; render();
      } catch (err) { $('.err', el).textContent = err.message; }
    };
  });
}

async function company(view, id) {
  const [companies, certs, d, projectsList] = await Promise.all([api('/companies'), api('/certificates?companyId=' + id), api('/dashboard'), api('/projects')]);
  const c = companies.find((x) => x.id === id);
  if (!c) { view.innerHTML = '<div class="empty">Company not found.</div>'; return; }
  const st = d.companies.find((x) => x.companyId === id);
  const onProjects = projectsList.filter((p) => (p.companyIds || []).includes(id));
  certs.sort((a, b) => String(b.expirationDate).localeCompare(String(a.expirationDate)));
  view.innerHTML = `
    <div class="page-head"><h1><a href="#/directory">Directory</a> / ${esc(c.name)} ${badge(st?.status || 'missing')}</h1>
      <div class="actions"><button id="edit">Edit</button><button class="danger" id="del">Delete</button><button class="primary" id="add-cert">Add certificate</button></div></div>
    <div class="two-col">
      <div>
        <div class="panel"><div class="panel-head"><h3>Company info</h3></div><div class="panel-body"><dl class="kv">
          <dt>Trade</dt><dd>${esc(c.trade || '—')}</dd><dt>Contact</dt><dd>${esc(c.contactName || '—')}</dd>
          <dt>Email</dt><dd>${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : '—'}</dd><dt>Phone</dt><dd>${esc(c.phone || '—')}</dd>
          <dt>Address</dt><dd>${esc(c.address || '—')}</dd><dt>Projects</dt><dd>${onProjects.map((p) => `<a href="#/project/${p.id}">${esc(p.name)}</a>`).join(', ') || '—'}</dd>
        </dl>${c.notes ? `<p class="muted">${esc(c.notes)}</p>` : ''}</div></div>
      </div>
      <div>
        <div class="panel"><div class="panel-head"><h3>Requirement checks</h3></div>
          ${st && st.checks.length ? `<table><tr><th>Coverage</th><th>Project</th><th>Status</th><th>Details</th></tr>
            ${st.checks.map((x) => `<tr><td>${esc(x.coverageType)}</td><td>${x.projectName ? esc(x.projectName) : '<span class="muted">No project requirement</span>'}</td><td>${badge(x.status)}</td><td><ul class="problems">${x.problems.map((p) => `<li>${esc(p)}</li>`).join('') || '<li>Meets requirements</li>'}</ul></td></tr>`).join('')}</table>`
            : '<div class="empty">Add this company to a project, or upload a certificate, to see checks.</div>'}
        </div>
        <div class="panel"><div class="panel-head"><h3>Certificates of insurance</h3></div>
          ${certs.length ? `<table><tr><th>Coverage</th><th>Carrier / policy</th><th class="num">Each occ.</th><th class="num">Aggregate</th><th>Expires</th><th>Endorsements</th><th></th></tr>
            ${certs.map((x) => `<tr><td>${esc(x.coverageType)}</td><td>${esc(x.carrier || '—')}<div class="muted">${esc(x.policyNumber || '')}</div></td><td class="num">${money(x.eachOccurrence)}</td><td class="num">${money(x.aggregate)}</td>
              <td>${date(x.expirationDate)}<div>${badge(certState(x))}</div></td><td class="muted">${[x.additionalInsured && 'Additional insured', x.waiverOfSubrogation && 'Waiver of subrogation'].filter(Boolean).join(', ') || '—'}</td>
              <td class="actions">${x.fileId ? `<a class="btn small" target="_blank" href="/api/certificates/${x.id}/file">View</a>` : ''}<button class="small" data-edit="${x.id}">Edit</button><button class="small danger" data-del="${x.id}">Delete</button></td></tr>`).join('')}</table>`
            : '<div class="empty">No certificates on file.</div>'}
        </div>
      </div>
    </div>`;
  $('#edit').onclick = () => companyForm(c);
  $('#del').onclick = async () => {
    if (!confirm(`Delete ${c.name} and all of its certificates?`)) return;
    await api('/companies/' + id, { method: 'DELETE' }); toast('Company deleted'); location.hash = '#/directory';
  };
  $('#add-cert').onclick = () => certForm({ companyId: id });
  view.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => certForm(certs.find((x) => x.id === b.dataset.edit))));
  view.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Delete this certificate?')) return;
    await api('/certificates/' + b.dataset.del, { method: 'DELETE' }); toast('Certificate deleted'); render();
  }));
}

// ---------------- Certificates ----------------
async function certForm(cert = {}) {
  const companies = await api('/companies');
  if (!companies.length) { toast('Add a company in the Directory first', true); location.hash = '#/directory'; return; }
  openModal(cert.id ? 'Edit certificate' : 'Add certificate of insurance', `
    <form><div class="grid">
      <label>Company<select name="companyId">${companies.map((c) => `<option value="${c.id}" ${c.id === cert.companyId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <label>Coverage type<select name="coverageType">${coverageOptions(cert.coverageType)}</select></label>
      <label>Insurance carrier<input name="carrier" value="${esc(cert.carrier)}"></label>
      <label>Policy number<input name="policyNumber" value="${esc(cert.policyNumber)}"></label>
      <label>Effective date<input type="date" name="effectiveDate" value="${esc(cert.effectiveDate)}"></label>
      <label>Expiration date<input type="date" name="expirationDate" required value="${esc(cert.expirationDate)}"></label>
      <label>Each occurrence limit ($)<input name="eachOccurrence" inputmode="numeric" value="${esc(cert.eachOccurrence ?? '')}"></label>
      <label>Aggregate limit ($)<input name="aggregate" inputmode="numeric" value="${esc(cert.aggregate ?? '')}"></label>
      <label>Broker / producer<input name="producer" value="${esc(cert.producer)}"></label>
      <label>Certificate file (PDF or image)<input type="file" name="file" accept="application/pdf,image/*">${cert.fileName ? `<span class="hint">On file: ${esc(cert.fileName)}</span>` : ''}</label>
      <label class="check"><input type="checkbox" name="additionalInsured" ${cert.additionalInsured ? 'checked' : ''}> Your company is named as additional insured</label>
      <label class="check"><input type="checkbox" name="waiverOfSubrogation" ${cert.waiverOfSubrogation ? 'checked' : ''}> Waiver of subrogation</label>
      <label class="full">Notes<textarea name="notes">${esc(cert.notes)}</textarea></label>
    </div><div class="err"></div><div class="form-foot"><button type="button" data-close>Cancel</button><button class="primary">Save certificate</button></div></form>`,
  (el) => {
    $('form', el).onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button.primary', el); btn.disabled = true;
      try {
        const body = formData(e.target);
        const file = await readFile(e.target.elements.file);
        if (file) body.file = file;
        await api(cert.id ? '/certificates/' + cert.id : '/certificates', { method: cert.id ? 'PUT' : 'POST', body });
        closeModal(); toast('Certificate saved'); render();
      } catch (err) { $('.err', el).textContent = err.message; btn.disabled = false; }
    };
  });
}

async function certificates(view) {
  const [certs, companies] = await Promise.all([api('/certificates'), api('/companies')]);
  const name = Object.fromEntries(companies.map((c) => [c.id, c.name]));
  const rows = certs.filter((c) => matches(name[c.companyId], c.coverageType, c.carrier, c.policyNumber)).sort((a, b) => String(a.expirationDate).localeCompare(String(b.expirationDate)));
  view.innerHTML = `
    <div class="page-head"><h1>Certificates</h1><button class="primary" id="add">Add certificate</button></div>
    <div class="panel">${rows.length ? `<table><tr><th>Company</th><th>Coverage</th><th>Carrier</th><th>Policy #</th><th class="num">Each occ.</th><th>Expires</th><th>Status</th><th></th></tr>
      ${rows.map((c) => `<tr class="click" data-href="#/company/${c.companyId}"><td><b>${esc(name[c.companyId] || 'Unknown')}</b></td><td>${esc(c.coverageType)}</td><td>${esc(c.carrier || '—')}</td><td>${esc(c.policyNumber || '—')}</td><td class="num">${money(c.eachOccurrence)}</td><td>${date(c.expirationDate)}</td><td>${badge(certState(c))}</td><td>${c.fileId ? `<a target="_blank" href="/api/certificates/${c.id}/file" onclick="event.stopPropagation()">View file</a>` : ''}</td></tr>`).join('')}</table>`
      : '<div class="empty">No certificates yet.</div>'}</div>`;
  view.querySelectorAll('[data-href]').forEach((r) => r.addEventListener('click', () => (location.hash = r.dataset.href)));
  $('#add').onclick = () => certForm();
}

// ---------------- Projects ----------------
async function projects(view) {
  const [list, d] = await Promise.all([api('/projects'), api('/dashboard')]);
  const st = Object.fromEntries(d.companies.map((c) => [c.companyId, c]));
  const rows = list.filter((p) => matches(p.name, p.number, p.address));
  view.innerHTML = `
    <div class="page-head"><h1>Projects</h1><button class="primary" id="add">New project</button></div>
    <div class="panel">${rows.length ? `<table><tr><th>Project</th><th>Address</th><th>Status</th><th>Subcontractors</th><th>Compliance</th></tr>
      ${rows.map((p) => {
        const subs = (p.companyIds || []).map((id) => st[id]).filter(Boolean);
        const okCount = subs.filter((s) => s.checks.filter((x) => x.projectId === p.id).every((x) => x.status === 'compliant' || x.status === 'expiring')).length;
        return `<tr class="click" data-id="${p.id}"><td><b>${esc(p.name)}</b><div class="muted">${esc(p.number || '')}</div></td><td>${esc(p.address || '—')}</td><td>${esc(p.status || 'Active')}</td><td>${subs.length}</td><td>${subs.length ? `${okCount} of ${subs.length} compliant` : '—'}</td></tr>`;
      }).join('')}</table>` : '<div class="empty">No projects yet. Create one and set its insurance requirements.</div>'}</div>`;
  view.querySelectorAll('tr[data-id]').forEach((r) => r.addEventListener('click', () => (location.hash = '#/project/' + r.dataset.id)));
  $('#add').onclick = () => projectForm();
}

const DEFAULT_REQS = [
  { coverageType: 'General Liability', minEachOccurrence: 1000000, minAggregate: 2000000, additionalInsured: true, waiverOfSubrogation: true },
  { coverageType: 'Automobile Liability', minEachOccurrence: 1000000, additionalInsured: true },
  { coverageType: "Workers' Compensation", minEachOccurrence: 1000000, waiverOfSubrogation: true },
  { coverageType: 'Umbrella / Excess', minEachOccurrence: 5000000, minAggregate: 5000000 },
];

function reqRow(r = {}) {
  return `<div class="req-row">
    <select data-k="coverageType">${coverageOptions(r.coverageType)}</select>
    <input data-k="minEachOccurrence" placeholder="Min each occ. $" value="${esc(r.minEachOccurrence ?? '')}">
    <input data-k="minAggregate" placeholder="Min aggregate $" value="${esc(r.minAggregate ?? '')}">
    <label class="check"><input type="checkbox" data-k="additionalInsured" ${r.additionalInsured ? 'checked' : ''}> AI</label>
    <label class="check"><input type="checkbox" data-k="waiverOfSubrogation" ${r.waiverOfSubrogation ? 'checked' : ''}> WOS</label>
    <button type="button" class="small danger" data-rm>×</button></div>`;
}

async function projectForm(p = null) {
  const companies = await api('/companies');
  const reqs = p ? p.requirements : DEFAULT_REQS;
  p = p || {};
  openModal(p.id ? 'Edit project' : 'New project', `
    <form><div class="grid">
      <label>Project name<input name="name" required value="${esc(p.name)}"></label>
      <label>Project number<input name="number" value="${esc(p.number)}"></label>
      <label class="full">Address<input name="address" value="${esc(p.address)}"></label>
      <label>Status<select name="status">${['Active', 'Pre-construction', 'On hold', 'Closed'].map((s) => `<option ${s === p.status ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label>Start date<input type="date" name="startDate" value="${esc(p.startDate)}"></label>
      <fieldset class="full"><legend>Insurance requirements for subcontractors</legend>
        <div class="hint" style="margin-bottom:8px">AI = must name you as additional insured · WOS = waiver of subrogation</div>
        <div id="reqs">${reqs.map(reqRow).join('')}</div>
        <button type="button" class="small" id="add-req">+ Add requirement</button></fieldset>
      <fieldset class="full"><legend>Subcontractors on this project</legend>
        ${companies.length ? `<div class="chips">${companies.map((c) => `<label class="check chip"><input type="checkbox" name="co_${c.id}" ${(p.companyIds || []).includes(c.id) ? 'checked' : ''}> ${esc(c.name)}</label>`).join('')}</div>` : '<div class="hint">Add companies in the Directory, then assign them here.</div>'}
      </fieldset>
    </div><div class="err"></div><div class="form-foot"><button type="button" data-close>Cancel</button><button class="primary">Save project</button></div></form>`,
  (el) => {
    const wire = () => el.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = () => b.closest('.req-row').remove()));
    wire();
    $('#add-req', el).onclick = () => { $('#reqs', el).insertAdjacentHTML('beforeend', reqRow()); wire(); };
    $('form', el).onsubmit = async (e) => {
      e.preventDefault();
      const f = formData(e.target);
      const body = { name: f.name, number: f.number, address: f.address, status: f.status, startDate: f.startDate };
      body.companyIds = Object.keys(f).filter((k) => k.startsWith('co_') && f[k]).map((k) => k.slice(3));
      body.requirements = [...el.querySelectorAll('.req-row')].map((row) => {
        const r = {};
        row.querySelectorAll('[data-k]').forEach((i) => (r[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.value));
        return r;
      });
      try {
        const saved = await api(p.id ? '/projects/' + p.id : '/projects', { method: p.id ? 'PUT' : 'POST', body });
        closeModal(); toast('Project saved'); location.hash = '#/project/' + saved.id; render();
      } catch (err) { $('.err', el).textContent = err.message; }
    };
  });
}

async function project(view, id) {
  const [list, d] = await Promise.all([api('/projects'), api('/dashboard')]);
  const p = list.find((x) => x.id === id);
  if (!p) { view.innerHTML = '<div class="empty">Project not found.</div>'; return; }
  const subs = d.companies.filter((c) => (p.companyIds || []).includes(c.companyId));
  const rank = { compliant: 0, expiring: 1, deficient: 2, missing: 3, expired: 4 };
  view.innerHTML = `
    <div class="page-head"><h1><a href="#/projects">Projects</a> / ${esc(p.name)}</h1>
      <div class="actions"><button class="danger" id="del">Delete</button><button class="primary" id="edit">Edit project</button></div></div>
    <div class="two-col">
      <div class="panel"><div class="panel-head"><h3>Details</h3></div><div class="panel-body"><dl class="kv">
        <dt>Number</dt><dd>${esc(p.number || '—')}</dd><dt>Address</dt><dd>${esc(p.address || '—')}</dd><dt>Status</dt><dd>${esc(p.status || 'Active')}</dd><dt>Start</dt><dd>${date(p.startDate)}</dd></dl>
        <h4>Requirements</h4>${(p.requirements || []).length ? `<ul class="problems">${p.requirements.map((r) => `<li><b>${esc(r.coverageType)}</b>${r.minEachOccurrence ? ' · ' + money(r.minEachOccurrence) + ' each occ.' : ''}${r.minAggregate ? ' · ' + money(r.minAggregate) + ' agg.' : ''}${r.additionalInsured ? ' · AI' : ''}${r.waiverOfSubrogation ? ' · WOS' : ''}</li>`).join('')}</ul>` : '<span class="muted">None set</span>'}
      </div></div>
      <div class="panel"><div class="panel-head"><h3>Subcontractor compliance</h3></div>
        ${subs.length ? `<table><tr><th>Company</th><th>Status</th><th>Issues</th></tr>
          ${subs.map((s) => {
            const checks = s.checks.filter((x) => x.projectId === p.id);
            const status = checks.reduce((w, x) => (rank[x.status] > rank[w] ? x.status : w), 'compliant');
            const issues = checks.filter((x) => x.status !== 'compliant');
            return `<tr class="click" data-href="#/company/${s.companyId}"><td><b>${esc(s.companyName)}</b><div class="muted">${esc(s.trade || '')}</div></td><td>${badge(checks.length ? status : 'compliant')}</td><td><ul class="problems">${issues.map((x) => `<li>${esc(x.coverageType)}: ${esc(x.problems.join('; '))}</li>`).join('') || '<li>Meets all requirements</li>'}</ul></td></tr>`;
          }).join('')}</table>` : '<div class="empty">No subcontractors assigned. Edit the project to add them.</div>'}
      </div>
    </div>`;
  view.querySelectorAll('[data-href]').forEach((r) => r.addEventListener('click', () => (location.hash = r.dataset.href)));
  $('#edit').onclick = () => projectForm(p);
  $('#del').onclick = async () => {
    if (!confirm(`Delete project ${p.name}?`)) return;
    await api('/projects/' + id, { method: 'DELETE' }); toast('Project deleted'); location.hash = '#/projects';
  };
}

// ---------------- My policies ----------------
async function policies(view) {
  const list = (await api('/policies')).filter((p) => matches(p.policyNumber, p.coverageType, p.carrier, p.source));
  list.sort((a, b) => String(a.expirationDate).localeCompare(String(b.expirationDate)));
  view.innerHTML = `
    <div class="page-head"><h1>My policies <span class="muted">· your company's own coverage</span></h1>
      <div class="actions"><button id="add">Add manually</button><button class="primary" onclick="location.hash='#/connections'">Connect insurer</button></div></div>
    <div class="panel">${list.length ? `<table><tr><th>Coverage</th><th>Policy #</th><th>Carrier</th><th class="num">Each occ.</th><th class="num">Aggregate</th><th class="num">Premium</th><th>Term</th><th>Status</th><th>Source</th><th></th></tr>
      ${list.map((p) => `<tr><td><b>${esc(p.coverageType)}</b>${p.coverageRaw && p.coverageRaw !== p.coverageType ? `<div class="muted">${esc(p.coverageRaw)}</div>` : ''}</td><td>${esc(p.policyNumber)}</td><td>${esc(p.carrier || '—')}</td><td class="num">${money(p.eachOccurrence)}</td><td class="num">${money(p.aggregate)}</td><td class="num">${money(p.premium)}</td>
        <td>${date(p.effectiveDate)} – ${date(p.expirationDate)}</td><td>${badge(certState(p))}</td><td class="muted">${esc(p.source || '')}</td><td>${p.connectionId ? '' : `<button class="small danger" data-del="${p.id}">Delete</button>`}</td></tr>`).join('')}</table>`
      : '<div class="empty">No policies yet. Connect your insurer with an API key to pull them in, or add one by hand.</div>'}</div>`;
  view.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => { await api('/policies/' + b.dataset.del, { method: 'DELETE' }); render(); }));
  $('#add').onclick = () => openModal('Add policy', `
    <form><div class="grid">
      <label>Coverage type<select name="coverageType">${coverageOptions()}</select></label>
      <label>Policy number<input name="policyNumber" required></label>
      <label>Carrier<input name="carrier"></label><label>Premium ($)<input name="premium"></label>
      <label>Effective date<input type="date" name="effectiveDate"></label><label>Expiration date<input type="date" name="expirationDate"></label>
      <label>Each occurrence ($)<input name="eachOccurrence"></label><label>Aggregate ($)<input name="aggregate"></label>
    </div><div class="err"></div><div class="form-foot"><button type="button" data-close>Cancel</button><button class="primary">Save</button></div></form>`,
  (el) => {
    $('form', el).onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/policies', { method: 'POST', body: formData(e.target) }); closeModal(); render(); } catch (err) { $('.err', el).textContent = err.message; }
    };
  });
}

// ---------------- Insurer connections ----------------
async function connections(view) {
  const list = await api('/connections');
  view.innerHTML = `
    <div class="page-head"><h1>Insurer connections</h1><button class="primary" id="add">Add connection</button></div>
    <div class="panel"><div class="panel-body muted">Paste the API key your insurance company or broker gave you. Keys are encrypted on the server and never shown again in full. Each sync pulls your policies into <a href="#/policies">My policies</a>.</div></div>
    <div class="panel">${list.length ? `<table><tr><th>Name</th><th>Type</th><th>API key</th><th>Last sync</th><th></th></tr>
      ${list.map((c) => `<tr><td><b>${esc(c.name)}</b><div class="muted">${esc(c.config?.baseUrl || '')}</div></td><td>${esc((META.providers.find((p) => p.id === c.provider) || {}).name || c.provider)}</td><td><code>${esc(c.apiKeyMasked || '—')}</code></td>
        <td>${c.lastSync ? new Date(c.lastSync).toLocaleString() : 'Never'}${c.lastError ? `<div class="err">${esc(c.lastError)}</div>` : ''}</td>
        <td class="actions"><button class="small" data-test="${c.id}">Test</button><button class="small primary" data-sync="${c.id}">Sync now</button><button class="small" data-edit="${c.id}">Edit</button><button class="small danger" data-del="${c.id}">Remove</button></td></tr>`).join('')}</table>`
      : '<div class="empty">No insurers connected yet.</div>'}</div>`;
  $('#add').onclick = () => connectionForm();
  view.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => connectionForm(list.find((c) => c.id === b.dataset.edit))));
  view.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Remove this connection and the policies it synced?')) return;
    await api('/connections/' + b.dataset.del, { method: 'DELETE' }); render();
  }));
  view.querySelectorAll('[data-test]').forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try { const r = await api('/connections/' + b.dataset.test + '/test', { method: 'POST' }); toast(`Connected. Found ${r.count} policies.`); }
    catch (e) { toast(e.message, true); }
    render();
  }));
  view.querySelectorAll('[data-sync]').forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try { const r = await api('/connections/' + b.dataset.sync + '/sync', { method: 'POST' }); toast(`Synced: ${r.added} new, ${r.updated} updated, ${r.removed} removed`); }
    catch (e) { toast(e.message, true); }
    render();
  }));
}

function connectionForm(c = null) {
  c = c || { provider: 'generic-rest', config: { authType: 'bearer', policiesPath: '/policies' } };
  const cfg = c.config || {};
  const fm = cfg.fieldMap || {};
  const mapKeys = ['list', 'policyNumber', 'coverageType', 'carrier', 'effectiveDate', 'expirationDate', 'eachOccurrence', 'aggregate', 'premium', 'externalId'];
  openModal(c.id ? 'Edit insurer connection' : 'Connect your insurer', `
    <form><div class="grid">
      <label>Connection name<input name="name" required placeholder="e.g. Main GL carrier" value="${esc(c.name)}"></label>
      <label>Type<select name="provider">${META.providers.map((p) => `<option value="${p.id}" ${p.id === c.provider ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <label>Carrier name<input name="carrierName" value="${esc(c.carrierName)}"></label>
      <label>API key<input name="apiKey" type="password" autocomplete="off" placeholder="${c.id ? 'Leave blank to keep ' + esc(c.apiKeyMasked) : 'Paste key'}"></label>
      <div class="full rest-only grid">
        <label class="full">API base URL<input name="baseUrl" placeholder="https://api.yourinsurer.com/v1" value="${esc(cfg.baseUrl)}"></label>
        <label>Policies endpoint<input name="policiesPath" value="${esc(cfg.policiesPath || '/policies')}"></label>
        <label>How the key is sent<select name="authType">
          ${[['bearer', 'Authorization: Bearer <key>'], ['header', 'Custom header'], ['basic', 'Basic auth (user:pass)'], ['query', 'Query parameter']].map(([v, l]) => `<option value="${v}" ${v === (cfg.authType || 'bearer') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label>Header name (if custom)<input name="authHeader" placeholder="X-API-Key" value="${esc(cfg.authHeader)}"></label>
        <label>Query param (if query)<input name="authQueryParam" placeholder="api_key" value="${esc(cfg.authQueryParam)}"></label>
        <label>Account / client ID (optional)<input name="accountId" value="${esc(cfg.accountId)}"></label>
        <label>Next-page field (optional)<input name="nextPagePath" placeholder="e.g. links.next" value="${esc(cfg.nextPagePath)}"></label>
        <details class="full"><summary>Field mapping (only if your insurer's JSON uses different names)</summary>
          <div class="grid" style="margin-top:10px">${mapKeys.map((k) => `<label>${esc(k)}<input name="map_${k}" placeholder="${esc(META.defaultFieldMap[k] || '')}" value="${esc(fm[k])}"></label>`).join('')}</div>
          <p class="hint">Use dots for nested fields, e.g. <code>limits.each_occurrence</code>. "list" is where the array of policies sits in the response.</p></details>
      </div>
    </div><div class="err"></div><div class="form-foot"><button type="button" data-close>Cancel</button><button class="primary">Save connection</button></div></form>`,
  (el) => {
    const form = $('form', el);
    const toggle = () => ($('.rest-only', el).style.display = form.elements.provider.value === 'demo' ? 'none' : '');
    form.elements.provider.onchange = toggle; toggle();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = formData(form);
      const fieldMap = {};
      for (const k of mapKeys) if (f['map_' + k]) fieldMap[k] = f['map_' + k];
      const body = { name: f.name, provider: f.provider, carrierName: f.carrierName,
        config: { baseUrl: f.baseUrl, policiesPath: f.policiesPath, authType: f.authType, authHeader: f.authHeader, authQueryParam: f.authQueryParam, accountId: f.accountId, nextPagePath: f.nextPagePath, fieldMap } };
      if (f.apiKey) body.apiKey = f.apiKey;
      try {
        await api(c.id ? '/connections/' + c.id : '/connections', { method: c.id ? 'PUT' : 'POST', body });
        closeModal(); toast('Connection saved. Press "Sync now" to pull policies.'); render();
      } catch (err) { $('.err', el).textContent = err.message; }
    };
  });
}

// ---------------- Boot ----------------
api('/meta').then((m) => { META = m; render(); });

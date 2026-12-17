// Data storage. The routes only use these async methods, so the same server code
// runs with either backend:
//   FileStore - one JSON file on disk (data/db.json). For running on your own computer
//               or any server with a disk.
//   D1Store   - Cloudflare D1, a hosted SQLite database. Used on Cloudflare Workers,
//               which have no disk that survives between requests.
// Every record is a plain object with an id, createdAt and updatedAt.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const COLLECTIONS = ['companies', 'projects', 'certificates', 'connections', 'policies'];

const stamp = (record) => {
  const now = new Date().toISOString();
  return { id: crypto.randomUUID(), createdAt: now, updatedAt: now, ...record };
};

class FileStore {
  constructor(dir) {
    this.file = path.join(dir, 'db.json');
    fs.mkdirSync(dir, { recursive: true });
    this.data = Object.fromEntries(COLLECTIONS.map((c) => [c, []]));
    if (fs.existsSync(this.file)) {
      const loaded = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const c of COLLECTIONS) this.data[c] = loaded[c] || [];
    }
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  async all(col) {
    return this.data[col];
  }

  async get(col, id) {
    return this.data[col].find((r) => r.id === id);
  }

  async insert(col, record) {
    const row = stamp(record);
    this.data[col].push(row);
    this.save();
    return row;
  }

  async update(col, id, patch) {
    const row = await this.get(col, id);
    if (!row) return null;
    Object.assign(row, patch, { id, updatedAt: new Date().toISOString() });
    this.save();
    return row;
  }

  async remove(col, id) {
    const before = this.data[col].length;
    this.data[col] = this.data[col].filter((r) => r.id !== id);
    const removed = this.data[col].length !== before;
    if (removed) this.save();
    return removed;
  }

  async removeWhere(col, pred) {
    this.data[col] = this.data[col].filter((r) => !pred(r));
    this.save();
  }
}

// One table holds every collection: (collection, id) -> the record as JSON text.
// The table is created on first use, so a brand-new database needs no setup step.
class D1Store {
  constructor(d1) {
    this.d1 = d1;
    this.ready = null;
  }

  init() {
    this.ready ||= this.d1
      .prepare('CREATE TABLE IF NOT EXISTS records (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (col, id))')
      .run();
    return this.ready;
  }

  async all(col) {
    await this.init();
    const { results } = await this.d1.prepare('SELECT data FROM records WHERE col = ? ORDER BY rowid').bind(col).all();
    return results.map((r) => JSON.parse(r.data));
  }

  async get(col, id) {
    await this.init();
    const row = await this.d1.prepare('SELECT data FROM records WHERE col = ? AND id = ?').bind(col, id).first();
    return row ? JSON.parse(row.data) : undefined;
  }

  async insert(col, record) {
    await this.init();
    const row = stamp(record);
    await this.d1.prepare('INSERT INTO records (col, id, data) VALUES (?, ?, ?)').bind(col, row.id, JSON.stringify(row)).run();
    return row;
  }

  async update(col, id, patch) {
    const row = await this.get(col, id);
    if (!row) return null;
    Object.assign(row, patch, { id, updatedAt: new Date().toISOString() });
    await this.d1.prepare('UPDATE records SET data = ? WHERE col = ? AND id = ?').bind(JSON.stringify(row), col, id).run();
    return row;
  }

  async remove(col, id) {
    await this.init();
    const res = await this.d1.prepare('DELETE FROM records WHERE col = ? AND id = ?').bind(col, id).run();
    return res.meta.changes > 0;
  }

  async removeWhere(col, pred) {
    const doomed = (await this.all(col)).filter(pred);
    if (!doomed.length) return;
    const del = this.d1.prepare('DELETE FROM records WHERE col = ? AND id = ?');
    await this.d1.batch(doomed.map((r) => del.bind(col, r.id)));
  }
}

module.exports = { FileStore, D1Store, COLLECTIONS };

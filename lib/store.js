// Tiny JSON-file data store. Good enough for one office; swap for a real
// database later without touching the routes (they only call these helpers).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const COLLECTIONS = ['companies', 'projects', 'certificates', 'connections', 'policies'];

class Store {
  // With a backend ({ saveDb }) and its loaded data, nothing touches the disk.
  constructor(dir, { backend, initial } = {}) {
    this.backend = backend || null;
    this.data = Object.fromEntries(COLLECTIONS.map((c) => [c, []]));
    let loaded = initial || null;
    if (!this.backend) {
      this.dir = dir;
      this.file = path.join(dir, 'db.json');
      fs.mkdirSync(dir, { recursive: true });
      if (fs.existsSync(this.file)) loaded = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    }
    if (loaded) for (const c of COLLECTIONS) this.data[c] = loaded[c] || [];
  }

  save() {
    if (this.backend) return void this.backend.saveDb(this.data);
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  all(col) {
    return this.data[col];
  }

  get(col, id) {
    return this.data[col].find((r) => r.id === id);
  }

  insert(col, record) {
    const now = new Date().toISOString();
    const row = { id: crypto.randomUUID(), createdAt: now, updatedAt: now, ...record };
    this.data[col].push(row);
    this.save();
    return row;
  }

  update(col, id, patch) {
    const row = this.get(col, id);
    if (!row) return null;
    Object.assign(row, patch, { id, updatedAt: new Date().toISOString() });
    this.save();
    return row;
  }

  remove(col, id) {
    const before = this.data[col].length;
    this.data[col] = this.data[col].filter((r) => r.id !== id);
    if (this.data[col].length !== before) this.save();
    return this.data[col].length !== before;
  }

  removeWhere(col, pred) {
    this.data[col] = this.data[col].filter((r) => !pred(r));
    this.save();
  }
}

module.exports = { Store };

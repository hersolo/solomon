// Optional Postgres storage, used when DATABASE_URL is set (e.g. a free Neon
// database). Hosts without a persistent disk lose local files on every restart,
// so the data and uploaded certificate files live in Postgres instead.
const { Pool } = require('pg');

async function openPostgres(url) {
  const pool = new Pool({
    connectionString: url,
    ssl: /sslmode=disable|localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
    max: 3,
  });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_state (id int PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS app_files (id uuid PRIMARY KEY, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
  `);

  // Writes of the whole document are queued so they land in order; only the
  // newest pending snapshot is written if several pile up.
  let pending = null;
  let running = Promise.resolve();
  function saveDb(data) {
    const first = pending === null;
    pending = JSON.stringify(data);
    if (!first) return running;
    running = running.then(async () => {
      const snapshot = pending;
      pending = null;
      await pool.query(
        'INSERT INTO app_state (id, data, updated_at) VALUES (1, $1, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
        [snapshot],
      );
    }).catch((err) => console.error('Saving to the database failed:', err.message));
    return running;
  }

  return {
    async loadDb() {
      const { rows } = await pool.query('SELECT data FROM app_state WHERE id = 1');
      return rows[0] ? rows[0].data : null;
    },
    saveDb,
    flush: () => running,
    files: {
      async put(id, buf) {
        await pool.query('INSERT INTO app_files (id, data) VALUES ($1, $2)', [id, buf]);
      },
      async get(id) {
        const { rows } = await pool.query('SELECT data FROM app_files WHERE id = $1', [id]);
        return rows[0] ? rows[0].data : null;
      },
      async del(id) {
        await pool.query('DELETE FROM app_files WHERE id = $1', [id]);
      },
    },
    async close() {
      await running;
      await pool.end();
    },
  };
}

module.exports = { openPostgres };

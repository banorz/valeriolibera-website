// In-memory stand-in for the D1 binding, on Node's own SQLite with the real
// schema.sql. Used by dev-server.mjs and by the tests; never deployed.
// onQuery(sql, values) is called before each statement; if it throws, the
// statement fails.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function createFakeDb(onQuery = () => {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'));
  return {
    sqlite,
    prepare: (sql) => ({
      bind: (...values) => ({
        async run() {
          onQuery(sql, values);
          const { changes } = sqlite.prepare(sql).run(...values);
          return { success: true, meta: { changes } };
        },
        async first() {
          onQuery(sql, values);
          return sqlite.prepare(sql).get(...values) ?? null;
        }
      })
    })
  };
}

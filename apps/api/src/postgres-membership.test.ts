import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import { PostgresMembershipRepository } from './postgres-membership.js';

function fixture(role?: string) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  let released = false;
  const client = {
    query: async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.startsWith('select role')) return { rows: role === undefined ? [] : [{ role }] };
      return { rows: [] };
    },
    release: () => { released = true; },
  };
  const pool = { connect: async () => client } as unknown as Pool;
  return { pool, calls, wasReleased: () => released };
}

test('membership resolver scopes lookup to the requested organization and returns stored role', async () => {
  const f = fixture('analyst');
  const repository = new PostgresMembershipRepository(f.pool);
  assert.equal(await repository.resolveRole('user-1', 'org-1'), 'analyst');
  assert.deepEqual(f.calls[1], {
    sql: "select set_config('app.organization_id', $1, true)",
    values: ['org-1'],
  });
  assert.deepEqual(f.calls[2], {
    sql: 'select role from organization_members where organization_id = $1 and user_id = $2 limit 1',
    values: ['org-1', 'user-1'],
  });
  assert.equal(f.calls.at(-1)?.sql, 'commit');
  assert.equal(f.wasReleased(), true);
});

test('membership resolver returns undefined for a user without membership', async () => {
  const f = fixture();
  const repository = new PostgresMembershipRepository(f.pool);
  assert.equal(await repository.resolveRole('user-2', 'org-1'), undefined);
  assert.equal(f.wasReleased(), true);
});

test('membership resolver rejects an unknown database role and rolls back', async () => {
  const f = fixture('superuser');
  const repository = new PostgresMembershipRepository(f.pool);
  await assert.rejects(() => repository.resolveRole('user-3', 'org-1'), /unsupported role/);
  assert.equal(f.calls.at(-1)?.sql, 'rollback');
  assert.equal(f.wasReleased(), true);
});

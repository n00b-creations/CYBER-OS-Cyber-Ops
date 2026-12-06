import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { PostgresCrmRepository } from './postgres-repository.js';
import { PostgresMembershipRepository } from './postgres-membership.js';
import { PostgresAuditSink } from './postgres-audit.js';

const appUrl = process.env.TEST_DATABASE_URL;
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL;
const enabled = Boolean(appUrl && adminUrl && process.env.TEST_DATABASE_MIGRATIONS_APPLIED === 'true');

const integration = enabled ? test : test.skip;

integration('PostgreSQL RLS prevents cross-tenant reads and writes', async () => {
  const admin = new Pool({ connectionString: adminUrl });
  const app = new Pool({ connectionString: appUrl });
  const orgA = '11111111-1111-4111-8111-111111111111';
  const orgB = '22222222-2222-4222-8222-222222222222';

  try {
    const roleCheck = await app.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'select rolsuper, rolbypassrls from pg_roles where rolname = current_user',
    );
    assert.equal(roleCheck.rows.length, 1);
    assert.equal(roleCheck.rows[0].rolsuper, false, 'integration app role must not be superuser');
    assert.equal(roleCheck.rows[0].rolbypassrls, false, 'integration app role must not bypass RLS');

    await admin.query('begin');
    await admin.query(
      `insert into organizations (id, name) values ($1, $2), ($3, $4)
       on conflict (id) do update set name = excluded.name`,
      [orgA, 'JARVIS Test A', orgB, 'JARVIS Test B'],
    );
    await admin.query('delete from leads where organization_id in ($1, $2)', [orgA, orgB]);
    await admin.query('delete from audit_events where organization_id in ($1, $2)', [orgA, orgB]);
    await admin.query('delete from organization_members where organization_id in ($1, $2)', [orgA, orgB]);
    await admin.query(
      `insert into organization_members (organization_id, user_id, role)
       values ($1, 'user-a', 'analyst'), ($2, 'user-b', 'viewer')`,
      [orgA, orgB],
    );
    await admin.query(
      `insert into leads (id, organization_id, name, company, email, source, score, stage)
       values (gen_random_uuid(), $1, 'A Lead', 'A Corp', 'a@example.test', 'integration', 90, 'qualified'),
              (gen_random_uuid(), $2, 'B Lead', 'B Corp', 'b@example.test', 'integration', 80, 'qualified')`,
      [orgA, orgB],
    );
    await admin.query('commit');

    const memberships = new PostgresMembershipRepository(app);
    assert.equal(await memberships.resolveRole('user-a', orgA), 'analyst');
    assert.equal(await memberships.resolveRole('user-a', orgB), undefined);
    assert.equal(await memberships.resolveRole('missing-user', orgA), undefined);

    const auditSink = new PostgresAuditSink(app);
    await auditSink.append({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      organizationId: orgA,
      actorUserId: 'user-a',
      correlationId: 'audit-test-a',
      action: 'integration.tenant-a',
      resourceType: 'integration-test',
      outcome: 'success',
      metadata: {},
      createdAt: new Date().toISOString(),
    });
    await auditSink.append({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      organizationId: orgB,
      actorUserId: 'user-b',
      correlationId: 'audit-test-b',
      action: 'integration.tenant-b',
      resourceType: 'integration-test',
      outcome: 'success',
      metadata: {},
      createdAt: new Date().toISOString(),
    });
    const auditClient = await app.connect();
    try {
      await auditClient.query('begin');
      await auditClient.query("select set_config('app.organization_id', $1, true)", [orgA]);
      const visibleAudit = await auditClient.query<{ action: string }>(
        "select action from audit_events where correlation_id like 'audit-test-%' order by action",
      );
      assert.deepEqual(visibleAudit.rows.map(row => row.action), ['integration.tenant-a']);
      await auditClient.query('rollback');
    } finally {
      auditClient.release();
    }

    const repository = new PostgresCrmRepository(app);
    const aLeads = await repository.listLeads(orgA);
    const bLeads = await repository.listLeads(orgB);

    assert.equal(aLeads.length, 1);
    assert.equal(aLeads[0].organizationId, orgA);
    assert.equal(aLeads[0].company, 'A Corp');
    assert.equal(bLeads.length, 1);
    assert.equal(bLeads[0].organizationId, orgB);
    assert.equal(bLeads[0].company, 'B Corp');

    const direct = await app.connect();
    try {
      await direct.query('begin');
      await direct.query("select set_config('app.organization_id', $1, true)", [orgA]);
      const crossTenantRead = await direct.query('select organization_id from leads where organization_id = $1', [orgB]);
      assert.equal(crossTenantRead.rowCount, 0, 'RLS must hide another tenant');
      const crossTenantUpdate = await direct.query(
        "update leads set score = 99 where organization_id = $1",
        [orgB],
      );
      assert.equal(crossTenantUpdate.rowCount, 0, 'RLS must prevent cross-tenant updates');
      const crossTenantDelete = await direct.query(
        'delete from leads where organization_id = $1',
        [orgB],
      );
      assert.equal(crossTenantDelete.rowCount, 0, 'RLS must prevent cross-tenant deletes');
      await assert.rejects(
        () => direct.query(
          `insert into leads (id, organization_id, name, company, email, source, score, stage)
           values (gen_random_uuid(), $1, 'Escape', 'B Corp', 'escape@example.test', 'integration', 1, 'new')`,
          [orgB],
        ),
      );
      await direct.query('rollback');

      await direct.query('begin');
      const noContextRead = await direct.query('select id from leads');
      assert.equal(noContextRead.rowCount, 0, 'RLS must fail closed without tenant context');
      await direct.query('rollback');
    } finally {
      direct.release();
    }
  } finally {
    await admin.query('delete from leads where organization_id in ($1, $2)', [orgA, orgB]);
    await admin.query('delete from audit_events where organization_id in ($1, $2)', [orgA, orgB]);
    await admin.query('delete from organization_members where organization_id in ($1, $2)', [orgA, orgB]);
    await admin.query('delete from organizations where id in ($1, $2)', [orgA, orgB]);
    await Promise.all([app.end(), admin.end()]);
  }
});

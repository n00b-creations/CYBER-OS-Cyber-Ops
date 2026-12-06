import { Pool } from 'pg';
import type { Role } from './auth.js';

const roles = new Set<Role>(['owner', 'admin', 'operator', 'analyst', 'viewer']);

export class PostgresMembershipRepository {
  constructor(private readonly pool: Pool) {}

  async resolveRole(userId: string, organizationId: string): Promise<Role | undefined> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.organization_id', $1, true)", [organizationId]);
      const result = await client.query<{ role: string }>(
        'select role from organization_members where organization_id = $1 and user_id = $2 limit 1',
        [organizationId, userId],
      );
      await client.query('commit');
      const role = result.rows[0]?.role;
      if (role === undefined) return undefined;
      if (!roles.has(role as Role)) {
        throw new Error('Organization membership contains an unsupported role');
      }
      return role as Role;
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

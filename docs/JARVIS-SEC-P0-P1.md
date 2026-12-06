# JARVIS-SEC P0 / P1 Implementation Plan

## P0 — trust and production foundation

- OIDC/OAuth identity integration
- short-lived sessions and revocation
- server-side RBAC
- organization/tenant isolation
- append-only audit events
- secret-manager integration
- request correlation IDs
- structured logging
- health/readiness checks
- error boundaries and failure states
- backup/restore runbook

### Tenant isolation verification gate

PostgreSQL RLS is defense in depth behind API authorization. Tenant-scoped repository operations set `app.organization_id` with `SET LOCAL` inside a transaction before querying tenant tables. The application database role must not be a superuser, must not have `BYPASSRLS`, and must not own the protected tables.

`apps/api/src/tenant-isolation.integration.test.ts` verifies that Organization A and B cannot read each other's records, cross-tenant SELECTs return zero rows, and cross-tenant INSERTs are rejected. It is skipped unless `TEST_DATABASE_URL`, `TEST_DATABASE_ADMIN_URL`, and `TEST_DATABASE_MIGRATIONS_APPLIED=true` are supplied. The test database must already have migrations 001 and 002 applied, and the application test role must not bypass RLS. The GitHub Actions workflow provisions PostgreSQL 16, applies migrations, creates a non-owner/non-superuser/non-BYPASSRLS role, grants table privileges, and runs this integration test against that role.

### Organization membership authorization

When PostgreSQL persistence is enabled, the API validates the JWT subject and organization claim against `organization_members` on every authenticated request. The stored membership role is authoritative; JWT role claims do not grant permissions. A missing membership is rejected with 403. The membership lookup runs inside a transaction with `app.organization_id` set locally, so the existing RLS policy scopes the lookup.

The in-memory adapter remains a development-only compatibility path and uses token role claims. Production deployments must use PostgreSQL and seed organization membership through a trusted administrative/onboarding process. Do not let the browser choose or write its own organization role.

The role policy is covered by `apps/api/src/authz.test.ts`: viewer is read-only, analyst can run AI but cannot mutate CRM records, and operator can perform operational writes but cannot administer security or billing.

## P1 — revenue operations

- lead/company/contact records
- opportunities and stages
- ownership and activity history
- import/export
- duplicate detection
- enrichment adapters
- provenance and confidence for enriched fields
- lead scoring and qualification
- campaign creation/scheduling
- approval queue
- campaign analytics
- global search
- notifications
- command center layouts
- AI Copilot read-only analytics first, then permissioned actions

## Acceptance criteria

A new user must be able to sign in, enter an organization workspace, create/import a lead, inspect provenance and score, create an opportunity, create a campaign, review an AI-generated action, approve/reject it, see the resulting activity, search for the lead, and see the mutation in the audit log.

The demo implementation must never be mistaken for production persistence. Browser mock data is a development/demo mode only and must be replaced with API-backed repositories before marketplace release.


## Database migrations

The API workspace includes a checksum-verified migration runner. It applies lexically ordered SQL migrations once, records SHA-256 checksums in `public.jarvis_schema_migrations`, serializes concurrent runners with a PostgreSQL advisory lock, and executes each migration and ledger insert in one transaction. Editing an already-applied migration causes the runner to fail; add a new numbered migration instead.

Local development:

```bash
# Configure DATABASE_URL for a migration-owner database role.
DB_SSL=false npm run migrate:dev --workspace=@cyber-os/api
```

Production deployment:

```bash
# Build first, then run with a migration-owner DATABASE_URL.
npm run build:api
npm run migrate --workspace=@cyber-os/api
```

Run migrations as a dedicated deployment identity with DDL privileges. The runtime API identity must be a separate restricted role, must not own protected tables, and must not have SUPERUSER or BYPASSRLS. Grant only the table privileges required by the API. Never use the migration-owner credentials as the application runtime credentials.

CI runs the same migration files against an ephemeral PostgreSQL 16 service and exercises tenant isolation using a restricted application role. A successful local type-check alone does not establish RLS correctness; the PostgreSQL integration test must execute.

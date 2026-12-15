import "server-only";
import type { PoolClient } from "pg";
import { getDatabase } from "./database.ts";

export class DatabaseAccessError extends Error {
  status: number;
  constructor(message: string, status = 403) { super(message); this.status = status; }
}
export const STAFF_ROLES = ["neighborhood_admin", "billing_admin", "content_admin", "service_admin"] as const;
export type DatabaseRole = typeof STAFF_ROLES[number] | "super_admin";
export function validUuid(value: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value); }

// Internal server primitive: actorId must come from a verified session, never request data.
export async function withActorTenant<T>(actorId: string, tenantId: string, work: (client: PoolClient, roles: DatabaseRole[]) => Promise<T>, requiredRoles: readonly DatabaseRole[] = []) {
  if (!validUuid(actorId) || !validUuid(tenantId)) throw new DatabaseAccessError("Invalid account or neighborhood", 400);
  const client = await getDatabase().connect();
  try {
    // One round trip: ids are validated UUIDs above, so inlining them is safe. Order matters: context is set before the checks read RLS tables.
    const results = await client.query(`BEGIN; SET LOCAL ROLE proomahan_app;
      SELECT set_config('app.actor_id','${actorId}',true),set_config('app.tenant_id','${tenantId}',true);
      SELECT p.status,p.must_change_password,
        EXISTS(SELECT 1 FROM app.platform_role_assignments r WHERE r.user_id=p.user_id AND r.starts_at<=now() AND r.revoked_at IS NULL) AS platform,
        m.id AS membership,t.id IS NOT NULL AS tenant,set_config('TimeZone',COALESCE(t.timezone,'UTC'),true) AS timezone,
        ARRAY(SELECT a.role::text FROM app.role_assignments a WHERE a.tenant_id=m.tenant_id AND a.membership_id=m.id AND a.starts_at<=now() AND a.ends_at>now() AND (a.revoked_at IS NULL OR a.revoked_at>now())) AS roles
      FROM app.user_profiles p
      LEFT JOIN app.tenant_memberships m ON m.user_id=p.user_id AND m.tenant_id='${tenantId}' AND m.status='active'
      LEFT JOIN app.tenants t ON t.id='${tenantId}' AND t.status='active'
      WHERE p.user_id='${actorId}'`) as unknown as { rows: any[] }[];
    const context = results[results.length - 1].rows[0] as { status: string; must_change_password: boolean; platform: boolean; membership: string | null; tenant: boolean; roles: DatabaseRole[] } | undefined;
    if (context?.status !== "active" || context.must_change_password) throw new DatabaseAccessError("Account requires administrator setup or a password change");
    if (!context.platform && !context.membership) throw new DatabaseAccessError("No active neighborhood membership");
    if (!context.tenant) throw new DatabaseAccessError("Neighborhood is unavailable");
    const roles: DatabaseRole[] = context.platform ? ["super_admin"] : context.roles;
    if (requiredRoles.length && !roles.includes("super_admin") && !roles.some(role => requiredRoles.includes(role))) throw new DatabaseAccessError("Current role does not allow this operation");
    const result = await work(client,roles);
    await client.query("COMMIT"); return result;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}

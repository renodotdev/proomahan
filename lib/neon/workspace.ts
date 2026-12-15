import "server-only";
import type { StaffTodo } from "../staff-todo.ts";
import { getVerifiedSession } from "./auth-server.ts";
import { getDatabase } from "./database.ts";
import { DatabaseAccessError, withActorTenant } from "./tenant-context.ts";

export async function workspaceIdentity() {
 const {data:session}=await getVerifiedSession();
 if(!session?.user) throw new DatabaseAccessError("Silakan masuk terlebih dahulu.",401);
 const profile=await getDatabase().query<{display_name:string;status:string;must_change_password:boolean;phone:string|null;sign_in_identifier:string|null}>(`
  SELECT p.display_name,p.status,p.must_change_password,l.phone_e164 AS phone,
    COALESCE((SELECT min(a.identifier) FROM app_private.admin_login_identifiers a
      JOIN app.platform_role_assignments r ON r.user_id=a.user_id AND r.starts_at<=now() AND r.revoked_at IS NULL
      WHERE a.user_id=p.user_id),l.phone_e164) AS sign_in_identifier
  FROM app.user_profiles p
  LEFT JOIN app_private.phone_login_identifiers l ON l.user_id=p.user_id AND l.disabled_at IS NULL
  WHERE p.user_id=$1`,[session.user.id]);
 const current=profile.rows[0];
 if(!current || current.status!=="active") throw new DatabaseAccessError("Akun belum diaktifkan administrator.");
 const tenants=await getDatabase().query<{id:string;name:string}>(`SELECT t.id,t.name FROM app.tenants t WHERE t.status='active' AND (EXISTS(SELECT 1 FROM app.tenant_memberships m WHERE m.tenant_id=t.id AND m.user_id=$1 AND m.status='active') OR EXISTS(SELECT 1 FROM app.platform_role_assignments r WHERE r.user_id=$1 AND r.starts_at<=now() AND r.revoked_at IS NULL)) ORDER BY t.name`,[session.user.id]);
 return {userId:session.user.id,name:current.display_name,phone:current.phone,signInIdentifier:current.sign_in_identifier,mustChangePassword:current.must_change_password,tenants:tenants.rows};
}

// With no tenant given, the first neighborhood's summary rides along so the client needs one request to start.
export async function workspaceStart() {
 const identity=await workspaceIdentity();
 const tenant=identity.tenants[0]?.id;
 return tenant&&!identity.mustChangePassword?workspaceSummary(tenant,identity):identity;
}

export async function workspaceSummary(tenantId:string, known?:Awaited<ReturnType<typeof workspaceIdentity>>) {
 const identity=known??await workspaceIdentity();
 const summary=await withActorTenant(identity.userId,tenantId,async (db,roles)=>{
  const result=await db.query<{id:string;name:string;cluster_count:number;unread_bills:number}>(`
    SELECT t.id,t.name,
      (SELECT count(*)::int FROM app.clusters c WHERE c.tenant_id=t.id AND c.archived_at IS NULL) AS cluster_count,
      (SELECT count(*)::int FROM app.invoice_participants p
       JOIN app.tenant_memberships m ON (m.tenant_id,m.person_id)=(p.tenant_id,p.person_id)
       JOIN app.invoices i ON (i.tenant_id,i.id)=(p.tenant_id,p.invoice_id)
       WHERE p.tenant_id=t.id AND m.user_id=$2 AND m.status='active' AND i.status='issued'
        AND p.notification_created_at IS NOT NULL AND p.notification_read_at IS NULL) AS unread_bills
    FROM app.tenants t WHERE t.id=$1`,[tenantId,identity.userId]);
  const billing=roles.includes("super_admin")||roles.includes("billing_admin");
  const todo=billing?(await db.query<StaffTodo>(`
    SELECT to_char(CURRENT_DATE,'YYYY-MM') AS month,
      EXISTS(SELECT 1 FROM app.billing_runs WHERE tenant_id=$1 AND scope='all_eligible' AND period=date_trunc('month',CURRENT_DATE)) AS issued,
      CASE WHEN n.next<date_trunc('month',CURRENT_DATE) THEN to_char(n.next,'YYYY-MM') END AS "publishMonth",
      (SELECT count(*)::int FROM app.cash_entries WHERE tenant_id=$1 AND under_review AND voided_at IS NULL AND date_trunc('month',transaction_date)=n.next) AS "publishReview",
      (SELECT count(*)::int FROM app.cash_entries WHERE tenant_id=$1 AND under_review AND voided_at IS NULL) AS review,
      (SELECT count(*)::int FROM app.payments WHERE tenant_id=$1 AND status='submitted') AS pending
    FROM (SELECT (SELECT max(period)+interval '1 month' FROM app.cash_report_months WHERE tenant_id=$1)::date AS next) n`,[tenantId])).rows[0]:null;
  return {...result.rows[0],roles,todo};
 });
 return {...identity,selectedTenant:summary};
}

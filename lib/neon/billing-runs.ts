import "server-only";
import type { PoolClient } from "pg";
import { planMonth, planSummary, type RunPlan, type RunSchedule, type RunUnit } from "../billing-run.ts";
import { realDate } from "./core-input.ts";
import { billingStaff } from "./bill-schedules.ts";
import { DatabaseAccessError, validUuid, withActorTenant } from "./tenant-context.ts";

function runInput(body: Record<string, unknown>) {
  const fail = (message: string): never => { throw new DatabaseAccessError(message, 400); };
  if (typeof body.period !== "string" || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(body.period)) fail("Pilih bulan tagihan.");
  let issueDate = "", dueDate = "";
  try { issueDate = realDate(body.issueDate); dueDate = realDate(body.dueDate); } catch { fail("Tanggal tidak valid."); }
  if ([issueDate, dueDate].some(date => date.startsWith("0000"))) fail("Tanggal tidak valid.");
  if (dueDate < issueDate) fail("Jatuh tempo tidak boleh sebelum tanggal terbit.");
  const key = body.key;
  if (body.apply === true && (typeof key !== "string" || !validUuid(key))) fail("Muat ulang pratinjau sebelum menerbitkan.");
  return { period: `${body.period}-01`, issueDate, dueDate, apply: body.apply === true, key: key as string };
}

export async function loadPlan(db: PoolClient, tenant: string, period: string, unitId?: string) {
  const current = (alias: string) => `${alias}.start_date<=CURRENT_DATE AND (${alias}.end_date IS NULL OR ${alias}.end_date>CURRENT_DATE)`;
  // Payer: the primary current occupant, else any occupant, else the primary owner, else any owner.
  const { rows: units } = await db.query<RunUnit>(`
    WITH candidates AS (
      SELECT o.unit_id,m.person_id,CASE WHEN m.is_primary_contact THEN 0 ELSE 1 END AS priority
      FROM app.unit_occupancies o JOIN app.occupancy_members m ON (m.tenant_id,m.occupancy_id)=(o.tenant_id,o.id)
      WHERE o.tenant_id=$1 AND ${current("o")} AND ${current("m")}
      UNION ALL
      SELECT w.unit_id,w.person_id,CASE WHEN w.is_primary_contact THEN 2 ELSE 3 END FROM app.unit_ownerships w WHERE w.tenant_id=$1 AND ${current("w")}
    )
    SELECT u.id AS "unitId",u.cluster_id AS "clusterId",concat(c.name,' · ',u.number) AS label,
      payer.id AS "payerId",payer.full_name AS "payerName",
      EXISTS (SELECT 1 FROM app.unit_occupancies o WHERE o.tenant_id=$1 AND o.unit_id=u.id AND ${current("o")}) AS occupied
    FROM app.units u JOIN app.clusters c ON (c.tenant_id,c.id)=(u.tenant_id,u.cluster_id) AND c.archived_at IS NULL
    LEFT JOIN LATERAL (SELECT p.id,p.full_name FROM candidates r JOIN app.people p ON p.tenant_id=$1 AND p.id=r.person_id AND p.archived_at IS NULL
      WHERE r.unit_id=u.id ORDER BY r.priority,p.full_name,p.id LIMIT 1) payer ON true
    WHERE u.tenant_id=$1 AND u.archived_at IS NULL
    ORDER BY c.name,u.number,u.id`, [tenant]);
  const { rows: schedules } = await db.query<RunSchedule>(`
    SELECT s.id,f.id AS "feeItemId",f.name,s.amount::numeric(18,0)::text AS amount,s.recurrence,
      s.effective_from::text AS start_date,s.effective_to::text AS end_date,s.vacancy_rule AS "vacancyRule",
      s.scope,s.cluster_id AS "clusterId",s.unit_id AS "unitId"
    FROM app.fee_schedules s JOIN app.fee_items f ON (f.tenant_id,f.id)=(s.tenant_id,s.fee_item_id)
    JOIN app.fee_categories c ON (c.tenant_id,c.id)=(f.tenant_id,f.category_id)
    WHERE s.tenant_id=$1 AND c.code='workspace-bills' AND f.active AND c.active AND s.water_tariff_id IS NULL AND s.amount>0
    ORDER BY f.name,s.id`, [tenant]);
  const keys = async (sql: string) => new Set((await db.query<{ key: string }>(sql, [tenant, period])).rows.map(row => row.key));
  const billed = await keys(`SELECT DISTINCT i.unit_id||':'||it.fee_item_id AS key FROM app.invoices i
    JOIN app.invoice_items it ON (it.tenant_id,it.invoice_id)=(i.tenant_id,i.id)
    WHERE i.tenant_id=$1 AND i.period=$2 AND i.status<>'void' AND it.fee_item_id IS NOT NULL`);
  const exempt = await keys(`SELECT unit_id||':'||fee_item_id AS key FROM app.unit_fee_exceptions
    WHERE tenant_id=$1 AND start_date<=$2 AND (end_date IS NULL OR end_date>$2)`);
  // The one-unscheduled-bill-per-month rule would reject a second unscheduled dues bill for the same payer.
  const manual = await keys(`SELECT unit_id||':'||bill_to_person_id AS key FROM app.invoices
    WHERE tenant_id=$1 AND period=$2 AND status<>'void' AND kind='dues' AND fee_schedule_id IS NULL`);
  return planMonth(period, unitId ? units.filter(unit => unit.unitId === unitId) : units, schedules, billed, exempt, manual);
}

export async function issueMonth(actor: string, tenant: string, body: Record<string, unknown>) {
  const { period, issueDate, dueDate, apply, key } = runInput(body);
  return withActorTenant(actor, tenant, async db => {
    const { rows: [today] } = await db.query<{ date: string; period: string }>(
      "SELECT CURRENT_DATE::text AS date,date_trunc('month',CURRENT_DATE)::date::text AS period");
    if (period > today.period || issueDate > today.date) throw new DatabaseAccessError("Periode dan tanggal terbit tidak boleh setelah bulan berjalan.", 400);
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`billing-run:${tenant}:${period}`]);
    if (apply) {
      const done = await db.query("SELECT id FROM app.billing_runs WHERE tenant_id=$1 AND idempotency_key=$2", [tenant, key]);
      if (done.rows.length) throw new DatabaseAccessError("Penerbitan ini sudah diproses. Muat ulang daftar tagihan.", 409);
    }
    const plan = await loadPlan(db, tenant, period);
    const summary = planSummary(plan);
    if (!apply) return { ...summary, key: crypto.randomUUID() };
    if (!plan.bills.length) throw new DatabaseAccessError("Tidak ada tagihan yang perlu diterbitkan untuk bulan ini.", 409);

    const run = await writeBills(db, tenant, actor, period, issueDate, dueDate, key, "all_eligible", plan.bills);
    await db.query(`INSERT INTO app.audit_events(tenant_id,actor_user_id,action,entity_type,entity_id,summary)
      VALUES ($1,$2,'billing_run.issued','billing_run',$3,jsonb_build_object('period',$4::text,'bills',$5::int,'total',$6::text))`,
    [tenant, actor, run.id, period, summary.bills, summary.total]);
    return summary;
  }, billingStaff);
}

export async function writeBills(db: PoolClient, tenant: string, actor: string, period: string, issueDate: string, dueDate: string,
  key: string, scope: "all_eligible" | "individual", bills: RunPlan["bills"]) {
  const { rows: [run] } = await db.query<{ id: string }>(`INSERT INTO app.billing_runs(tenant_id,period,kind,scope,idempotency_key,created_by)
    VALUES ($1,$2,'dues',$5,$3,$4) RETURNING id`, [tenant, period, key, actor, scope]);
  for (const { unit, lines, total } of bills) {
    const { rows: [invoice] } = await db.query<{ id: string }>(`
      INSERT INTO app.invoices(tenant_id,unit_id,bill_to_person_id,billing_run_id,invoice_number,kind,period,issue_date,due_date,
        bill_to_name_snapshot,unit_label_snapshot,total_amount)
      VALUES ($1,$2,$3,$4,'INV-'||gen_random_uuid(),'dues',$5,$6,$7,$8,$9,$10) RETURNING id`,
    [tenant, unit.unitId, unit.payerId, run.id, period, issueDate, dueDate, unit.payerName, unit.label, String(total)]);
    for (const line of lines) {
      await db.query(`INSERT INTO app.invoice_items(tenant_id,invoice_id,fee_item_id,fee_schedule_id,name_snapshot,category_snapshot,quantity,unit_rate,charge_key)
        VALUES ($1,$2,$3,$4,$5,'Iuran bulanan',1,$6,$7)`,
      [tenant, invoice.id, line.feeItemId, line.id, line.name, line.amount, `month:${period}:${unit.unitId}:${line.feeItemId}`]);
    }
    await db.query("INSERT INTO app.billing_run_units(tenant_id,billing_run_id,unit_id) VALUES ($1,$2,$3)", [tenant, run.id, unit.unitId]);
    await db.query("UPDATE app.invoices SET status='issued',issued_at=now() WHERE tenant_id=$1 AND id=$2", [tenant, invoice.id]);
    await db.query(`
      INSERT INTO app.invoice_participants (tenant_id,invoice_id,person_id,permission,granted_by,notification_created_at)
      SELECT DISTINCT $1::uuid,$2::uuid,m.person_id,'submit_payment',$3::uuid,now()
      FROM app.unit_occupancies o
      JOIN app.occupancy_members m ON (m.tenant_id,m.occupancy_id)=(o.tenant_id,o.id)
      JOIN app.people p ON (p.tenant_id,p.id)=(m.tenant_id,m.person_id)
      WHERE o.tenant_id=$1 AND o.unit_id=$4 AND p.archived_at IS NULL
        AND o.start_date<=CURRENT_DATE AND (o.end_date IS NULL OR o.end_date>CURRENT_DATE)
        AND m.start_date<=CURRENT_DATE AND (m.end_date IS NULL OR m.end_date>CURRENT_DATE)
      ON CONFLICT DO NOTHING`, [tenant, invoice.id, actor, unit.unitId]);
  }
  return run;
}

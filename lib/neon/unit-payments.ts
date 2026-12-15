import "server-only";
import type { PoolClient } from "pg";
import { billingStaff } from "./bill-schedules.ts";
import { loadPlan, writeBills } from "./billing-runs.ts";
import { months } from "../billing-run.ts";
import { realDate } from "./core-input.ts";
import { DatabaseAccessError, validUuid, withActorTenant } from "./tenant-context.ts";

// Staff record money a resident paid for some fees over a range of months, as the workbook's Buku Kas does.
export type Settlement = { unitId: string; feeItemIds: string[]; from: string; through: string; method: "cash" | "bank_transfer"; accountId: string; paidAt: string; key: string };
export type SettlementResult = {
  total: string;
  payments: { payer: string; total: string }[];
  lines: { period: string; fee: string; amount: string }[];
  paid: { period: string; fee: string; feeItemId: string }[];
  missing: { period: string; fee: string; feeItemId: string }[];
  replay?: boolean;
};

const fail = (message: string, status = 400): never => { throw new DatabaseAccessError(message, status); };
const monthPattern = /^20\d{2}-(0[1-9]|1[0-2])$/;

export function settlementInput(body: Record<string, unknown>): Settlement {
  const ids = Array.isArray(body.feeItemIds) ? body.feeItemIds : [];
  if (typeof body.unitId !== "string" || !validUuid(body.unitId)) fail("Pilih unit.");
  if (!ids.length || ids.length > 10 || ids.some(id => typeof id !== "string" || !validUuid(id))) fail("Pilih iuran yang dibayar.");
  if (typeof body.from !== "string" || typeof body.through !== "string" || !monthPattern.test(body.from) || !monthPattern.test(body.through) || body.through < body.from) fail("Periksa rentang bulan.");
  if (body.method !== "cash" && body.method !== "bank_transfer") fail("Pilih cara bayar.");
  if (typeof body.accountId !== "string" || !validUuid(body.accountId)) fail("Pilih akun penerima.");
  if (typeof body.key !== "string" || !validUuid(body.key)) fail("Muat ulang formulir.");
  try { months(body.from as string, body.through as string); } catch { fail("Rentang paling lama 24 bulan."); }
  let paidAt = "";
  try { paidAt = realDate(body.paidAt); } catch { fail("Tanggal bayar tidak valid."); }
  return { unitId: body.unitId as string, feeItemIds: [...new Set(ids as string[])], from: body.from as string, through: body.through as string,
    method: body.method as Settlement["method"], accountId: body.accountId as string, paidAt, key: body.key as string };
}

// Issues the unit's missing bills (also future months, for advance payments), then pays every open line in full.
// With apply=false everything runs inside a savepoint that is rolled back, so the preview is exactly what apply does.
export async function settleUnit(db: PoolClient, tenant: string, actor: string, input: Settlement, apply: boolean): Promise<SettlementResult> {
  const periods = months(input.from, input.through);
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`unit-payment:${tenant}:${input.unitId}`]);
  const replay = await db.query("SELECT 1 FROM app.payments WHERE tenant_id=$1 AND submitted_by=$2 AND client_submission_key=$3", [tenant, actor, input.key]);
  const { rows: [check] } = await db.query<{ account: boolean; future: boolean; unit: boolean }>(`SELECT
      EXISTS (SELECT 1 FROM app.cash_accounts WHERE tenant_id=$1 AND id=$2 AND active AND kind=$3) AS account,
      $4::date>CURRENT_DATE AS future,
      EXISTS (SELECT 1 FROM app.units WHERE tenant_id=$1 AND id=$5 AND archived_at IS NULL) AS unit`,
  [tenant, input.accountId, input.method === "cash" ? "cash" : "bank", input.paidAt, input.unitId]);
  if (!check.unit) fail("Unit tidak ditemukan.", 404);
  if (!check.account) fail("Pilih akun kas atau bank yang sesuai dengan cara bayar.");
  if (check.future) fail("Tanggal bayar tidak boleh setelah hari ini.");

  await db.query("SAVEPOINT settle");
  try {
    for (const period of periods) {
      const plan = await loadPlan(db, tenant, period, input.unitId);
      const bills = plan.bills.filter(bill => bill.lines.some(line => input.feeItemIds.includes(line.feeItemId)));
      if (bills.length) await writeBills(db, tenant, actor, period, input.paidAt < period ? input.paidAt : period, period > input.paidAt ? period : input.paidAt, crypto.randomUUID(), "individual", bills);
    }
    const { rows } = await db.query<{ item: string; invoice: string; payer: string; payer_name: string; period: string; fee_item_id: string; fee: string; remaining: string }>(`
      SELECT it.id AS item,i.id AS invoice,i.bill_to_person_id AS payer,i.bill_to_name_snapshot AS payer_name,to_char(i.period,'YYYY-MM') AS period,
        it.fee_item_id,it.name_snapshot AS fee,(it.line_amount-coalesce((SELECT sum(a.amount) FROM app.payment_allocations a
          JOIN app.payments p ON (p.tenant_id,p.id)=(a.tenant_id,a.payment_id)
          WHERE a.tenant_id=it.tenant_id AND a.invoice_item_id=it.id AND a.stage='verified' AND p.status='verified'
            AND NOT EXISTS (SELECT 1 FROM app.payment_reversals r WHERE (r.tenant_id,r.payment_id)=(p.tenant_id,p.id))),0))::text AS remaining
      FROM app.invoices i JOIN app.invoice_items it ON (it.tenant_id,it.invoice_id)=(i.tenant_id,i.id)
      WHERE i.tenant_id=$1 AND i.unit_id=$2 AND i.status='issued' AND i.period=ANY($3::date[]) AND it.fee_item_id=ANY($4::uuid[])
      ORDER BY i.period,it.name_snapshot,it.id
      FOR UPDATE OF it`, [tenant, input.unitId, periods, input.feeItemIds]);
    const { rows: fees } = await db.query<{ id: string; name: string }>("SELECT id,name FROM app.fee_items WHERE tenant_id=$1 AND id=ANY($2::uuid[])", [tenant, input.feeItemIds]);
    const open = rows.filter(row => BigInt(row.remaining) > 0n);
    const result: SettlementResult = {
      total: String(open.reduce((sum, row) => sum + BigInt(row.remaining), 0n)),
      lines: open.map(row => ({ period: row.period, fee: row.fee, amount: row.remaining })),
      paid: rows.filter(row => BigInt(row.remaining) <= 0n).map(row => ({ period: row.period, fee: row.fee, feeItemId: row.fee_item_id })),
      missing: periods.flatMap(period => fees.filter(fee => !rows.some(row => row.period === period.slice(0, 7) && row.fee_item_id === fee.id))
        .map(fee => ({ period: period.slice(0, 7), fee: fee.name, feeItemId: fee.id }))),
      payments: Object.values(Object.groupBy(open, row => row.payer)).map(group => ({
        payer: group![0].payer_name, total: String(group!.reduce((sum, row) => sum + BigInt(row.remaining), 0n)) })),
    };
    if (replay.rows.length) { await db.query("ROLLBACK TO SAVEPOINT settle"); return { ...result, replay: true }; }
    if (!apply) { await db.query("ROLLBACK TO SAVEPOINT settle"); return result; }

    // Allocations must share one payer per payment, so each payer gets a payment; the first keeps the request key.
    for (const [index, group] of Object.values(Object.groupBy(open, row => row.payer)).entries()) {
      const amount = String(group!.reduce((sum, row) => sum + BigInt(row.remaining), 0n));
      const { rows: [payment] } = await db.query<{ id: string }>(`
        INSERT INTO app.payments (tenant_id,unit_id,bill_to_person_id,submitted_by,origin,method,amount,claimed_paid_at,client_submission_key)
        VALUES ($1,$2,$3,$4,'admin',$5,$6,$7,CASE WHEN $8::int=0 THEN $9::uuid ELSE md5($9::text||':'||$8::text)::uuid END) RETURNING id`,
      [tenant, input.unitId, group![0].payer, actor, input.method, amount, input.paidAt, index, input.key]);
      for (const stage of ["requested", "verified"]) {
        await db.query(`INSERT INTO app.payment_allocations (tenant_id,payment_id,invoice_id,invoice_item_id,stage,amount)
          SELECT $1::uuid,$2::uuid,x.invoice,x.item,$3::text,x.amount FROM unnest($4::uuid[],$5::uuid[],$6::numeric[]) AS x(invoice,item,amount)`,
        [tenant, payment.id, stage, group!.map(row => row.invoice), group!.map(row => row.item), group!.map(row => row.remaining)]);
      }
      await db.query(`UPDATE app.payments SET status='verified',verified_by=$3,verified_at=now(),cash_account_id=$4,updated_at=now()
        WHERE tenant_id=$1 AND id=$2`, [tenant, payment.id, actor, input.accountId]);
      await db.query(`INSERT INTO app.audit_events(tenant_id,actor_user_id,action,entity_type,entity_id,summary)
        VALUES ($1,$2,'payment.recorded','payment',$3,jsonb_build_object('amount',$4::text,'lines',$5::int))`,
      [tenant, actor, payment.id, amount, group!.length]);
    }
    await db.query("RELEASE SAVEPOINT settle");
    return result;
  } catch (error) {
    if ((error as Error).message === "Cash month is published") fail("Bulan tanggal bayar sudah dipublikasikan. Catat dengan tanggal di bulan berjalan.", 409);
    throw error;
  }
}

export async function recordUnitPayment(actor: string, tenant: string, body: Record<string, unknown>) {
  const input = settlementInput(body);
  return withActorTenant(actor, tenant, async db => {
    const result = await settleUnit(db, tenant, actor, input, body.apply === true);
    if (body.apply === true && !result.replay && !result.lines.length) fail("Tidak ada tagihan terbuka untuk iuran dan bulan ini.", 409);
    return result;
  }, billingStaff);
}

export async function paymentOptions(actor: string, tenant: string) {
  return withActorTenant(actor, tenant, async db => {
    // Names make the unit list searchable by who lives there (current occupants, else current owners).
    const units = await db.query(`SELECT u.id,u.code,concat(c.name,' · ',u.number) AS label,coalesce(
        (SELECT string_agg(DISTINCT p.full_name,', ') FROM app.unit_occupancies o JOIN app.occupancy_members m ON (m.tenant_id,m.occupancy_id)=(o.tenant_id,o.id)
          JOIN app.people p ON (p.tenant_id,p.id)=(m.tenant_id,m.person_id) WHERE o.tenant_id=u.tenant_id AND o.unit_id=u.id
          AND o.start_date<=CURRENT_DATE AND (o.end_date IS NULL OR o.end_date>CURRENT_DATE) AND m.start_date<=CURRENT_DATE AND (m.end_date IS NULL OR m.end_date>CURRENT_DATE)),
        (SELECT string_agg(DISTINCT p.full_name,', ') FROM app.unit_ownerships w JOIN app.people p ON (p.tenant_id,p.id)=(w.tenant_id,w.person_id)
          WHERE w.tenant_id=u.tenant_id AND w.unit_id=u.id AND w.start_date<=CURRENT_DATE AND (w.end_date IS NULL OR w.end_date>CURRENT_DATE)),'') AS names
      FROM app.units u JOIN app.clusters c ON (c.tenant_id,c.id)=(u.tenant_id,u.cluster_id) WHERE u.tenant_id=$1 AND u.archived_at IS NULL ORDER BY c.name,u.number`, [tenant]);
    const fees = await db.query(`SELECT DISTINCT f.id,f.name,coalesce(fu.name,f.name) AS fund FROM app.fee_schedules s
      JOIN app.fee_items f ON (f.tenant_id,f.id)=(s.tenant_id,s.fee_item_id) LEFT JOIN app.funds fu ON (fu.tenant_id,fu.id)=(f.tenant_id,f.fund_id)
      WHERE s.tenant_id=$1 AND f.active AND s.water_tariff_id IS NULL ORDER BY fund`, [tenant]);
    const accounts = await db.query("SELECT id,name,kind FROM app.cash_accounts WHERE tenant_id=$1 AND active ORDER BY name,id", [tenant]);
    return { units: units.rows, fees: fees.rows, accounts: accounts.rows };
  }, billingStaff);
}

import "server-only";
import { billingStaff } from "./bill-schedules.ts";
import { DatabaseAccessError, withActorTenant } from "./tenant-context.ts";

export type GridCell = { period: string; fee: string; billed: string; paid: string; pending: boolean };
export type GridRow = { unitId: string; code: string | null; cluster: string; number: string; payer: string | null; cells: GridCell[] };

// ponytail: returns every unit for the window and lets the browser filter and page; move filtering to SQL past ~1,000 units.
export async function billingGrid(actor: string, tenant: string, params: URLSearchParams) {
  const start = params.get("gridStart") ?? "";
  const months = Number(params.get("months"));
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(start) || ![3, 6, 12].includes(months)) throw new DatabaseAccessError("Rentang bulan tidak valid.", 400);
  return withActorTenant(actor, tenant, async db => {
    const current = (alias: string) => `${alias}.start_date<=CURRENT_DATE AND (${alias}.end_date IS NULL OR ${alias}.end_date>CURRENT_DATE)`;
    const { rows: units } = await db.query<Omit<GridRow, "cells">>(`
      SELECT u.id AS "unitId",u.code,c.name AS cluster,u.number,(
        SELECT p.full_name FROM (
          SELECT m.person_id,CASE WHEN m.is_primary_contact THEN 0 ELSE 1 END AS priority FROM app.unit_occupancies o
          JOIN app.occupancy_members m ON (m.tenant_id,m.occupancy_id)=(o.tenant_id,o.id)
          WHERE o.tenant_id=$1 AND o.unit_id=u.id AND ${current("o")} AND ${current("m")}
          UNION ALL
          SELECT w.person_id,CASE WHEN w.is_primary_contact THEN 2 ELSE 3 END FROM app.unit_ownerships w
          WHERE w.tenant_id=$1 AND w.unit_id=u.id AND ${current("w")}
        ) r JOIN app.people p ON p.tenant_id=$1 AND p.id=r.person_id AND p.archived_at IS NULL
        ORDER BY r.priority,p.full_name LIMIT 1) AS payer
      FROM app.units u JOIN app.clusters c ON (c.tenant_id,c.id)=(u.tenant_id,u.cluster_id)
      WHERE u.tenant_id=$1 AND u.archived_at IS NULL
      ORDER BY c.name,u.number,u.id`, [tenant]);
    // One cell per unit, month and fee; the fund name keeps headers short (Kas, IPL, Sampah).
    const { rows: cells } = await db.query<GridCell & { unitId: string }>(`
      SELECT i.unit_id AS "unitId",to_char(i.period,'YYYY-MM') AS period,coalesce(fu.name,it.name_snapshot) AS fee,
        sum(it.line_amount)::text AS billed,
        coalesce(sum((SELECT sum(a.amount) FROM app.payment_allocations a JOIN app.payments p ON (p.tenant_id,p.id)=(a.tenant_id,a.payment_id)
          WHERE a.tenant_id=it.tenant_id AND a.invoice_item_id=it.id AND a.stage='verified' AND p.status='verified'
            AND NOT EXISTS (SELECT 1 FROM app.payment_reversals r WHERE (r.tenant_id,r.payment_id)=(p.tenant_id,p.id)))),0)::text AS paid,
        bool_or(EXISTS (SELECT 1 FROM app.payment_allocations a JOIN app.payments p ON (p.tenant_id,p.id)=(a.tenant_id,a.payment_id)
          WHERE a.tenant_id=it.tenant_id AND a.invoice_item_id=it.id AND a.stage='requested' AND p.status='submitted')) AS pending
      FROM app.invoices i JOIN app.invoice_items it ON (it.tenant_id,it.invoice_id)=(i.tenant_id,i.id)
      LEFT JOIN app.fee_items f ON (f.tenant_id,f.id)=(it.tenant_id,it.fee_item_id)
      LEFT JOIN app.funds fu ON (fu.tenant_id,fu.id)=(f.tenant_id,f.fund_id)
      WHERE i.tenant_id=$1 AND i.status='issued' AND i.period>=$2::date AND i.period<($2::date+make_interval(months=>$3))
      GROUP BY 1,2,3`, [tenant, `${start}-01`, months]);
    const byUnit = Map.groupBy(cells, cell => cell.unitId);
    const fees = [...new Set(cells.map(cell => cell.fee))].sort((a, b) => a.localeCompare(b, "id-ID"));
    return { fees, rows: units.map(unit => ({ ...unit, cells: (byUnit.get(unit.unitId) ?? []).map(({ unitId: _, ...cell }) => cell) })) };
  }, billingStaff);
}

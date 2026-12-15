import "server-only";
import { billingStaff } from "./bill-schedules.ts";
import { realDate } from "./core-input.ts";
import { DatabaseAccessError, validUuid, withActorTenant } from "./tenant-context.ts";

const fail = (message: string, status = 400): never => { throw new DatabaseAccessError(message, status); };
const text = (value: unknown, max: number, label: string, required = true) => {
  const result = typeof value === "string" ? value.trim() : "";
  if ((required && !result) || result.length > max) fail(`Periksa isian ${label}.`);
  return result || null;
};
const monthOf = (value: unknown) => typeof value === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(value) ? `${value}-01` : fail("Pilih bulan.");

export async function cashBook(actor: string, tenant: string, params: URLSearchParams) {
  const period = monthOf(params.get("month"));
  return withActorTenant(actor, tenant, async db => {
    // Balances leave out entries under review; the entry list shows them so they can be checked.
    const { rows: funds } = await db.query(`
      SELECT coalesce(f.name,'Lainnya') AS fund,
        coalesce(sum(CASE l.direction WHEN 'income' THEN l.amount ELSE -l.amount END) FILTER (WHERE l.entry_date<$2::date),0)::text AS opening,
        coalesce(sum(l.amount) FILTER (WHERE l.direction='income' AND date_trunc('month',l.entry_date)=$2::date),0)::text AS income,
        coalesce(sum(l.amount) FILTER (WHERE l.direction='expense' AND date_trunc('month',l.entry_date)=$2::date),0)::text AS expense
      FROM app.fund_ledger l LEFT JOIN app.funds f ON (f.tenant_id,f.id)=(l.tenant_id,l.fund_id)
      WHERE l.tenant_id=$1 AND NOT l.under_review AND l.entry_date<($2::date+interval '1 month')
      GROUP BY 1 ORDER BY 1`, [tenant, period]);
    const { rows: entries } = await db.query(`
      SELECT e.id,e.transaction_date::text AS date,coalesce(f.name,'Lainnya') AS fund,e.direction,e.category,e.amount::text,e.description,
        e.public_description,e.under_review,e.voided_at IS NOT NULL AS voided,a.name AS account
      FROM app.cash_entries e JOIN app.cash_accounts a ON (a.tenant_id,a.id)=(e.tenant_id,e.cash_account_id)
      LEFT JOIN app.funds f ON (f.tenant_id,f.id)=(e.tenant_id,e.fund_id)
      WHERE e.tenant_id=$1 AND date_trunc('month',e.transaction_date)=$2::date
      ORDER BY e.transaction_date,e.created_at,e.id`, [tenant, period]);
    const { rows: published } = await db.query<{ period: string }>(
      "SELECT to_char(period,'YYYY-MM') AS period FROM app.cash_report_months WHERE tenant_id=$1 ORDER BY period", [tenant]);
    const { rows: options } = await db.query(`SELECT
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY code='kas' DESC,name),'[]') FROM app.funds WHERE tenant_id=$1 AND active) AS "fundOptions",
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'kind',kind) ORDER BY name),'[]') FROM app.cash_accounts WHERE tenant_id=$1 AND active) AS accounts`, [tenant]);
    return { balances: funds, entries, published: published.map(row => row.period), ...options[0] };
  }, billingStaff);
}

export async function changeCashBook(actor: string, tenant: string, body: Record<string, unknown>) {
  return withActorTenant(actor, tenant, async db => {
    try {
      if (body.action === "add") {
        const direction = body.direction === "income" || body.direction === "expense" ? body.direction : fail("Pilih jenis transaksi.");
        if (typeof body.fund !== "string" || !validUuid(body.fund) || typeof body.account !== "string" || !validUuid(body.account)) fail("Pilih dana dan akun.");
        let date = "";
        try { date = realDate(body.date); } catch { fail("Tanggal tidak valid."); }
        const amount = typeof body.amount === "string" && /^[1-9]\d{0,11}$/.test(body.amount) ? body.amount : fail("Nominal tidak valid.");
        const { rows: [entry] } = await db.query<{ id: string }>(`
          INSERT INTO app.cash_entries(tenant_id,cash_account_id,fund_id,direction,transaction_date,amount,category,description,public_description,under_review,recorded_by)
          SELECT $1,a.id,f.id,$4,$5,$6,$7,$8,$9,$10,$11 FROM app.cash_accounts a JOIN app.funds f ON f.tenant_id=a.tenant_id AND f.id=$3
          WHERE a.tenant_id=$1 AND a.id=$2 AND a.active AND f.active AND $5::date<=CURRENT_DATE RETURNING id`,
        [tenant, body.account, body.fund, direction, date, amount, text(body.category, 80, "kategori"), text(body.description, 500, "uraian"),
          text(body.publicDescription, 200, "uraian publik", false), body.underReview === true, actor]);
        if (!entry) fail("Periksa dana, akun, dan tanggal (tidak boleh setelah hari ini).");
        await audit("cash_entry.created", "cash_entry", entry.id);
        return entry;
      }
      if (body.action === "review" || body.action === "void") {
        if (typeof body.entry !== "string" || !validUuid(body.entry)) fail("Transaksi tidak ditemukan.", 404);
        const reason = body.action === "void" ? text(body.reason, 500, "alasan pembatalan") : null;
        const { rowCount } = await db.query(body.action === "review"
          ? "UPDATE app.cash_entries SET under_review=false,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND under_review AND voided_at IS NULL"
          : "UPDATE app.cash_entries SET voided_at=now(),void_reason=$3,updated_at=now() WHERE tenant_id=$1 AND id=$2 AND voided_at IS NULL",
        body.action === "review" ? [tenant, body.entry] : [tenant, body.entry, reason]);
        if (!rowCount) fail("Transaksi sudah berubah. Muat ulang buku kas.", 409);
        await audit(`cash_entry.${body.action === "review" ? "reviewed" : "voided"}`, "cash_entry", body.entry as string);
        return { success: true };
      }
      if (body.action === "redate") {
        if (typeof body.entry !== "string" || !validUuid(body.entry)) fail("Transaksi tidak ditemukan.", 404);
        let date = "";
        try { date = realDate(body.date); } catch { fail("Tanggal tidak valid."); }
        // The publish guard rejects a move out of or into a published month; the placeholder note goes once a real date is set.
        const { rows: [entry] } = await db.query<{ old: string }>(`
          UPDATE app.cash_entries e SET transaction_date=$3,description=replace(e.description,' (tanggal belum dikonfirmasi)',''),updated_at=now()
          FROM (SELECT id,transaction_date FROM app.cash_entries WHERE tenant_id=$1 AND id=$2 FOR UPDATE) old
          WHERE e.tenant_id=$1 AND e.id=old.id AND e.voided_at IS NULL AND $3::date<=CURRENT_DATE
          RETURNING old.transaction_date::text AS old`, [tenant, body.entry, date]);
        if (!entry) fail("Tanggal tidak boleh setelah hari ini, dan transaksi yang dibatalkan tidak dapat diubah.", 409);
        await audit("cash_entry.redated", "cash_entry", body.entry as string, { from: entry.old, to: date });
        return { success: true };
      }
      if (body.action === "publish") {
        const period = monthOf(body.month);
        await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`cash-publish:${tenant}`]);
        const { rows: [state] } = await db.query<{ open: boolean; next: boolean; review: number }>(`SELECT
          $2::date<date_trunc('month',CURRENT_DATE) AS open,
          coalesce((SELECT max(period)+interval '1 month' FROM app.cash_report_months WHERE tenant_id=$1)=$2::date,true) AS next,
          (SELECT count(*) FROM app.cash_entries WHERE tenant_id=$1 AND under_review AND voided_at IS NULL
            AND date_trunc('month',transaction_date)=$2::date)::int AS review`, [tenant, period]);
        if (!state.open) fail("Hanya bulan yang sudah berakhir yang dapat dipublikasikan.", 409);
        if (!state.next) fail("Publikasikan bulan secara berurutan, mulai dari bulan setelah publikasi terakhir.", 409);
        if (state.review) fail(`Masih ada ${state.review} transaksi yang perlu dicek di bulan ini.`, 409);
        await db.query("INSERT INTO app.cash_report_months(tenant_id,period,published_by) VALUES ($1,$2,$3)", [tenant, period, actor]);
        await audit("cash_month.published", "cash_report_month", null);
        return { success: true };
      }
      return fail("Tindakan buku kas tidak valid.");
    } catch (error) {
      const failure = error as { message?: string; code?: string };
      if (failure.message === "Cash month is published") fail("Bulan ini sudah dipublikasikan. Catat koreksi di bulan berjalan.", 409);
      if (failure.code === "23505") fail("Bulan ini sudah dipublikasikan.", 409);
      throw error;
    }
    async function audit(action: string, type: string, id: string | null, summary?: object) {
      await db.query("INSERT INTO app.audit_events(tenant_id,actor_user_id,action,entity_type,entity_id,summary) VALUES ($1,$2,$3,$4,$5,$6)", [tenant, actor, action, type, id, summary ?? {}]);
    }
  }, billingStaff);
}

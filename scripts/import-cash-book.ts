import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import nextEnv from "@next/env";
import { Client, type PoolClient } from "pg";
import { monthCount, parseBukuKas, type BookRow } from "../lib/cash-import.ts";
import { WORKBOOK_START } from "../lib/workbook-import.ts";
import { settleUnit } from "../lib/neon/unit-payments.ts";

// Usage: npm run import:cash-book -- <buku-kas.tsv> "<cash account name>" [--apply]
// Fee receipts become staff-recorded payments on the unit's bills (bills for later months are issued early).
// Months before the app's first schedule, and fees a unit is not billed for, become manual income by fund.
// Expenses go to the Kas fund; rows not marked "Tercatat" stay under review. Re-running changes nothing.
const [path, accountName, flag] = process.argv.slice(2);
const start = WORKBOOK_START.slice(0, 7);
const uuidFrom = (text: string) => createHash("md5").update(text).digest("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
const shift = (month: string, by: number) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7); };

async function run() {
  if (!path || !accountName || (flag && flag !== "--apply")) throw new Error("Usage: npm run import:cash-book -- <buku-kas.tsv> \"<cash account name>\" [--apply]");
  const rows = parseBukuKas(await readFile(path, "utf8"));
  nextEnv.loadEnvConfig(process.cwd());
  const connection = new URL(process.env.DATABASE_URL_UNPOOLED || "");
  if (connection.hostname.includes("-pooler")) throw new Error("Use the direct database connection.");
  connection.searchParams.set("sslmode", "verify-full");
  const db = new Client({ connectionString: connection.toString(), connectionTimeoutMillis: 15000 });
  await db.connect();
  const count = { payments: 0, paidLines: 0, paidTotal: 0n, manualIncome: 0, expenses: 0, underReview: 0, replays: 0 };
  const notes: string[] = [];
  try {
    await db.query("BEGIN");
    const { rows: admins } = await db.query<{ tenant: string; actor: string; timezone: string }>(`
      SELECT DISTINCT t.id AS tenant,p.user_id AS actor,t.timezone FROM app.tenants t
      JOIN app.user_profiles p ON p.status='active' AND NOT p.must_change_password
      JOIN app.platform_role_assignments r ON r.user_id=p.user_id AND r.starts_at<=now() AND r.revoked_at IS NULL
      JOIN app_private.admin_login_identifiers a ON a.user_id=p.user_id
      WHERE t.slug='dpark-city' AND t.status='active'`);
    if (admins.length !== 1) throw new Error("Exactly one active D’Park City Super Administrator must have a sign-in ID before importing.");
    const { tenant, actor, timezone } = admins[0];
    await db.query("SET LOCAL ROLE proomahan_app");
    await db.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true),set_config('TimeZone',$3,true),pg_advisory_xact_lock(hashtext($1 || ':cash-book'))", [tenant, actor, timezone]);

    let { rows: [account] } = await db.query<{ id: string }>("SELECT id FROM app.cash_accounts WHERE tenant_id=$1 AND kind='cash' AND active AND lower(name)=lower($2)", [tenant, accountName]);
    if (!account) {
      account = (await db.query<{ id: string }>("INSERT INTO app.cash_accounts(tenant_id,name,kind,opening_date) VALUES ($1,$2,'cash',$3) RETURNING id", [tenant, accountName, WORKBOOK_START])).rows[0];
      notes.push(`Created cash account "${accountName}".`);
    }
    const { rows: fundRows } = await db.query<{ code: string; fund: string; fee: string | null }>(`
      SELECT fu.code,fu.id AS fund,(SELECT f.id FROM app.fee_items f WHERE f.tenant_id=fu.tenant_id AND f.fund_id=fu.id AND f.active LIMIT 1) AS fee
      FROM app.funds fu WHERE fu.tenant_id=$1`, [tenant]);
    const funds = Object.fromEntries(fundRows.map(row => [row.code, row])) as unknown as Record<"kas" | "ipl" | "sampah", { fund: string; fee: string | null }>;
    if (!funds.kas || !funds.ipl || !funds.sampah) throw new Error("Run import:workbook first: the Kas, IPL and Sampah funds are missing.");

    const manual = async (row: BookRow, ref: string, fund: string, direction: "income" | "expense", amount: bigint, date: string, category: string, description: string, publicText: string | null) => {
      const { rowCount } = await db.query(`INSERT INTO app.cash_entries(tenant_id,cash_account_id,fund_id,direction,transaction_date,amount,category,description,public_description,under_review,recorded_by,import_ref)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (tenant_id,import_ref) WHERE import_ref IS NOT NULL DO NOTHING`,
      [tenant, account.id, fund, direction, date, String(amount), category, description.slice(0, 500), publicText?.slice(0, 200) || null, !row.reviewed, actor, ref]);
      if (rowCount) { direction === "income" ? count.manualIncome++ : count.expenses++; if (!row.reviewed) count.underReview++; }
    };
    const { rows: [{ today }] } = await db.query<{ today: string }>("SELECT CURRENT_DATE::text AS today");

    for (const row of rows) {
      if (row.direction === "expense") {
        // Undated rows land on the import date, under review, so they hold back that month's publication until checked.
        const description = row.date ? row.description : `${row.description} (tanggal belum dikonfirmasi)`;
        if (!row.date) row.reviewed = false;
        await manual(row, row.id, funds.kas.fund, "expense", row.amount, row.date ?? today, row.category || "Lainnya", description, row.description);
        continue;
      }
      const { rows: [unit] } = await db.query<{ id: string }>("SELECT id FROM app.units WHERE tenant_id=$1 AND code=$2 AND archived_at IS NULL", [tenant, row.unitCode]);
      if (!unit) { notes.push(`${row.id}: unit ${row.unitCode} not found, skipped.`); continue; }
      if (!row.reviewed) notes.push(`${row.id}: not marked "Tercatat" in the workbook; imported, check it in the app.`);
      const fees = (["kas", "ipl", "sampah"] as const).filter(code => row.perMonth[code] > 0n);
      // Months before the first schedule have no bills: one income entry per fund.
      const earlyThrough = row.through! < start ? row.through! : shift(start, -1);
      if (row.from! < start) {
        const months = BigInt(monthCount(row.from!, earlyThrough));
        for (const code of fees) await manual(row, `${row.id}:${code}:early`, funds[code].fund, "income", row.perMonth[code] * months, row.date!,
          "Iuran warga", `${row.description} (${row.from}–${earlyThrough}, sebelum tagihan aplikasi)`, null);
      }
      if (row.through! < start) continue;
      const from = row.from! < start ? start : row.from!;
      const result = await settleUnit(db as unknown as PoolClient, tenant, actor, {
        unitId: unit.id, feeItemIds: fees.map(code => funds[code].fee!).filter(Boolean), from, through: row.through!,
        method: "cash", accountId: account.id, paidAt: row.date!, key: uuidFrom(`buku-kas:${row.id}`),
      }, true);
      if (result.replay) { count.replays++; continue; }
      count.payments += result.payments.length; count.paidLines += result.lines.length; count.paidTotal += BigInt(result.total);
      if (result.paid.length) notes.push(`${row.id}: ${result.paid.length} line(s) were already paid; that money is recorded as income by fund.`);
      if (result.missing.length) notes.push(`${row.id}: ${result.missing.length} month(s) not billed (vacant unit or exception); recorded as income by fund.`);
      // Money for months the unit is not billed, or that were already paid, is still cash received: keep it by fund.
      for (const line of [...result.missing, ...result.paid]) {
        const code = fees.find(code => funds[code].fee === line.feeItemId);
        if (!code) { notes.push(`${row.id}: could not match fee "${line.fee}".`); continue; }
        await manual(row, `${row.id}:${code}:${line.period}`, funds[code].fund, "income", row.perMonth[code], row.date!, "Iuran warga",
          `${row.description} (${line.period}, tidak tertagih)`, null);
      }
    }
    console.log(JSON.stringify({ ...count, paidTotal: String(count.paidTotal) }, null, 2));
    for (const note of notes) console.log(note);
    await db.query(flag === "--apply" ? "COMMIT" : "ROLLBACK");
    console.log(flag === "--apply" ? "Applied." : "Preview only: rolled back. Add --apply to save.");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    await db.end();
  }
}

run().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });

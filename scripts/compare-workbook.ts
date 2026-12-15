import { readFile } from "node:fs/promises";
import nextEnv from "@next/env";
import { Client } from "pg";
import { monthCount, parseBukuKas } from "../lib/cash-import.ts";
import { compareTicks, parseTicks, type AppState } from "../lib/workbook-compare.ts";
import { clusterKey, unitNumberKey } from "../lib/workbook-import.ts";

// Usage: npm run compare:workbook -- <tagihan-iuran.tsv> [<buku-kas.tsv>]
// Read-only. Compares every unit's paid months per fee with the workbook's ticks, and cash totals with Buku Kas.
// Prints unit codes, months and amounts only: no names.
const [ticksPath, bookPath] = process.argv.slice(2);
const rp = (value: bigint) => `Rp ${value.toLocaleString("id-ID")}`;

async function run() {
  if (!ticksPath) throw new Error("Usage: npm run compare:workbook -- <tagihan-iuran.tsv> [<buku-kas.tsv>]");
  const rows = parseTicks(await readFile(ticksPath, "utf8"));
  nextEnv.loadEnvConfig(process.cwd());
  const db = new Client({ connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL, connectionTimeoutMillis: 15000 });
  await db.connect();
  try {
    await db.query("BEGIN READ ONLY");
    const { rows: [{ tenant }] } = await db.query<{ tenant: string }>("SELECT id AS tenant FROM app.tenants WHERE slug='dpark-city'");
    const { rows: units } = await db.query<{ id: string; code: string | null; cluster: string; number: string }>(`
      SELECT u.id,u.code,c.name AS cluster,u.number FROM app.units u JOIN app.clusters c ON c.id=u.cluster_id
      WHERE u.tenant_id=$1 AND u.archived_at IS NULL`, [tenant]);
    const { rows: lines } = await db.query<{ unit: string; key: string; billed: string; paid: string }>(`
      SELECT i.unit_id AS unit,to_char(i.period,'YYYY-MM')||':'||fu.code AS key,sum(it.line_amount)::text AS billed,
        coalesce(sum((SELECT sum(a.amount) FROM app.payment_allocations a JOIN app.payments p ON p.id=a.payment_id
          WHERE a.invoice_item_id=it.id AND a.stage='verified' AND p.status='verified'
            AND NOT EXISTS (SELECT 1 FROM app.payment_reversals r WHERE r.payment_id=p.id))),0)::text AS paid
      FROM app.invoices i JOIN app.invoice_items it ON it.invoice_id=i.id
      JOIN app.fee_items f ON f.id=it.fee_item_id JOIN app.funds fu ON fu.id=f.fund_id
      WHERE i.tenant_id=$1 AND i.status='issued' GROUP BY 1,2`, [tenant]);
    const state = new Map<string, Map<string, AppState>>();
    for (const line of lines) {
      const map = state.get(line.unit) ?? new Map<string, AppState>();
      map.set(line.key, BigInt(line.paid) >= BigInt(line.billed) ? "paid" : "open");
      state.set(line.unit, map);
    }

    let matched = 0, agreeing = 0, ticked = 0;
    const unmatched: string[] = [];
    const report: string[] = [];
    const kinds = new Map<string, number>();
    for (const row of rows) {
      const found = units.filter(unit => clusterKey(unit.cluster) === clusterKey(row.cluster) && unitNumberKey(unit.number) === unitNumberKey(row.number));
      if (found.length !== 1) { unmatched.push(`${row.cluster} ${row.number} (${found.length} matches)`); continue; }
      matched++;
      ticked += [...row.ticks.values()].filter(tick => tick === "paid").length;
      const differences = compareTicks(row, state.get(found[0].id) ?? new Map());
      if (!differences.length) { agreeing++; continue; }
      for (const difference of differences) {
        const kind = `sheet ${difference.sheet}, app ${difference.app}`;
        kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      }
      report.push(`${found[0].code ?? `${row.cluster} ${row.number}`}: ${differences.map(d => `${d.key} sheet=${d.sheet} app=${d.app}`).join("; ")}`);
    }
    console.log(`Units: ${rows.length} in sheet, ${matched} matched, ${agreeing} agree on every tick. Ticks marked paid in sheet: ${ticked}.`);
    for (const [kind, count] of kinds) console.log(`  ${count} × ${kind}`);
    for (const line of report) console.log(line);
    for (const line of unmatched) console.log(`Not matched: ${line}`);

    if (bookPath) {
      const book = parseBukuKas(await readFile(bookPath, "utf8"));
      const income = book.filter(row => row.direction === "income");
      const sheet = {
        income: income.reduce((sum, row) => sum + row.amount, 0n),
        sampah: income.reduce((sum, row) => sum + row.perMonth.sampah * BigInt(monthCount(row.from!, row.through!)), 0n),
        expense: book.filter(row => row.direction === "expense" && row.date).reduce((sum, row) => sum + row.amount, 0n),
      };
      const { rows: [app] } = await db.query<{ income: string; sampah: string; expense: string }>(`
        SELECT coalesce(sum(amount) FILTER (WHERE direction='income'),0)::text AS income,
          coalesce(sum(amount) FILTER (WHERE direction='income' AND fu.code='sampah'),0)::text AS sampah,
          coalesce(sum(amount) FILTER (WHERE direction='expense' AND NOT under_review),0)::text AS expense
        FROM app.fund_ledger l LEFT JOIN app.funds fu ON fu.id=l.fund_id WHERE l.tenant_id=$1`, [tenant]);
      const check = (name: string, a: bigint, b: bigint) => console.log(`${a === b ? "OK  " : "DIFF"} ${name}: sheet ${rp(a)}, app ${rp(b)}`);
      check("income", sheet.income, BigInt(app.income));
      check("Sampah income", sheet.sampah, BigInt(app.sampah));
      check("Kas + IPL income", sheet.income - sheet.sampah, BigInt(app.income) - BigInt(app.sampah));
      check("dated expenses", sheet.expense, BigInt(app.expense));
      check("net", sheet.income - sheet.expense, BigInt(app.income) - BigInt(app.expense));
    }
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
}

run().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1); });

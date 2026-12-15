import { readFile } from "node:fs/promises";
import nextEnv from "@next/env";
import { Client } from "pg";
import { WORKBOOK_FEES, WORKBOOK_START, clusterKey, parseMasterUnit, unitNumberKey } from "../lib/workbook-import.ts";

// Usage: node --experimental-strip-types scripts/import-workbook.ts <master-unit.tsv> [--apply]
// Without --apply everything runs in a transaction that is rolled back: a full preview with no changes.
const [path, flag] = process.argv.slice(2);
const normalizeName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

async function run() {
  if (!path || (flag && flag !== "--apply")) throw new Error("Usage: node --experimental-strip-types scripts/import-workbook.ts <master-unit.tsv> [--apply]");
  const { units, skipped } = parseMasterUnit(await readFile(path, "utf8"));

  nextEnv.loadEnvConfig(process.cwd());
  const connection = new URL(process.env.DATABASE_URL_UNPOOLED || "");
  if (connection.hostname.includes("-pooler")) throw new Error("Use the direct database connection.");
  connection.searchParams.set("sslmode", "verify-full");
  const db = new Client({ connectionString: connection.toString(), connectionTimeoutMillis: 15000 });
  await db.connect();
  const count = { clusters: 0, unitsCreated: 0, unitsCoded: 0, unitsKept: 0, people: 0, ownerships: 0, occupancies: 0, exceptions: 0, funds: 0, fees: 0, schedules: 0 };
  const notes: string[] = [];
  try {
    await db.query("BEGIN");
    const { rows } = await db.query<{ tenant: string; actor: string }>(`
      SELECT DISTINCT t.id AS tenant,p.user_id AS actor FROM app.tenants t
      JOIN app.user_profiles p ON p.status='active' AND NOT p.must_change_password
      JOIN app.platform_role_assignments r ON r.user_id=p.user_id AND r.starts_at<=now() AND r.revoked_at IS NULL
      JOIN app_private.admin_login_identifiers a ON a.user_id=p.user_id
      WHERE t.slug='dpark-city' AND t.status='active'`);
    if (rows.length !== 1) throw new Error("Exactly one active D’Park City Super Administrator must have a sign-in ID before importing.");
    const { tenant, actor } = rows[0];
    await db.query("SET LOCAL ROLE proomahan_app");
    await db.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.actor_id',$2,true),pg_advisory_xact_lock(hashtext($1 || ':workbook'))", [tenant, actor]);
    const audit = (action: string, type: string, entity: string) => db.query(
      "INSERT INTO app.audit_events(tenant_id,actor_user_id,action,entity_type,entity_id) VALUES ($1,$2,$3,$4,$5)", [tenant, actor, action, type, entity]);

    // Funds, fee items and monthly schedules. Fee items share the code used by the schedule screen.
    const { rows: [category] } = await db.query<{ id: string }>(`
      INSERT INTO app.fee_categories(tenant_id,code,name) VALUES ($1,'workspace-bills','Tagihan terjadwal')
      ON CONFLICT (tenant_id,code) DO UPDATE SET code=EXCLUDED.code RETURNING id`, [tenant]);
    const feeIds: string[] = [];
    for (const fee of WORKBOOK_FEES) {
      const { rows: [fund] } = await db.query<{ id: string; created: boolean }>(`
        INSERT INTO app.funds(tenant_id,code,name) VALUES ($1,$2,$3)
        ON CONFLICT (tenant_id,code) DO UPDATE SET code=EXCLUDED.code RETURNING id,(xmax=0) AS created`, [tenant, fee.fund, fee.name]);
      if (fund.created) { count.funds++; await audit("fund.created", "fund", fund.id); }
      const { rows: found } = await db.query<{ id: string; fund_id: string | null }>(`
        SELECT id,fund_id FROM app.fee_items WHERE tenant_id=$1 AND active AND lower(name)=ANY($2::text[])`,
      [tenant, [fee.name, ...fee.aliases].map(name => name.toLowerCase())]);
      if (found.length > 1) throw new Error(`More than one active fee matches "${fee.name}". Resolve it before importing.`);
      let item = found[0];
      if (!item) {
        item = (await db.query<{ id: string; fund_id: string }>(`INSERT INTO app.fee_items(tenant_id,category_id,code,name,fund_id)
          VALUES ($1,$2,'workspace-bill-'||md5(lower($3)),$3,$4) RETURNING id,fund_id`, [tenant, category.id, fee.name, fund.id])).rows[0];
        count.fees++;
      } else if (!item.fund_id) {
        item = (await db.query<{ id: string; fund_id: string }>("UPDATE app.fee_items SET fund_id=$3 WHERE tenant_id=$1 AND id=$2 RETURNING id,fund_id",
          [tenant, item.id, fund.id])).rows[0];
      }
      if (item.fund_id !== fund.id) throw new Error(`Fee "${fee.name}" already pays into another fund. Resolve it before importing.`);
      feeIds.push(item.id);
      const vacancy = fee.skipWhenVacant ? "skip" : "charge_owner";
      const { rows: existing } = await db.query<{ id: string; amount: string }>(`
        SELECT id,amount::text FROM app.fee_schedules WHERE tenant_id=$1 AND fee_item_id=$2 AND recurrence='monthly' AND effective_to IS NULL`, [tenant, item.id]);
      if (existing.length) {
        if (existing.some(row => row.amount !== fee.amount)) notes.push(`Fee ${fee.name}: an existing monthly schedule has a different amount; left unchanged.`);
        // Keep the schedule and its issued bills; only set who pays and what happens when the unit is empty.
        const { rowCount } = await db.query(`UPDATE app.fee_schedules SET payer_rule='occupant',vacancy_rule=$3
          WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND (payer_rule,vacancy_rule) IS DISTINCT FROM ('occupant',$3)`,
        [tenant, existing.map(row => row.id), vacancy]);
        if (rowCount) notes.push(`Fee ${fee.name}: existing schedule now bills the occupant (owner when empty)${fee.skipWhenVacant ? ", skipped when empty" : ""}.`);
        continue;
      }
      const { rows: [schedule] } = await db.query<{ id: string }>(`
        INSERT INTO app.fee_schedules(tenant_id,fee_item_id,scope,amount,recurrence,effective_from,payer_rule,vacancy_rule)
        VALUES ($1,$2,'tenant',$3,'monthly',$4,'occupant',$5) RETURNING id`,
      [tenant, item.id, fee.amount, WORKBOOK_START, vacancy]);
      count.schedules++;
      await audit("bill_schedule.created", "fee_schedule", schedule.id);
    }

    // Units and their owner/occupant links.
    const { rows: clusters } = await db.query<{ id: string; name: string; code: string; archived_at: string | null }>(
      "SELECT id,name,code,archived_at FROM app.clusters WHERE tenant_id=$1", [tenant]);
    for (const row of units) {
      const label = `${row.code} (line ${row.line})`;
      const clusterMatches = clusters.filter(c => clusterKey(c.name) === clusterKey(row.cluster) || clusterKey(c.code) === clusterKey(row.cluster));
      if (clusterMatches.length > 1 || clusterMatches[0]?.archived_at) throw new Error(`${label}: resolve the cluster match for "${row.cluster}" first.`);
      let cluster = clusterMatches[0];
      if (!cluster) {
        cluster = (await db.query("INSERT INTO app.clusters(tenant_id,code,name) VALUES ($1,$2,$3) RETURNING id,name,code,archived_at",
          [tenant, row.code.slice(0, 3), row.cluster])).rows[0];
        clusters.push(cluster);
        count.clusters++;
      }

      const { rows: candidates } = await db.query<{ id: string; number: string; code: string | null; archived_at: string | null }>(`
        SELECT id,number,code,archived_at FROM app.units WHERE tenant_id=$1 AND (code=$2 OR cluster_id=$3) FOR UPDATE`, [tenant, row.code, cluster.id]);
      const byCode = candidates.filter(u => u.code === row.code);
      const matches = byCode.length ? byCode : candidates.filter(u => unitNumberKey(u.number) === unitNumberKey(row.number));
      if (matches.length > 1 || matches[0]?.archived_at) throw new Error(`${label}: resolve the existing unit match first.`);
      let unit = matches[0];
      if (unit?.code && unit.code !== row.code) throw new Error(`${label}: the matching unit already has code ${unit.code}.`);
      if (!unit) {
        unit = (await db.query(`INSERT INTO app.units(tenant_id,cluster_id,number,code,source,verified)
          VALUES ($1,$2,$3,$4,$5,false) RETURNING id,number,code,archived_at`, [tenant, cluster.id, row.number, row.code, row.source])).rows[0];
        count.unitsCreated++;
      } else if (!unit.code) {
        await db.query("UPDATE app.units SET code=$3,source=coalesce(source,$4) WHERE tenant_id=$1 AND id=$2", [tenant, unit.id, row.code, row.source]);
        count.unitsCoded++;
      } else count.unitsKept++;

      if (row.exempt) {
        for (const fee of feeIds) {
          const { rowCount } = await db.query(`INSERT INTO app.unit_fee_exceptions(tenant_id,unit_id,fee_item_id,reason,note,start_date,recorded_by)
            VALUES ($1,$2,$3,'not_applicable','Fasilitas umum',$4,$5) ON CONFLICT DO NOTHING`, [tenant, unit.id, fee, WORKBOOK_START, actor]);
          count.exceptions += rowCount ?? 0;
        }
      }

      const current = "start_date<=CURRENT_DATE AND (end_date IS NULL OR end_date>CURRENT_DATE)";
      const { rows: [links] } = await db.query<{ owned: boolean; occupied: boolean }>(`SELECT
        EXISTS (SELECT 1 FROM app.unit_ownerships WHERE tenant_id=$1 AND unit_id=$2 AND ${current}) AS owned,
        EXISTS (SELECT 1 FROM app.unit_occupancies WHERE tenant_id=$1 AND unit_id=$2 AND ${current}) AS occupied`, [tenant, unit.id]);
      let person: string | undefined;
      const owner = async () => {
        if (person || !row.owner) return person;
        for (const name of row.names) {
          const { rows: people } = await db.query<{ id: string }>(`SELECT id FROM app.people WHERE tenant_id=$1 AND archived_at IS NULL
            AND lower(regexp_replace(btrim(full_name),'\\s+',' ','g'))=$2`, [tenant, normalizeName(name)]);
          if (people.length > 1) throw new Error(`${label}: more than one resident has the name in the workbook. Link it by hand.`);
          if (people.length) return person = people[0].id;
        }
        person = (await db.query<{ id: string }>("INSERT INTO app.people(tenant_id,full_name) VALUES ($1,$2) RETURNING id", [tenant, row.owner])).rows[0].id;
        count.people++;
        return person;
      };
      if (!row.owner && !row.exempt) notes.push(`${label}: no owner name in the workbook; unit imported without an owner.`);
      if (row.owner && !links.owned) {
        await db.query(`INSERT INTO app.unit_ownerships(tenant_id,unit_id,person_id,start_date,source,verified)
          VALUES ($1,$2,$3,$4,$5,false)`, [tenant, unit.id, await owner(), WORKBOOK_START, row.source]);
        count.ownerships++;
      }
      if (row.occupancy && !links.occupied) {
        const { rows: [stay] } = await db.query<{ id: string }>(`INSERT INTO app.unit_occupancies(tenant_id,unit_id,occupancy_type,start_date,recorded_by,source,verified)
          VALUES ($1,$2,$3,$4,$5,$6,false) RETURNING id`, [tenant, unit.id, row.occupancy, WORKBOOK_START, actor, row.source]);
        const member = row.occupancy === "owner_occupied" ? await owner() : undefined;
        if (member) await db.query(`INSERT INTO app.occupancy_members(tenant_id,occupancy_id,person_id,start_date,is_primary_contact)
          VALUES ($1,$2,$3,$4,true)`, [tenant, stay.id, member, WORKBOOK_START]);
        if (row.occupancy === "rented") notes.push(`${label}: rented, renter not named in the workbook; bills go to the owner until a renter is added.`);
        count.occupancies++;
      }
      await audit("workbook.unit_imported", "unit", unit.id);
    }

    await db.query(flag === "--apply" ? "COMMIT" : "ROLLBACK");
  } catch (failure) {
    await db.query("ROLLBACK");
    if (typeof failure === "object" && failure && "code" in failure) throw new Error(`Database rejected the import (${(failure as { code: string }).code}). No rows were applied.`);
    throw failure;
  } finally { await db.end(); }

  console.log(flag === "--apply" ? "Imported." : "Preview only (rolled back). Re-run with --apply to save.");
  console.table(count);
  for (const row of skipped) console.log(`Skipped line ${row.line} ${row.label}: ${row.reason}`);
  for (const note of notes) console.log(`Note: ${note}`);
}
run().catch(failure => { console.error((failure as Error).message); process.exitCode = 1; });

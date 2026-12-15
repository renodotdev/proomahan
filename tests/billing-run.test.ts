import test from "node:test";
import assert from "node:assert/strict";
import { months, planMonth, planSummary, type RunSchedule, type RunUnit } from "../lib/billing-run.ts";

const schedule = (feeItemId: string, amount: string, vacancyRule: "skip" | "charge_owner", extra: Partial<RunSchedule> = {}): RunSchedule => ({
  id: `s-${feeItemId}`, feeItemId, name: feeItemId, amount, recurrence: "monthly", start_date: "2026-11-01", end_date: null,
  vacancyRule, scope: "tenant", clusterId: null, unitId: null, ...extra,
});
const unit = (unitId: string, extra: Partial<RunUnit> = {}): RunUnit => ({
  unitId, clusterId: "c1", label: unitId, payerId: `p-${unitId}`, payerName: unitId, occupied: true, ...extra,
});
const fees = [schedule("Kas", "15000", "charge_owner"), schedule("IPL", "50000", "charge_owner"), schedule("Sampah", "20000", "skip")];
const none = new Set<string>();

test("one bill per unit with every fee that applies", () => {
  const plan = planMonth("2026-12-01", [unit("A"), unit("B")], fees, none, none, none);
  assert.deepEqual(plan.bills.map(bill => [bill.unit.unitId, bill.lines.map(line => line.name), bill.total]),
    [["A", ["Kas", "IPL", "Sampah"], 85000n], ["B", ["Kas", "IPL", "Sampah"], 85000n]]);
  assert.equal(planSummary(plan).total, "170000");
});

test("skips already billed, exempt and vacant fees, and units without a payer", () => {
  const plan = planMonth("2026-11-01",
    [unit("billed"), unit("office"), unit("empty", { occupied: false }), unit("nobody", { payerId: null }), unit("manual")],
    fees, new Set(["billed:IPL"]), new Set(["office:Kas", "office:IPL", "office:Sampah"]), new Set(["manual:p-manual"]));
  const lines = Object.fromEntries(plan.bills.map(bill => [bill.unit.unitId, bill.lines.map(line => line.name)]));
  assert.deepEqual(lines, { billed: ["Kas", "Sampah"], empty: ["Kas", "IPL"] });
  assert.deepEqual(plan.skipped, { noPayer: ["nobody"], manualBill: ["manual"], alreadyBilled: 1, exempt: 3, vacant: 1 });
});

test("respects schedule dates and cluster or unit scope", () => {
  const scoped = [
    schedule("Late", "1000", "charge_owner", { start_date: "2027-01-01" }),
    schedule("Cluster", "2000", "charge_owner", { scope: "cluster", clusterId: "c2" }),
    schedule("Unit", "3000", "charge_owner", { scope: "unit", unitId: "B" }),
  ];
  const plan = planMonth("2026-12-01", [unit("A"), unit("B", { clusterId: "c2" })], scoped, none, none, none);
  assert.deepEqual(plan.bills.map(bill => [bill.unit.unitId, bill.lines.map(line => line.name)]), [["B", ["Cluster", "Unit"]]]);
});

test("month ranges cross the year and stop at 24", () => {
  assert.deepEqual(months("2026-11", "2027-02"), ["2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01"]);
  assert.deepEqual(months("2026-11", "2026-11"), ["2026-11-01"]);
  assert.equal(months("2026-01", "2027-12").length, 24);
  assert.throws(() => months("2026-01", "2028-01"), /24 bulan/);
});

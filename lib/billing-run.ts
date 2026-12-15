import { occursInPeriod, type BillingFrequency } from "./neon/invoice-input.ts";

// Plans one month of recurring bills: one bill per unit, one line per fee that applies. No database access.
export type RunUnit = { unitId: string; clusterId: string; label: string; payerId: string | null; payerName: string | null; occupied: boolean };
export type RunSchedule = {
  id: string; feeItemId: string; name: string; amount: string; recurrence: BillingFrequency;
  start_date: string; end_date: string | null; vacancyRule: "skip" | "charge_owner";
  scope: "tenant" | "cluster" | "unit"; clusterId: string | null; unitId: string | null;
};
export type RunBill = { unit: RunUnit; lines: RunSchedule[]; total: bigint };
export type RunPlan = {
  bills: RunBill[];
  skipped: { noPayer: string[]; manualBill: string[]; alreadyBilled: number; exempt: number; vacant: number };
};

// `billed` and `exempt` hold `${unitId}:${feeItemId}`; `manual` holds `${unitId}:${personId}` of unscheduled bills for the month.
export function planMonth(period: string, units: RunUnit[], schedules: RunSchedule[], billed: Set<string>, exempt: Set<string>, manual: Set<string>): RunPlan {
  const plan: RunPlan = { bills: [], skipped: { noPayer: [], manualBill: [], alreadyBilled: 0, exempt: 0, vacant: 0 } };
  const due = schedules.filter(schedule => occursInPeriod(schedule, period));
  for (const unit of units) {
    const lines = due.filter(schedule => {
      if (schedule.scope === "cluster" && schedule.clusterId !== unit.clusterId) return false;
      if (schedule.scope === "unit" && schedule.unitId !== unit.unitId) return false;
      const key = `${unit.unitId}:${schedule.feeItemId}`;
      if (billed.has(key)) return void plan.skipped.alreadyBilled++, false;
      if (exempt.has(key)) return void plan.skipped.exempt++, false;
      if (!unit.occupied && schedule.vacancyRule === "skip") return void plan.skipped.vacant++, false;
      return true;
    });
    if (!lines.length) continue;
    if (!unit.payerId) { plan.skipped.noPayer.push(unit.label); continue; }
    if (manual.has(`${unit.unitId}:${unit.payerId}`)) { plan.skipped.manualBill.push(unit.label); continue; }
    plan.bills.push({ unit, lines, total: lines.reduce((sum, line) => sum + BigInt(line.amount), 0n) });
  }
  return plan;
}

export const planSummary = (plan: RunPlan) => ({
  bills: plan.bills.length,
  lines: plan.bills.reduce((sum, bill) => sum + bill.lines.length, 0),
  total: String(plan.bills.reduce((sum, bill) => sum + bill.total, 0n)),
  fees: Object.values(Object.groupBy(plan.bills.flatMap(bill => bill.lines), line => line.name))
    .map(lines => ({ name: lines![0].name, count: lines!.length, total: String(lines!.reduce((sum, line) => sum + BigInt(line.amount), 0n)) })),
  skipped: plan.skipped,
});

// Month starts from one YYYY-MM to another, inclusive, at most 24.
export function months(from: string, through: string) {
  const list: string[] = [];
  let [year, month] = from.split("-").map(Number);
  for (let current = from; current <= through; current = `${year}-${String(month).padStart(2, "0")}`) {
    if (list.length === 24) throw new RangeError("Rentang paling lama 24 bulan.");
    list.push(`${current}-01`);
    [year, month] = month === 12 ? [year + 1, 1] : [year, month + 1];
  }
  return list;
}

import test from "node:test";
import assert from "node:assert/strict";
import { compareTicks, parseTicks } from "../lib/workbook-compare.ts";

const tsv = [
  "TAGIHAN & IURAN",
  ["NAMA", "UNIT", "TUNGGAKAN SEBELUMNYA (BULAN)", "", "", "2026", "", "", "", "", "", "2027", "", "", "", "TUNGGAKAN PERIODE (Rp)"].join("\t"),
  ["", "", "", "", "", "Nov", "", "", "Des", "", "", "Jan", "", ""].join("\t"),
  ["", "", "IPL", "KAS", "SAMPAH", "KAS", "IPL", "SAMPAH", "KAS", "IPL", "SAMPAH", "KAS", "IPL", "SAMPAH", "", "IPL"].join("\t"),
  ["", "", "", "", "", "Rp 15.000", "Rp 50.000"].join("\t"),
  ["Someone", "Alexandria A-4", "", "", "", "TRUE", "FALSE", "TRUE", "FALSE", "FALSE", "×", "FALSE", "FALSE", "FALSE", "", "Rp 50.000"].join("\t"),
  ["Other", "Granada B-8-9", "", "", "", "TRUE", "FALSE", "FALSE", "TRUE", "FALSE", "FALSE", "FALSE", "FALSE", "TRUE"].join("\t"),
].join("\n");

test("reads ticks per month and fee, across the year break", () => {
  const rows = parseTicks(tsv);
  assert.deepEqual(rows.map(row => [row.cluster, row.number]), [["Alexandria", "A-4"], ["Granada", "B-8-9"]]);
  assert.equal(rows[0].ticks.size, 9);
  assert.equal(rows[0].ticks.get("2026-11:kas"), "paid");
  assert.equal(rows[0].ticks.get("2026-12:sampah"), "exempt");
  assert.equal(rows[1].ticks.get("2027-01:sampah"), "paid");
  assert.equal(rows[1].ticks.get("2026-11:ipl"), "open");
});

test("reports only ticks that disagree with the app", () => {
  const [row] = parseTicks(tsv);
  const app = new Map([["2026-11:kas", "paid"], ["2026-11:sampah", "open"], ["2026-12:kas", "paid"]] as const);
  assert.deepEqual(compareTicks(row, new Map(app)), [
    { key: "2026-11:sampah", sheet: "paid", app: "open" },
    { key: "2026-12:kas", sheet: "open", app: "paid" },
  ]);
  assert.throws(() => parseTicks("nothing"), /NAMA/);
});

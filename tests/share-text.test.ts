import test from "node:test";
import assert from "node:assert/strict";
import { receiptText, unpaidText } from "../lib/share-text.ts";

test("receipt lists unit, payer, written-out date, method, lines and total", () => {
  assert.equal(receiptText({
    neighborhood: "D'Park City", unit: { code: "ALX-A02", label: "Alexandria · A2" }, payers: ["Rokayah"],
    paidAt: "2026-12-15", method: "cash", account: "Kas Bendahara",
    lines: [{ period: "2026-12", fee: "Kas", amount: "15000" }], total: "15000",
  }), [
    "Kwitansi iuran D'Park City",
    "Unit: ALX-A02 · Alexandria · A2",
    "Dibayar oleh: Rokayah",
    "Tanggal bayar: 15 Desember 2026",
    "Cara bayar: Tunai ke Kas Bendahara",
    "",
    "Desember 2026 · Kas: Rp\u00a015.000",
    "Total: Rp\u00a015.000",
    "",
    "Diterima oleh pengurus. Terima kasih.",
  ].join("\n"));
});

test("receipt handles bank transfer, several payers and months, and missing details", () => {
  const text = receiptText({
    neighborhood: "", payers: ["Budi", "Sari"], paidAt: "2027-01-01", method: "bank_transfer",
    lines: [{ period: "2026-12", fee: "IPL", amount: "50000" }, { period: "2027-01", fee: "IPL", amount: "50000" }], total: "100000",
  }).split("\n");
  assert.equal(text[0], "Kwitansi iuran");
  assert.equal(text[1], "Unit: -");
  assert.equal(text[2], "Dibayar oleh: Budi, Sari");
  assert.equal(text[3], "Tanggal bayar: 1 Januari 2027");
  assert.equal(text[4], "Cara bayar: Transfer bank");
  assert.deepEqual(text.slice(6, 9), ["Desember 2026 · IPL: Rp\u00a050.000", "Januari 2027 · IPL: Rp\u00a050.000", "Total: Rp\u00a0100.000"]);
});

test("unpaid list shows unit, payer and amount, then a count", () => {
  assert.equal(unpaidText("D'Park City", "2026-12", [
    { unit: "ALX-A02", payer: "Rokayah", remaining: "85000" },
    { unit: "ALX-A08", payer: null, remaining: "65000" },
  ]), [
    "Iuran Desember 2026 D'Park City yang belum lunas:",
    "• ALX-A02 · Rokayah: Rp\u00a085.000",
    "• ALX-A08: Rp\u00a065.000",
    "2 unit. Mohon segera dilunasi, terima kasih.",
  ].join("\n"));
});

test("unpaid list says everyone paid when nothing is left", () => {
  assert.equal(unpaidText("", "2027-01", []), "Iuran Januari 2027 yang belum lunas:\nSemua unit sudah lunas. Terima kasih.");
});

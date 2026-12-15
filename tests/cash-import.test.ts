import test from "node:test";
import assert from "node:assert/strict";
import { bookMonth, monthCount, parseBukuKas } from "../lib/cash-import.ts";

const header = ["ID transaksi", "Tanggal", "Tahun", "Sumber", "Jenis", "Kategori", "Uraian", "ID unit", "Kas masuk (Rp)", "Kas keluar (Rp)",
  "Bukti / referensi", "Status", "Jejak audit", "Catatan / rekonsiliasi", "Bulan (otomatis)", "Periode iuran mulai", "Periode iuran akhir",
  "Bagian Kas (gabungan)", "Periode akhir efektif", "Jumlah bulan iuran", "Kas / bulan", "IPL / bulan", "Sampah / bulan"];
const row = (values: Record<number, string>) => header.map((_, index) => values[index] ?? "").join("\t");
const tsv = (...rows: string[]) => ["BUKU KAS", "", header.join("\t"), ...rows].join("\n");

test("reads receipts with a month range and expenses", () => {
  const rows = parseBukuKas(tsv(
    row({ 0: "KAS-1", 1: "01/11/2026", 4: "Pemasukan", 5: "Kas warga", 7: "GRA-B01", 8: "Rp 210.000", 11: "Tercatat", 15: "Nov 2026", 16: "Des 2027", 20: "Rp 15.000", 21: "0", 22: "0" }),
    row({ 0: "KAS-2", 1: "19/11/2026", 4: "Pemasukan", 7: "GRA-A09b", 8: "Rp 175.000", 11: "Belum dicek", 15: "Jun 2026", 16: "Okt 2026", 20: "Rp 15.000", 22: "Rp 20.000" }),
    row({ 0: "KAS-3", 4: "Pengeluaran", 5: "Administrasi", 6: "Spidol", 9: "Rp 9.000", 11: "Perlu ditinjau" }),
    row({ 19: "0", 20: "0" }),
  ));
  assert.deepEqual(rows.map(r => [r.id, r.direction, r.date, r.from, r.through, String(r.amount), r.reviewed]), [
    ["KAS-1", "income", "2026-11-01", "2026-11", "2027-12", "210000", true],
    ["KAS-2", "income", "2026-11-19", "2026-06", "2026-10", "175000", false],
    ["KAS-3", "expense", null, null, null, "9000", false],
  ]);
  assert.deepEqual(rows[1].perMonth, { kas: 15000n, ipl: 0n, sampah: 20000n });
});

test("single-month receipts and sanity checks", () => {
  const [only] = parseBukuKas(tsv(row({ 0: "KAS-1", 1: "05/12/2026", 4: "Pemasukan", 7: "ALX-D02", 8: "Rp 35.000", 15: "Des 2026", 20: "Rp 15.000", 22: "Rp 20.000" })));
  assert.equal(only.through, "2026-12");
  assert.throws(() => parseBukuKas(tsv(row({ 0: "KAS-1", 1: "05/12/2026", 4: "Pemasukan", 7: "X", 8: "Rp 30.000", 15: "Des 2026", 20: "Rp 15.000" }))), /jumlah bulan/);
  assert.throws(() => parseBukuKas(tsv(row({ 0: "K", 4: "Pengeluaran", 9: "Rp 1" }), row({ 0: "K", 4: "Pengeluaran", 9: "Rp 1" }))), /dua kali/);
  assert.throws(() => parseBukuKas("nothing"), /ID transaksi/);
  assert.equal(bookMonth("Agu 2027"), "2027-08");
  assert.equal(monthCount("2026-11", "2027-04"), 6);
});

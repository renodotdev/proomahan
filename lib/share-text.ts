// Text residents receive by WhatsApp or print: the payment receipt and the unpaid list.
const rupiah = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const month = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" });
const day = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const monthLabel = (period: string) => month.format(new Date(`${period}-01T00:00:00Z`));

export type Receipt = {
  neighborhood: string;
  unit?: { code: string | null; label: string };
  payers: string[];
  paidAt: string;
  method: string;
  account?: string;
  lines: { period: string; fee: string; amount: string }[];
  total: string;
};

export function receiptText(r: Receipt) {
  return [`Kwitansi iuran ${r.neighborhood}`.trim(),
    `Unit: ${r.unit ? `${r.unit.code ? `${r.unit.code} · ` : ""}${r.unit.label}` : "-"}`,
    `Dibayar oleh: ${r.payers.join(", ") || "-"}`,
    `Tanggal bayar: ${day.format(new Date(`${r.paidAt}T00:00:00Z`))}`,
    `Cara bayar: ${r.method === "bank_transfer" ? "Transfer bank" : "Tunai"}${r.account ? ` ke ${r.account}` : ""}`,
    "",
    ...r.lines.map(line => `${monthLabel(line.period)} · ${line.fee}: ${rupiah.format(BigInt(line.amount))}`),
    `Total: ${rupiah.format(BigInt(r.total))}`, "", "Diterima oleh pengurus. Terima kasih."].join("\n");
}

export function unpaidText(neighborhood: string, period: string, units: { unit: string; payer: string | null; remaining: string }[]) {
  return [`Iuran ${monthLabel(period)} ${neighborhood} yang belum lunas:`.replace(/ +/g, " "),
    ...units.map(row => `• ${row.unit}${row.payer ? ` · ${row.payer}` : ""}: ${rupiah.format(BigInt(row.remaining))}`),
    units.length ? `${units.length} unit. Mohon segera dilunasi, terima kasih.` : "Semua unit sudah lunas. Terima kasih."].join("\n");
}

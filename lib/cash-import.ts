// Parses the workbook's "Buku Kas" tab (TSV export). No database access.
export type BookRow = {
  id: string; date: string | null; direction: "income" | "expense"; category: string; description: string; unitCode: string;
  amount: bigint; reviewed: boolean; from: string | null; through: string | null; perMonth: { kas: bigint; ipl: bigint; sampah: bigint };
};

const MONTHS = ["jan", "feb", "mar", "apr", "mei", "jun", "jul", "agu", "sep", "okt", "nov", "des"];
const HEADERS = { id: "ID transaksi", date: "Tanggal", kind: "Jenis", category: "Kategori", description: "Uraian", unit: "ID unit",
  income: "Kas masuk (Rp)", expense: "Kas keluar (Rp)", status: "Status", from: "Periode iuran mulai", through: "Periode iuran akhir",
  kas: "Kas / bulan", ipl: "IPL / bulan", sampah: "Sampah / bulan" } as const;

export const rupiah = (value = "") => BigInt(value.replace(/[^\d]/g, "") || "0");

export function bookMonth(value = "") {
  const match = value.trim().toLowerCase().match(/^([a-z]{3})\s+(20\d{2})$/);
  const index = match ? MONTHS.indexOf(match[1]) : -1;
  if (!value.trim()) return null;
  if (index < 0) throw new Error(`Bulan tidak dikenal: ${value}`);
  return `${match![2]}-${String(index + 1).padStart(2, "0")}`;
}

export function monthCount(from: string, through: string) {
  const [fy, fm] = from.split("-").map(Number), [ty, tm] = through.split("-").map(Number);
  return (ty - fy) * 12 + tm - fm + 1;
}

export function parseBukuKas(tsv: string) {
  const lines = tsv.replace(/\r/g, "").split("\n").map(line => line.split("\t"));
  const headerIndex = lines.findIndex(cells => cells[0]?.trim() === HEADERS.id);
  if (headerIndex < 0) throw new Error("Baris judul \"ID transaksi\" tidak ditemukan");
  const header = lines[headerIndex].map(cell => cell.trim());
  const column = Object.fromEntries(Object.entries(HEADERS).map(([key, name]) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`Kolom "${name}" tidak ditemukan`);
    return [key, index];
  })) as Record<keyof typeof HEADERS, number>;
  const rows: BookRow[] = [];
  const seen = new Set<string>();
  for (const cells of lines.slice(headerIndex + 1)) {
    const cell = (key: keyof typeof HEADERS) => (cells[column[key]] ?? "").trim();
    const id = cell("id");
    if (!id) continue;
    if (seen.has(id)) throw new Error(`${id} muncul dua kali`);
    seen.add(id);
    const kind = cell("kind").toLowerCase();
    if (kind !== "pemasukan" && kind !== "pengeluaran") throw new Error(`${id}: jenis "${cell("kind")}" tidak dikenal`);
    const date = cell("date").match(/^(\d{2})\/(\d{2})\/(20\d{2})$/);
    if (cell("date") && !date) throw new Error(`${id}: tanggal "${cell("date")}" tidak dikenal`);
    const row: BookRow = {
      id, date: date ? `${date[3]}-${date[2]}-${date[1]}` : null, direction: kind === "pemasukan" ? "income" : "expense",
      category: cell("category"), description: cell("description"), unitCode: cell("unit"),
      amount: rupiah(kind === "pemasukan" ? cell("income") : cell("expense")), reviewed: cell("status").toLowerCase() === "tercatat",
      from: bookMonth(cell("from")), through: bookMonth(cell("through")) ?? bookMonth(cell("from")),
      perMonth: { kas: rupiah(cell("kas")), ipl: rupiah(cell("ipl")), sampah: rupiah(cell("sampah")) },
    };
    if (row.amount <= 0n) throw new Error(`${id}: nominal kosong`);
    if (row.direction === "income") {
      if (!row.unitCode || !row.from || !row.date) throw new Error(`${id}: pemasukan iuran perlu ID unit, tanggal, dan periode`);
      const perMonth = row.perMonth.kas + row.perMonth.ipl + row.perMonth.sampah;
      if (perMonth * BigInt(monthCount(row.from, row.through!)) !== row.amount) throw new Error(`${id}: nominal tidak sama dengan jumlah bulan × iuran per bulan`);
    }
    rows.push(row);
  }
  return rows;
}

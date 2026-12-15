// Reads the workbook's "Tagihan & Iuran" ticks and compares them with the app. No database access.
import { bookMonth } from "./cash-import.ts";

export type Fund = "kas" | "ipl" | "sampah";
export type Tick = "paid" | "open" | "exempt";
export type TickRow = { label: string; cluster: string; number: string; ticks: Map<string, Tick> }; // key `${YYYY-MM}:${fund}`
export type AppState = "paid" | "open" | "unbilled";

export function parseTicks(tsv: string): TickRow[] {
  const lines = tsv.replace(/\r/g, "").split("\n").map(line => line.split("\t").map(cell => cell.trim()));
  const header = lines.findIndex(cells => cells[0]?.toUpperCase() === "NAMA");
  if (header < 0) throw new Error("Baris judul \"NAMA\" tidak ditemukan");
  const [years, months, fees] = [lines[header], lines[header + 1], lines[header + 2]];
  // Month columns start after the three previous-arrears columns and run until the first gap in the fee row.
  const columns: { index: number; key: string }[] = [];
  let year = "", month = "";
  for (let index = 5; index < fees.length && fees[index]; index++) {
    if (/^20\d{2}$/.test(years[index] ?? "")) year = years[index];
    if (months[index]) month = months[index];
    const fund = fees[index].toLowerCase();
    if (fund !== "kas" && fund !== "ipl" && fund !== "sampah") throw new Error(`Kolom iuran "${fees[index]}" tidak dikenal`);
    columns.push({ index, key: `${bookMonth(`${month} ${year}`)}:${fund}` });
  }
  if (!columns.length) throw new Error("Kolom bulan tidak ditemukan");
  const rows: TickRow[] = [];
  for (const cells of lines.slice(header + 3)) {
    const label = cells[1] ?? "";
    const split = label.lastIndexOf(" ");
    if (!label || split < 0 || !columns.some(column => cells[column.index])) continue;
    const ticks = new Map<string, Tick>();
    for (const { index, key } of columns) {
      const value = (cells[index] ?? "").toUpperCase();
      ticks.set(key, value === "TRUE" ? "paid" : value === "×" || value === "X" ? "exempt" : "open");
    }
    rows.push({ label, cluster: label.slice(0, split), number: label.slice(split + 1), ticks });
  }
  return rows;
}

export type Difference = { key: string; sheet: Tick; app: AppState };

// A tick the app agrees with is fine; so is an unticked month the app has not billed or still shows open.
export function compareTicks(row: TickRow, app: Map<string, AppState>): Difference[] {
  const differences: Difference[] = [];
  for (const [key, sheet] of row.ticks) {
    const state = app.get(key) ?? "unbilled";
    if ((sheet === "paid") !== (state === "paid")) differences.push({ key, sheet, app: state });
  }
  return differences;
}

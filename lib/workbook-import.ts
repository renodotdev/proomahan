// Parses the workbook's "Master Unit" tab (downloaded as TSV) into an import plan. No database access.

export type WorkbookUnit = {
  line: number;
  code: string;
  cluster: string;
  number: string;
  owner: string | null;
  // Names to look for among existing residents, in order; the first unique match is reused.
  names: string[];
  occupancy: "owner_occupied" | "rented" | null;
  exempt: boolean;
  source: string;
};
export type SkippedRow = { line: number; label: string; reason: string };

export const WORKBOOK_FEES = [
  { fund: "kas", name: "Kas", aliases: [], amount: "15000", skipWhenVacant: false },
  { fund: "ipl", name: "IPL", aliases: ["Iuran Pengelolaan Lingkungan"], amount: "50000", skipWhenVacant: false },
  { fund: "sampah", name: "Sampah", aliases: [], amount: "20000", skipWhenVacant: true },
] as const;
export const WORKBOOK_START = "2026-11-01";

const columns = {
  code: "ID Unit", cluster: "Klaster", number: "Nomor Unit", kind: "Jenis Unit", archiveName: "Nama arsip 2025",
  archiveStatus: "Hunian arsip 2025", source: "Sumber", owner: "Pemilik Tercatat", status: "Status Hunian",
} as const;
const clean = (value = "") => value.trim().replace(/\s+/g, " ");
const titleCase = (value: string) => value.toLocaleLowerCase("id-ID").replace(/(^|[\s.(/-])(\p{L})/gu, (_, gap, letter) => gap + letter.toLocaleUpperCase("id-ID"));

// "ANGGA BUDI / UMI SUFIYAH" and "TOMMY (DESI SEVILLA B7)" name more than one person: not usable as a name.
const archiveNameFor = (value: string) => value && !/[/(]/.test(value) ? titleCase(value) : null;

export function parseMasterUnit(tsv: string) {
  const lines = tsv.split(/\r?\n/);
  const headerIndex = lines.findIndex(line => line.split("\t")[0]?.trim() === columns.code);
  if (headerIndex < 0) throw new Error(`Header "${columns.code}" not found. Download the Master Unit tab as TSV.`);
  const header = lines[headerIndex].split("\t").map(cell => clean(cell));
  const at = Object.fromEntries(Object.entries(columns).map(([key, name]) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`Column "${name}" not found in Master Unit.`);
    return [key, index];
  })) as Record<keyof typeof columns, number>;

  const units: WorkbookUnit[] = [];
  const skipped: SkippedRow[] = [];
  const codes = new Set<string>();
  lines.slice(headerIndex + 1).forEach((raw, offset) => {
    const line = headerIndex + offset + 2;
    const cells = raw.split("\t");
    const get = (key: keyof typeof columns) => clean(cells[at[key]]);
    if (!cells.some(cell => cell.trim())) return;
    const label = `${get("cluster")} ${get("number")}`.trim();
    const code = get("code");
    if (!code) return void skipped.push({ line, label, reason: "No unit ID in the workbook (needs review there first)" });
    if (!/^[A-Z]{3}-[A-Za-z0-9]{2,6}$/.test(code)) throw new Error(`Line ${line}: invalid unit ID "${code}".`);
    if (codes.has(code)) throw new Error(`Line ${line}: duplicate unit ID ${code}.`);
    if (!get("cluster") || !get("number")) throw new Error(`Line ${line}: ${code} needs a cluster and unit number.`);
    codes.add(code);

    const exempt = get("kind").toLowerCase() === "fasilitas umum";
    const status = get("status").toLowerCase();
    const archivedOccupied = get("archiveStatus").toLowerCase() === "dihuni tetap";
    const occupancy = exempt || status === "belum dihuni" ? null
      : status === "disewa" ? "rented"
      : status === "dihuni tetap" || (status === "belum tercatat" && archivedOccupied) ? "owner_occupied" : null;
    const archiveName = archiveNameFor(get("archiveName"));
    const owner = exempt ? null : get("owner") || archiveName;
    units.push({
      line, code, cluster: get("cluster"), number: get("number"), exempt, occupancy, owner,
      names: exempt ? [] : [...new Set([archiveName, get("owner")].filter((name): name is string => !!name))],
      source: get("source").slice(0, 200) || "Master Unit",
    });
  });
  if (!units.length) throw new Error("No units with an ID were found.");
  return { units, skipped };
}

// Matches "K9", "K-9" and "k 9" as the same unit number.
export const unitNumberKey = (number: string) => number.toUpperCase().replace(/[^A-Z0-9]/g, "");
// Matches "Sevilla" with an earlier "SEVILA" import.
export const clusterKey = (name: string) => name.toLowerCase().replace(/[^a-z]/g, "").replace(/(.)\1+/g, "$1");

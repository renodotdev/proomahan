import test from "node:test";
import assert from "node:assert/strict";
import { clusterKey, parseMasterUnit, unitNumberKey } from "../lib/workbook-import.ts";

const header = ["ID Unit", "Klaster", "Nomor Unit", "Jenis Unit", "Nama arsip 2025", "Hunian arsip 2025", "Hunian dokumen lama",
  "ID Unit lama", "Status Verifikasi", "Sumber", "Catatan", "Jejak audit", "Pemilik Tercatat", "Status Hunian"].join("\t");
const row = (code: string, cluster: string, number: string, kind: string, archive: string, archiveStatus: string, owner: string, status: string) =>
  [code, cluster, number, kind, archive, archiveStatus, "", "", "", `KAS.pdf • ${number}`, "", "", owner, status].join("\t");
const sheet = (...rows: string[]) => ["MASTER UNIT • D'PARK CITY", "", "", "", header, ...rows].join("\n");

test("maps occupancy status, public facilities and owner fallback", () => {
  const { units, skipped } = parseMasterUnit(sheet(
    row("AND-A20", "Andalusia", "A-20", "Belum diketahui", "SITI AMINAH", "Dihuni Tetap", "Siti Aminah", "Dihuni tetap"),
    row("AND-K09", "Andalusia", "K-9", "Belum diketahui", "HASAN", "Dihuni Tetap", "", "Belum tercatat"),
    row("SEV-A06", "Sevilla", "A-6", "Belum diketahui", "NIKITA SUSANTI", "Dihuni Tetap", "Nikita Susanti", "Disewa"),
    row("GRA-A08", "Granada", "A-8", "Belum diketahui", "DANI", "Dihuni Tetap", "Dani Afif", "Belum dihuni"),
    row("ALX-B03", "Alexandria", "B-3", "Fasilitas umum", "KANTOR", "Fasilitas Umum / Kantor", "Septian", "Belum tercatat"),
    row("", "Alexandria", "C-14", "Belum diketahui", "", "", "Novi", "Dihuni tetap"),
  ));
  const by = Object.fromEntries(units.map(unit => [unit.code, unit]));
  assert.equal(by["AND-A20"].occupancy, "owner_occupied");
  assert.equal(by["AND-K09"].occupancy, "owner_occupied");
  assert.equal(by["AND-K09"].owner, "Hasan");
  assert.equal(by["SEV-A06"].occupancy, "rented");
  assert.equal(by["GRA-A08"].occupancy, null);
  assert.deepEqual([by["ALX-B03"].exempt, by["ALX-B03"].owner, by["ALX-B03"].occupancy], [true, null, null]);
  assert.deepEqual(skipped.map(s => s.label), ["Alexandria C-14"]);
  assert.deepEqual(by["AND-A20"].names, ["Siti Aminah"]);
  assert.deepEqual(by["ALX-B03"].names, []);
});

test("archive names are tried before the recorded owner, unless they name several people", () => {
  const { units: [single, combined] } = parseMasterUnit(sheet(
    row("AND-B01", "Andalusia", "B-1", "", "ARIFAH JAKUB BAUZIR", "Dihuni Tetap", "Arifah Jakup", "Belum tercatat"),
    row("ALX-B01", "Alexandria", "B-1", "", "ANGGA BUDI / UMI SUFIYAH", "Dihuni Tetap", "Umi Sufiyah", "Dihuni tetap"),
  ));
  assert.deepEqual(single.names, ["Arifah Jakub Bauzir", "Arifah Jakup"]);
  assert.equal(single.owner, "Arifah Jakup");
  assert.deepEqual(combined.names, ["Umi Sufiyah"]);
});

test("rejects duplicate or malformed unit IDs and a missing header", () => {
  const ok = row("AND-A20", "Andalusia", "A-20", "", "", "", "Siti", "Dihuni tetap");
  assert.throws(() => parseMasterUnit(sheet(ok, ok)), /duplicate/);
  assert.throws(() => parseMasterUnit(sheet(row("and a20", "Andalusia", "A-20", "", "", "", "Siti", ""))), /invalid unit ID/);
  assert.throws(() => parseMasterUnit("no header here"), /not found/);
});

test("unit numbers and cluster names match earlier imports", () => {
  assert.equal(unitNumberKey("K-9"), unitNumberKey("K9"));
  assert.equal(unitNumberKey("D-1-2"), unitNumberKey("D12"));
  assert.equal(clusterKey("Sevilla"), clusterKey("SEVILA"));
  assert.notEqual(clusterKey("Granada"), clusterKey("Andalusia"));
});

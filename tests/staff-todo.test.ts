import test from "node:test";
import assert from "node:assert/strict";
import { todoItems, type StaffTodo } from "../lib/staff-todo.ts";

const base: StaffTodo = { month: "2027-01", issued: true, publishMonth: null, publishReview: 0, review: 0, pending: 0 };
const texts = (todo: Partial<StaffTodo>) => todoItems({ ...base, ...todo }).map(item => item.text);

test("nothing to do gives an empty list", () => assert.deepEqual(texts({}), []));

test("lists unissued bills, waiting proofs and a month ready to publish", () => {
  assert.deepEqual(texts({ issued: false, pending: 2, publishMonth: "2026-12" }), [
    "Tagihan Januari 2027 belum diterbitkan.",
    "2 bukti bayar menunggu verifikasi.",
    "Laporan kas Desember 2026 siap dipublikasikan.",
  ]);
});

test("entries to check block publishing and are not counted twice", () => {
  assert.deepEqual(texts({ publishMonth: "2026-12", publishReview: 4, review: 4 }), [
    "Laporan kas Desember 2026 belum bisa dipublikasikan: 4 transaksi perlu dicek.",
  ]);
  assert.deepEqual(texts({ publishMonth: "2026-12", publishReview: 4, review: 6 }).at(-1), "2 transaksi lain di Buku kas perlu dicek.");
});

test("entries in the running month show on their own", () => {
  assert.deepEqual(texts({ review: 4, publishReview: 4 }), ["4 transaksi di Buku kas perlu dicek."]);
});

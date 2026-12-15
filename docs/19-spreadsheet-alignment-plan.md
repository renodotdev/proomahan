# Spreadsheet alignment plan

Aligns the app with the pengurus workbook **Master Data Warga & Keuangan Perumahan** (Google Sheets). The app's data model is the source of truth; the workbook is import data and the reference for billing and cash rules.

## Decisions

| # | Decision |
|---|---|
| 1 | The app is the source of truth. The workbook becomes import data. |
| 2 | One bill per unit per month with three lines: Kas Rp 15.000, IPL Rp 50.000, Sampah Rp 20.000. |
| 3 | Bill the current occupant; if the unit is empty, bill the owner. |
| 4 | An empty unit gets no Sampah line; Kas and IPL still go to the owner. "Paid to Pak Saiful" is a recorded per-unit exception. |
| 5 | Three funds: Kas, IPL, Sampah. Each fee line pays into its own fund. Expenses name a fund; Kas is the default. A fund is what money is for; a cash account is where it is held, so one payment into one account can feed several funds. |
| 6 | Debts before Nov 2026 become one starting-arrears bill per unit and fee. |
| 7 | Import every resident link. Unconfirmed links get start date 2026-11-01 and an "unverified" flag. |
| 8 | A public, no-login monthly cash report lists each expense by an administrator-written public description. |

## Workbook to app mapping

| Workbook | App |
|---|---|
| `Master Unit` (ID Unit `AND-K09`, Klaster, Nomor) | `clusters`, `units` + new unit code |
| `Master Warga` (`WRG-0001`) | `people` |
| `Relasi_Unit` (one role per period) | `unit_ownerships` / `unit_occupancies` + `occupancy_members` |
| `Tagihan & Iuran` tick grid | `invoices` + `invoice_items`, status from `invoice_balances` |
| `Tagihan & Iuran` previous arrears | starting-arrears invoices |
| `Buku Kas` receipts (period start/end, Kas/IPL/Sampah split in U–W) | `payments` + `payment_allocations` across invoices |
| `Buku Kas` expenses | `cash_entries` with a fund |
| Source and verification columns | new source and verified fields |

Irregular unit numbers (`Granada A9b`, `Sevilla D-1-2`, `Granada B-8-9`) need an explicit mapping. The importer lists unmatched rows; it never guesses.

## Phases

### A. Data foundations (first)
1. Migration: unit code unique per tenant; source and verified flag on units, ownerships and occupancies; fund on fee items; per-unit fee exceptions.
2. Idempotent import script from exported workbook files: clusters, units, people, ownership/occupancy links (decision 7).
3. Kas, IPL and Sampah funds, fee items and monthly schedules from Nov 2026; payer and vacancy rules (decisions 3–4); public facilities get a not-applicable exception for every fee.

Phase A is implemented by `db/migrations/0013_workbook_alignment.sql` and `npm run import:workbook -- <master-unit.tsv> [--apply]`. Without `--apply` the import runs in a rolled-back transaction and only reports what it would do.

### B. Billing (after A; parallel with C)
4. "Issue month": one three-line bill per eligible unit through `billing_runs`; repeat runs create nothing new.
5. Unit × month grid in the live app, filtered by cluster, status and search.
6. Starting-arrears bills from the workbook's previous-arrears columns. **On hold:** every arrears cell in the workbook is blank ("belum diketahui"). Until it has numbers, record a known arrear with **Catat tagihan → Iuran manual** for a month before Nov 2026, so it does not block that month's bulk bill.

Steps 4–5 are implemented: **Terbitkan bulan** (`issue-month` on the invoices API, planned by `lib/billing-run.ts`) and the **Matriks** view (`lib/neon/billing-grid.ts`, `components/billing-grid.tsx`).

### C. Payments and cash (after A)
7. One payment allocated across lines on several bills; each line's money goes to its fund.
8. Cash book: expenses against a fund, balance per fund, monthly summary; import `Buku Kas` with the Kas/IPL/Sampah split; entries under review stay out of the balance.
9. Public cash report at `/laporan-kas` (see below).

Phase C is implemented by `db/migrations/0014_fund_cash_book.sql`:
- **Catat pembayaran iuran** (Buku Kas screen) takes a unit, fees and a month range, issues that unit's missing bills (also future months, for advance payments) and pays every open line in full, one payment per payer. Money reaches each fund through the paid line's fee.
- **Buku Kas** shows balances per fund for a month, manual income and expenses with an internal and an optional public description, and entries under review, which stay out of balances and block publication.
- **Publikasikan** freezes a finished month, in order. A database trigger rejects later changes dated in a published month.
- `/laporan-kas` reads only `app.public_cash_report(slug)`.
- `npm run import:cash-book -- <buku-kas.tsv> "<cash account>" [--apply]` imports Buku Kas. Receipts for months before Nov 2026, and for months a unit is not billed, become income by fund. Expenses go to Kas, and their workbook description becomes the public description. Rows not marked "Tercatat", and undated rows, stay under review. Re-running changes nothing.

### D. Verification
10. Comparison script against the workbook for Nov–Dec 2026: total Rp 1.341.385; Sampah Rp 1.000.000; Kas + IPL = Rp 341.385; per-unit ticks match the grid; public totals match.

Phase D is implemented by `npm run compare:workbook -- <tagihan-iuran.tsv> [<buku-kas.tsv>]`. It is read-only and prints unit codes, months and amounts only. On 15 Dec 2026 production matched the workbook: income Rp 2.710.000, Sampah Rp 1.000.000, Kas + IPL Rp 1.710.000, dated expenses Rp 1.368.615, net Rp 1.341.385. 89 of 91 units agreed on every tick. GRA-A08 and GRA-B04 have Sampah ticked for Nov–Dec, but the app treats them as empty: their payments are Sampah income, not bill payments.

## Public cash report

No login. Neighborhood chosen by `PROOMAHAN_PUBLIC_TENANT_SLUG`, like the landing page.

Shown per published month and per fund: opening balance, income, expenses, closing balance, category totals, a 12-month trend, and **each expense** with date, fund, category, amount and its public description. An expense with no public description shows its category only.

Never shown: names, unit numbers or codes, phone numbers, payment status or arrears per unit, proof files, bank references, payees, internal descriptions or notes, unpublished months, entries under review.

Enforcement:
- The page reads only through one database function that returns aggregates and public expense fields for published months; public code never queries raw tables.
- Administrators publish a month after review. Later corrections appear in a later month; published figures do not change silently.
- Tests assert the rendered output contains no resident names, unit codes or phone numbers from fixtures, and excludes unpublished months and entries under review.

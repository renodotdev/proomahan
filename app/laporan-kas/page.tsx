import type { Metadata } from "next";
import Link from "next/link";
import { publicCashReport, type PublicCashMonth } from "@/lib/neon/portal";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Laporan Kas · D’Park City", description: "Laporan kas bulanan lingkungan D’Park City." };

const rupiah = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const money = (value: string) => rupiah.format(BigInt(value));
const monthLabel = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" });
const dayLabel = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", timeZone: "UTC" });
const label = (period: string) => monthLabel.format(new Date(`${period}-01`));
const total = (month: PublicCashMonth, field: "opening" | "income" | "expense" | "closing") => month.funds.reduce((sum, row) => sum + BigInt(row[field]), 0n);

export default async function CashReportPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const [report, { bulan }] = await Promise.all([publicCashReport(), searchParams]);
  const month = report?.find(item => item.period === bulan) ?? report?.[0];
  return <div className="public-page">
    <header className="public-header">
      <Link href="/">D’Park City</Link>
      <Link href="/sign-in" className="button secondary">Masuk</Link>
    </header>
    <main id="main-content" className="public-cash-report">
      <h1>Laporan Kas</h1>
      <p>Ringkasan kas lingkungan per bulan yang sudah diperiksa dan dipublikasikan pengurus. Laporan ini tidak memuat data pribadi warga.</p>
      {report === null ? <p role="alert">Laporan belum dapat dimuat. Silakan coba lagi nanti.</p>
        : !month ? <p>Belum ada laporan bulan yang dipublikasikan.</p> : <>
          <nav aria-label="Pilih bulan" className="portal-actions">
            {report.map(item => <Link key={item.period} href={`/laporan-kas?bulan=${item.period}`} className={`button ${item.period === month.period ? "primary" : "secondary"} compact`}
              aria-current={item.period === month.period ? "page" : undefined}>{label(item.period)}</Link>)}
          </nav>
          <section className="panel live-panel">
            <h2>{label(month.period)}</h2>
            <div className="table-scroll"><table>
              <caption>Saldo per dana</caption>
              <thead><tr><th scope="col">Dana</th><th scope="col">Saldo awal</th><th scope="col">Masuk</th><th scope="col">Keluar</th><th scope="col">Saldo akhir</th></tr></thead>
              <tbody>
                {month.funds.map(row => <tr key={row.fund}><th scope="row">{row.fund}</th><td>{money(row.opening)}</td><td>{money(row.income)}</td><td>{money(row.expense)}</td><td><strong>{money(row.closing)}</strong></td></tr>)}
                <tr><th scope="row">Total</th>{(["opening", "income", "expense", "closing"] as const).map(field => <td key={field}><strong>{rupiah.format(total(month, field))}</strong></td>)}</tr>
              </tbody>
            </table></div>
          </section>
          <section className="panel live-panel">
            <h2>Rincian per kategori</h2>
            <ul>{month.categories.map(row => <li key={`${row.direction}:${row.category}`}>{row.direction === "income" ? "Masuk" : "Keluar"} · {row.category}: {money(row.total)}</li>)}</ul>
          </section>
          <section className="panel live-panel">
            <h2>Daftar pengeluaran</h2>
            {!month.expenses.length ? <p>Tidak ada pengeluaran di bulan ini.</p> : <div className="table-scroll"><table>
              <thead><tr><th scope="col">Tanggal</th><th scope="col">Dana</th><th scope="col">Kategori</th><th scope="col">Keterangan</th><th scope="col">Nominal</th></tr></thead>
              <tbody>{month.expenses.map((row, index) => <tr key={index}><td>{dayLabel.format(new Date(row.date))}</td><td>{row.fund}</td><td>{row.category}</td><td>{row.description ?? "—"}</td><td>{money(row.amount)}</td></tr>)}</tbody>
            </table></div>}
          </section>
          <section className="panel live-panel">
            <h2>Tren bulanan</h2>
            <div className="table-scroll"><table>
              <thead><tr><th scope="col">Bulan</th><th scope="col">Masuk</th><th scope="col">Keluar</th><th scope="col">Saldo akhir</th></tr></thead>
              <tbody>{report.slice(0, 12).map(item => <tr key={item.period}><th scope="row">{label(item.period)}</th><td>{rupiah.format(total(item, "income"))}</td>
                <td>{rupiah.format(total(item, "expense"))}</td><td>{rupiah.format(total(item, "closing"))}</td></tr>)}</tbody>
            </table></div>
          </section>
        </>}
    </main>
  </div>;
}

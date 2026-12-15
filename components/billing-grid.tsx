"use client";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, RefreshCw, Search } from "lucide-react";
import { useDashboard } from "@/components/dashboard-shell";
import { cacheKeys } from "@/lib/client-cache";
import type { GridCell, GridRow } from "@/lib/neon/billing-grid";

const rupiah = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const monthLabel = new Intl.DateTimeFormat("id-ID", { month: "short", year: "2-digit", timeZone: "UTC" });
const thisMonth = new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", timeZone: "Asia/Jakarta" }).format(new Date());
const collator = new Intl.Collator("id-ID", { numeric: true, sensitivity: "base" });
const PAGE = 25;

function shiftMonth(month: string, by: number) {
  const [year, index] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, index - 1 + by, 1));
  return date.toISOString().slice(0, 7);
}

const states = {
  paid: { badge: "green", text: "✓", label: "Lunas" },
  partial: { badge: "amber", text: "½", label: "Sebagian" },
  pending: { badge: "teal", text: "…", label: "Menunggu verifikasi" },
  unpaid: { badge: "red", text: "•", label: "Belum dibayar" },
  none: { badge: "gray", text: "–", label: "Tidak ditagih" },
} as const;
function cellState(cell?: GridCell): keyof typeof states {
  if (!cell) return "none";
  const billed = BigInt(cell.billed), paid = BigInt(cell.paid);
  return paid >= billed ? "paid" : cell.pending ? "pending" : paid > 0n ? "partial" : "unpaid";
}
const owed = (row: GridRow) => row.cells.reduce((sum, cell) => sum + BigInt(cell.billed) - BigInt(cell.paid), 0n);

export default function BillingGrid({ url }: { url: string }) {
  const { tenant, userId, api } = useDashboard();
  const [months, setMonths] = useState(6);
  const [start, setStart] = useState(shiftMonth(thisMonth, -5));
  const [search, setSearch] = useState("");
  const [cluster, setCluster] = useState("");
  const [onlyOwing, setOnlyOwing] = useState(false);
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: [...cacheKeys.tenant(userId, tenant), "invoices", "grid", start, months],
    queryFn: ({ signal }) => api<{ fees: string[]; rows: GridRow[] }>(`${url}?gridStart=${start}&months=${months}`, { signal }),
  });
  const periods = Array.from({ length: months }, (_, index) => shiftMonth(start, index));
  const rows = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("id-ID");
    return (query.data?.rows ?? []).filter(row => (!cluster || row.cluster === cluster) && (!onlyOwing || owed(row) > 0n) &&
      `${row.code ?? ""} ${row.cluster} ${row.number} ${row.payer ?? ""}`.toLocaleLowerCase("id-ID").includes(term))
      .sort((a, b) => collator.compare(a.cluster, b.cluster) || collator.compare(a.number, b.number));
  }, [query.data, search, cluster, onlyOwing]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const current = Math.min(page, pages);
  const totals = rows.reduce((sum, row) => row.cells.reduce((acc, cell) => ({ billed: acc.billed + BigInt(cell.billed), paid: acc.paid + BigInt(cell.paid) }), sum), { billed: 0n, paid: 0n });
  const fees = query.data?.fees ?? [];
  const clusters = [...new Set((query.data?.rows ?? []).map(row => row.cluster))].sort(collator.compare);
  const reset = () => setPage(1);

  return <div className="workspace-billing-grid">
    <div className="table-toolbar">
      <label className="input-search"><Search size={15} aria-hidden="true" /><input value={search} onChange={event => { setSearch(event.target.value); reset(); }} placeholder="Cari unit atau nama" aria-label="Cari unit atau nama" maxLength={100} /></label>
      <div className="toolbar-filters">
        <select value={cluster} onChange={event => { setCluster(event.target.value); reset(); }} aria-label="Klaster">
          <option value="">Semua klaster</option>{clusters.map(name => <option key={name}>{name}</option>)}
        </select>
        <select value={months} onChange={event => { setMonths(Number(event.target.value)); reset(); }} aria-label="Jumlah bulan">
          {[3, 6, 12].map(count => <option key={count} value={count}>{count} bulan</option>)}
        </select>
        <button className="button secondary compact" aria-label="Bulan sebelumnya" onClick={() => setStart(shiftMonth(start, -1))}><ChevronLeft size={16} aria-hidden="true" /></button>
        <button className="button secondary compact" aria-label="Bulan berikutnya" onClick={() => setStart(shiftMonth(start, 1))}><ChevronRight size={16} aria-hidden="true" /></button>
        <button className="button secondary compact" aria-pressed={onlyOwing} onClick={() => { setOnlyOwing(!onlyOwing); reset(); }}>Masih ada sisa</button>
      </div>
    </div>
    <p className="workspace-help">{rows.length} unit · Ditagih {rupiah.format(totals.billed)} · Terbayar {rupiah.format(totals.paid)} · Sisa {rupiah.format(totals.billed - totals.paid)}
      {" · "}{Object.values(states).map(state => <span key={state.label} className={`badge ${state.badge}`}>{state.text} {state.label}</span>)}</p>
    {query.isPending && <p role="status">Memuat matriks…</p>}
    {query.error && <p className="live-alert" role="alert">{query.error.message} <button className="text-button" onClick={() => query.refetch()}><RefreshCw size={15} aria-hidden="true" />Coba lagi</button></p>}
    {query.isSuccess && <div className="table-scroll">
      <table>
        <thead>
          <tr><th rowSpan={2} scope="col">Unit</th>{periods.map(period => <th key={period} colSpan={Math.max(1, fees.length)} scope="colgroup">{monthLabel.format(new Date(`${period}-01`))}</th>)}<th rowSpan={2} scope="col">Sisa</th></tr>
          <tr>{periods.flatMap(period => (fees.length ? fees : ["–"]).map(fee => <th key={`${period}:${fee}`} scope="col">{fee}</th>))}</tr>
        </thead>
        <tbody>
          {rows.slice((current - 1) * PAGE, current * PAGE).map(row => <tr key={row.unitId}>
            <th scope="row"><strong>{row.cluster} {row.number}</strong><br /><small>{row.payer ?? "Belum ada penanggung"}</small></th>
            {periods.flatMap(period => (fees.length ? fees : ["–"]).map(fee => {
              const cell = row.cells.find(item => item.period === period && item.fee === fee);
              const state = states[cellState(cell)];
              return <td key={`${period}:${fee}`}><span className={`badge ${state.badge}`} title={cell ? `${state.label}: ${rupiah.format(BigInt(cell.paid))} dari ${rupiah.format(BigInt(cell.billed))}` : state.label}
                aria-label={`${row.cluster} ${row.number}, ${fee} ${monthLabel.format(new Date(`${period}-01`))}: ${state.label}`}>{state.text}</span></td>;
            }))}
            <td><strong>{rupiah.format(owed(row))}</strong></td>
          </tr>)}
        </tbody>
      </table>
    </div>}
    {query.isSuccess && pages > 1 && <div className="live-pagination"><div>
      <button className="button secondary compact" disabled={current === 1} onClick={() => setPage(current - 1)}><ChevronLeft size={16} aria-hidden="true" />Sebelumnya</button>
      <span>Halaman {current} dari {pages}</span>
      <button className="button secondary compact" disabled={current === pages} onClick={() => setPage(current + 1)}>Berikutnya<ChevronRight size={16} aria-hidden="true" /></button>
    </div></div>}
  </div>;
}

"use client";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CalendarDays, Check, CircleAlert, ChevronLeft, ChevronRight, CircleHelp, Globe, HandCoins, MessageCircle, Plus, Search } from "lucide-react";
import { useConfirmation } from "@/components/action-confirmation";
import { useDashboard } from "@/components/dashboard-shell";
import WorkspaceModal from "@/components/workspace-modal";
import PrintButton from "@/components/print-button";
import { cacheKeys } from "@/lib/client-cache";
import type { SettlementResult } from "@/lib/neon/unit-payments";

type Option = { id: string; name: string; kind?: string };
type Entry = { id: string; date: string; fund: string; direction: "income" | "expense"; category: string; amount: string; description: string;
  public_description: string | null; under_review: boolean; voided: boolean; account: string };
type Options = { fundOptions: Option[]; accounts: Option[] };
type Book = Options & { balances: { fund: string; opening: string; income: string; expense: string }[]; entries: Entry[]; published: string[] };

const rupiah = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const monthLabel = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" });
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta" }).format(new Date());
const shift = (month: string, by: number) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7); };
const label = (month: string) => monthLabel.format(new Date(`${month}-01`));
const longDate = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export default function WorkspaceCash() {
  const { tenant, userId, api } = useDashboard();
  const client = useQueryClient();
  const confirm = useConfirmation();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [modal, setModal] = useState<"entry" | "payment">();
  const [notice, setNotice] = useState("");
  const [redating, setRedating] = useState<Entry>();
  const url = `/api/neighborhoods/${tenant}/cash`;
  const key = [...cacheKeys.tenant(userId, tenant), "cash-book", month];
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => api<Book>(`${url}?month=${month}`, { signal }) });
  const change = useMutation({
    mutationFn: (body: object) => api(url, { method: "POST", body: JSON.stringify(body) }),
    onSuccess: () => client.invalidateQueries({ queryKey: cacheKeys.tenant(userId, tenant) }),
  });
  const data = query.data;
  const balances = data?.balances ?? [];
  const isPublished = data?.published.includes(month);
  const lastPublished = data?.published.at(-1);
  const canPublish = !isPublished && month < today.slice(0, 7) && (!lastPublished || shift(lastPublished, 1) === month);
  const sum = (field: "opening" | "income" | "expense") => balances.reduce((total, row) => total + BigInt(row[field]), 0n);

  async function act(body: object, message: string) {
    setNotice("");
    await change.mutateAsync(body).then(() => setNotice(message), () => undefined);
  }
  async function publish() {
    if (!await confirm({ title: `Publikasikan ${label(month)}?`, description: "Laporan bulan ini akan tampil di halaman publik tanpa login. Setelah dipublikasikan, transaksi di bulan ini tidak dapat diubah; koreksi dicatat di bulan berjalan.", confirmLabel: "Publikasikan" })) return;
    await act({ action: "publish", month }, `${label(month)} dipublikasikan.`);
  }
  async function voidEntry(entry: Entry) {
    const reason = window.prompt("Alasan pembatalan transaksi:");
    if (reason?.trim()) await act({ action: "void", entry: entry.id, reason }, "Transaksi dibatalkan.");
  }

  return <section className="panel live-panel portal-stack">
    <div className="live-section-heading">
      <h2 className="workspace-icon-label"><BookOpen size={20} aria-hidden="true" />Buku Kas</h2>
      <div className="portal-actions">
        <button className="button secondary" onClick={() => setModal("payment")}><HandCoins size={17} aria-hidden="true" />Catat pembayaran iuran</button>
        <button className="button primary" onClick={() => setModal("entry")}><Plus size={17} aria-hidden="true" />Catat transaksi</button>
      </div>
    </div>
    <div className="portal-actions" role="group" aria-label="Bulan">
      <button className="button secondary compact" aria-label="Bulan sebelumnya" onClick={() => setMonth(shift(month, -1))}><ChevronLeft size={16} aria-hidden="true" /></button>
      <strong>{label(month)}</strong>
      <button className="button secondary compact" aria-label="Bulan berikutnya" onClick={() => setMonth(shift(month, 1))}><ChevronRight size={16} aria-hidden="true" /></button>
      {isPublished ? <span className="badge green">Dipublikasikan</span> : <span className="badge gray">Belum dipublikasikan</span>}
      {canPublish && <button className="button secondary compact" onClick={publish} disabled={change.isPending}><Globe size={16} aria-hidden="true" />Publikasikan</button>}
      <Link className="text-button" href="/laporan-kas" target="_blank">Lihat laporan publik</Link>
    </div>
    {notice && <p className="info-note" role="status">{notice}</p>}
    {(query.error || change.error) && <p className="live-alert" role="alert">{(query.error || change.error)?.message}</p>}
    {query.isPending && <p role="status">Memuat buku kas…</p>}
    {data && <>
      <div className="table-scroll"><table>
        <caption>Saldo per dana, {label(month)}</caption>
        <thead><tr><th scope="col">Dana</th><th scope="col">Saldo awal</th><th scope="col">Masuk</th><th scope="col">Keluar</th><th scope="col">Saldo akhir</th></tr></thead>
        <tbody>
          {balances.map(row => <tr key={row.fund}><th scope="row">{row.fund}</th><td>{rupiah.format(BigInt(row.opening))}</td><td>{rupiah.format(BigInt(row.income))}</td>
            <td>{rupiah.format(BigInt(row.expense))}</td><td><strong>{rupiah.format(BigInt(row.opening) + BigInt(row.income) - BigInt(row.expense))}</strong></td></tr>)}
          <tr><th scope="row">Total</th><td>{rupiah.format(sum("opening"))}</td><td>{rupiah.format(sum("income"))}</td><td>{rupiah.format(sum("expense"))}</td>
            <td><strong>{rupiah.format(sum("opening") + sum("income") - sum("expense"))}</strong></td></tr>
        </tbody>
      </table></div>
      <p className="workspace-help"><CircleHelp size={18} aria-hidden="true" /><span>Pembayaran iuran masuk otomatis ke dana masing-masing baris tagihan. Transaksi yang perlu dicek tidak dihitung di saldo dan menahan publikasi bulan.</span></p>
      <h3>Transaksi manual</h3>
      {!data.entries.length ? <p>Belum ada transaksi manual di bulan ini.</p> : <div className="table-scroll"><table>
        <thead><tr><th scope="col">Tanggal</th><th scope="col">Dana</th><th scope="col">Kategori</th><th scope="col">Uraian</th><th scope="col">Uraian publik</th><th scope="col">Nominal</th><th scope="col">Status</th><th scope="col">Aksi</th></tr></thead>
        <tbody>{data.entries.map(entry => <tr key={entry.id}>
          <td>{entry.date}</td><td>{entry.fund}</td><td>{entry.category}</td><td>{entry.description}</td><td>{entry.public_description ?? "—"}</td>
          <td>{entry.direction === "expense" ? "−" : "+"}{rupiah.format(BigInt(entry.amount))}</td>
          <td>{entry.voided ? <span className="badge gray">Dibatalkan</span> : entry.under_review ? <span className="badge amber">Perlu dicek</span> : <span className="badge green">Tercatat</span>}</td>
          <td>{!entry.voided && !isPublished && <div className="portal-actions">
            {entry.under_review && <button className="table-action" onClick={() => act({ action: "review", entry: entry.id }, "Transaksi ditandai sudah dicek.")}><Check size={14} aria-hidden="true" />Sudah dicek</button>}
            <button className="table-action" onClick={() => setRedating(entry)}><CalendarDays size={14} aria-hidden="true" />Ubah tanggal</button>
            <button className="table-action" onClick={() => voidEntry(entry)}>Batalkan</button>
          </div>}</td>
        </tr>)}</tbody>
      </table></div>}
    </>}
    {redating && <RedateForm entry={redating} published={data?.published ?? []} close={() => setRedating(undefined)}
      save={async date => { await change.mutateAsync({ action: "redate", entry: redating.id, date }); setRedating(undefined);
        setNotice(date.slice(0, 7) === month ? "Tanggal transaksi diubah." : `Tanggal diubah. Transaksi pindah ke ${label(date.slice(0, 7))}.`); }} />}
    {modal === "entry" && data && <EntryForm url={url} options={data} close={() => setModal(undefined)} done={async () => { setModal(undefined); setNotice("Transaksi dicatat."); await client.invalidateQueries({ queryKey: cacheKeys.tenant(userId, tenant) }); }} />}
    {modal === "payment" && <PaymentForm url={url} close={() => setModal(undefined)} done={async total => { setModal(undefined); setNotice(`Pembayaran ${rupiah.format(BigInt(total))} dicatat.`); await client.invalidateQueries({ queryKey: cacheKeys.tenant(userId, tenant) }); }} />}
  </section>;
}

function EntryForm({ url, options, close, done }: { url: string; options: Options; close: () => void; done: () => Promise<void> }) {
  const { api } = useDashboard();
  const save = useMutation({ mutationFn: (body: object) => api(url, { method: "POST", body: JSON.stringify(body) }), onSuccess: done });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget));
    save.mutate({ ...form, action: "add", underReview: form.underReview === "on" });
  }
  return <WorkspaceModal title="Catat transaksi kas" icon={Plus} busy={save.isPending} close={close}>
    <form onSubmit={submit}>
      <div className="form-body live-form workspace-guided-form">
        {!options.accounts.length && <p className="live-alert">Tambahkan akun penerima dulu di menu Verifikasi Pembayaran.</p>}
        <div className="workspace-form-columns">
          <label className="field"><span>Jenis</span><select name="direction" defaultValue="expense"><option value="expense">Pengeluaran</option><option value="income">Pemasukan lain</option></select></label>
          <label className="field"><span>Tanggal</span><input name="date" type="date" required max={today} defaultValue={today} /></label>
        </div>
        <div className="workspace-form-columns">
          <label className="field"><span>Dana</span><select name="fund" required>{options.fundOptions.map(fund => <option key={fund.id} value={fund.id}>{fund.name}</option>)}</select></label>
          <label className="field"><span>Akun</span><select name="account" required>{options.accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        </div>
        <div className="workspace-form-columns">
          <label className="field"><span>Kategori</span><input name="category" required maxLength={80} placeholder="mis. Kebersihan" /></label>
          <label className="field"><span>Nominal (Rp)</span><input name="amount" required inputMode="numeric" pattern="[1-9][0-9]{0,11}" /></label>
        </div>
        <label className="field"><span>Uraian internal</span><textarea name="description" required maxLength={500} rows={2} /><small>Hanya terlihat oleh pengurus. Boleh berisi nama penerima atau nomor nota.</small></label>
        <label className="field"><span>Uraian publik (opsional)</span><input name="publicDescription" maxLength={200} /><small>Tampil di laporan kas publik. Jangan tulis nama warga, nomor unit, atau nomor telepon. Jika kosong, hanya kategori yang tampil.</small></label>
        <label className="live-check"><input type="checkbox" name="underReview" /> Perlu dicek (belum dihitung di saldo)</label>
        {save.error && <p className="live-alert" role="alert">{save.error.message}</p>}
      </div>
      <div className="form-footer">
        <button className="button secondary" type="button" onClick={close} disabled={save.isPending}>Batal</button>
        <button className="button primary" disabled={save.isPending || !options.accounts.length}><Check size={17} aria-hidden="true" />{save.isPending ? "Menyimpan…" : "Simpan"}</button>
      </div>
    </form>
  </WorkspaceModal>;
}

function PaymentForm({ url, close, done }: { url: string; close: () => void; done: (total: string) => Promise<void> }) {
  const { tenant, userId, api, identity } = useDashboard();
  const confirm = useConfirmation();
  const [key] = useState(() => crypto.randomUUID());
  const [request, setRequest] = useState<Record<string, unknown>>();
  const [search, setSearch] = useState("");
  const options = useQuery({
    queryKey: [...cacheKeys.tenant(userId, tenant), "payment-options"],
    queryFn: ({ signal }) => api<{ units: { id: string; code: string | null; label: string; names: string }[]; fees: Option[]; accounts: Option[] }>(`${url}?paymentOptions=1`, { signal }),
  });
  const preview = useMutation({ mutationFn: (body: object) => api<SettlementResult>(url, { method: "POST", body: JSON.stringify(body) }) });
  const record = useMutation({
    mutationFn: (body: object) => api<SettlementResult>(url, { method: "POST", body: JSON.stringify(body) }),
  });
  const plan = preview.data;
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (options.data?.units ?? []).filter(unit => words.every(word => `${unit.code} ${unit.label} ${unit.names}`.toLowerCase().includes(word)));

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const body = { action: "record-payment", key, unitId: data.get("unitId"), feeItemIds: data.getAll("fee"), from: data.get("from"), through: data.get("through"),
      method: data.get("method"), accountId: data.get("accountId"), paidAt: data.get("paidAt") };
    setRequest(body);
    preview.mutate(body);
  }
  async function submit() {
    if (!plan || !request) return;
    if (!await confirm({ title: "Catat pembayaran?", description: `${plan.lines.length} baris tagihan senilai ${rupiah.format(BigInt(plan.total))} ditandai lunas.`, confirmLabel: "Catat" })) return;
    record.mutate({ ...request, apply: true });
  }

  if (record.data && plan && request) {
    const unit = options.data?.units.find(item => item.id === request.unitId);
    const account = options.data?.accounts.find(item => item.id === request.accountId);
    const text = [`Kwitansi iuran ${identity.tenants.find(item => item.id === tenant)?.name ?? ""}`.trim(),
      `Unit: ${unit ? `${unit.code ? `${unit.code} · ` : ""}${unit.label}` : "-"}`,
      `Dibayar oleh: ${record.data.payments.map(payment => payment.payer).join(", ") || "-"}`,
      `Tanggal bayar: ${longDate.format(new Date(`${String(request.paidAt)}T00:00:00Z`))}`,
      `Cara bayar: ${request.method === "bank_transfer" ? "Transfer bank" : "Tunai"}${account ? ` ke ${account.name}` : ""}`,
      "",
      ...plan.lines.map(line => `${label(line.period)} · ${line.fee}: ${rupiah.format(BigInt(line.amount))}`),
      `Total: ${rupiah.format(BigInt(record.data.total))}`, "", "Diterima oleh pengurus. Terima kasih."].join("\n");
    const finish = () => done(record.data!.total);
    return <WorkspaceModal title="Pembayaran dicatat" icon={Check} busy={false} close={finish}>
      <div className="form-body live-form workspace-guided-form">
        <p className="workspace-help"><CircleHelp size={18} aria-hidden="true" /><span>Kirim kwitansi ini ke warga lewat WhatsApp atau cetak.</span></p>
        <pre className="workspace-receipt">{text}</pre>
      </div>
      <div className="form-footer">
        <PrintButton text={text} />
        <a className="button secondary" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer"><MessageCircle size={17} aria-hidden="true" />Kirim lewat WhatsApp</a>
        <button className="button primary" type="button" onClick={finish}>Selesai</button>
      </div>
    </WorkspaceModal>;
  }

  return <WorkspaceModal title="Catat pembayaran iuran" icon={HandCoins} busy={preview.isPending || record.isPending} close={close}>
    {options.isPending ? <p role="status">Memuat…</p> : options.error ? <p className="live-alert" role="alert">{options.error.message}</p> :
    <form onSubmit={review} onChange={() => preview.reset()}>
      <div className="form-body live-form workspace-guided-form">
        <p className="workspace-help"><CircleHelp size={18} aria-hidden="true" /><span>Pakai ini saat warga membayar iuran langsung ke pengurus. Pilih unit, centang iuran yang dibayar, lalu pilih bulan pertama dan terakhir yang dibayar. Tekan <strong>Pratinjau</strong> untuk melihat rinciannya sebelum dicatat.</span></p>
        <label className="field"><span>Cari unit atau nama warga</span><input type="search" value={search} placeholder="Contoh: A08 atau Budi" onChange={event => setSearch(event.target.value)} /></label>
        <label className="field"><span>Unit</span><select name="unitId" required key={search} defaultValue={found.length === 1 ? found[0].id : ""}>
          <option value="" disabled>{found.length ? `Pilih unit (${found.length} cocok)` : "Tidak ada yang cocok"}</option>
          {found.map(unit => <option key={unit.id} value={unit.id}>{unit.code ? `${unit.code} · ` : ""}{unit.label}{unit.names ? ` — ${unit.names}` : ""}</option>)}
        </select></label>
        <fieldset className="field workspace-check-list"><legend>Iuran yang dibayar</legend>
          {options.data!.fees.map(fee => <label key={fee.id} className="live-check"><input type="checkbox" name="fee" value={fee.id} defaultChecked /> {fee.name}</label>)}
        </fieldset>
        <div className="workspace-form-columns">
          <label className="field"><span>Dari bulan</span><input name="from" type="month" required defaultValue={today.slice(0, 7)} /></label>
          <label className="field"><span>Sampai bulan</span><input name="through" type="month" required defaultValue={today.slice(0, 7)} /></label>
        </div>
        <div className="workspace-form-columns">
          <label className="field"><span>Cara bayar</span><select name="method" defaultValue="cash"><option value="cash">Tunai</option><option value="bank_transfer">Transfer bank</option></select></label>
          <label className="field"><span>Akun penerima</span><select name="accountId" required>{options.data!.accounts.map(account => <option key={account.id} value={account.id}>{account.name} ({account.kind === "cash" ? "tunai" : "bank"})</option>)}</select></label>
        </div>
        <label className="field"><span>Tanggal bayar</span><input name="paidAt" type="date" required max={today} defaultValue={today} /></label>
        {plan && <section className="workspace-form-section" aria-live="polite">
          <h3>{plan.lines.length} baris · {rupiah.format(BigInt(plan.total))}</h3>
          {plan.lines.length > 0 && <ul>{plan.lines.map(line => <li key={`${line.period}:${line.fee}`}>{label(line.period)} · {line.fee}: {rupiah.format(BigInt(line.amount))}</li>)}</ul>}
          {plan.paid.length > 0 && <p>Sudah lunas: {plan.paid.map(line => `${line.fee} ${label(line.period)}`).join(", ")}</p>}
          {plan.missing.length > 0 && <p>Tidak ditagih (unit kosong, pengecualian, atau sebelum jadwal): {plan.missing.map(line => `${line.fee} ${label(line.period)}`).join(", ")}</p>}
          {plan.payments.length > 1 && <p>Dicatat sebagai {plan.payments.length} pembayaran karena penanggung tagihan berbeda.</p>}
        </section>}
        {(preview.error || record.error) && <p className="live-alert" role="alert">{(preview.error || record.error)?.message}</p>}
      </div>
      <div className="form-footer">
        <button className="button secondary" type="button" onClick={close} disabled={record.isPending}>Batal</button>
        {plan && plan.lines.length > 0
          ? <button className="button primary" type="button" onClick={submit} disabled={record.isPending}><Check size={17} aria-hidden="true" />{record.isPending ? "Mencatat…" : "Catat pembayaran"}</button>
          : <button className="button primary" disabled={preview.isPending || !options.data!.accounts.length}><Search size={17} aria-hidden="true" />{preview.isPending ? "Menghitung…" : plan ? "Tidak ada yang dibayar" : "Pratinjau"}</button>}
      </div>
    </form>}
  </WorkspaceModal>;
}

function RedateForm({ entry, published, close, save }: { entry: Entry; published: string[]; close: () => void; save: (date: string) => Promise<void> }) {
  const [date, setDate] = useState(entry.date);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = published.includes(date.slice(0, 7));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError("");
    try { await save(date); } catch (failure) { setError((failure as Error).message); setBusy(false); }
  }
  return <WorkspaceModal title="Ubah tanggal transaksi" icon={CalendarDays} busy={busy} close={close}>
    <form onSubmit={submit}>
      <div className="form-body live-form workspace-guided-form">
        <p className="workspace-help"><CircleHelp size={18} aria-hidden="true" /><span>Pilih tanggal uang benar-benar diterima atau dikeluarkan. Tanggal di bulan yang sudah dipublikasikan tidak dapat dipilih.</span></p>
        <p><strong>{entry.description}</strong><br />{entry.direction === "expense" ? "Keluar" : "Masuk"} {rupiah.format(BigInt(entry.amount))} · {entry.fund}</p>
        <label className="field"><span>Tanggal transaksi</span><input type="date" required value={date} max={today} onChange={event => setDate(event.target.value)} aria-invalid={locked} /></label>
        {locked && <p className="workspace-field-error" role="alert"><CircleAlert size={18} aria-hidden="true" />{label(date.slice(0, 7))} sudah dipublikasikan. Pilih tanggal di bulan lain.</p>}
        {error && <p className="live-alert" role="alert">{error}</p>}
      </div>
      <div className="form-footer">
        <button className="button secondary" type="button" onClick={close} disabled={busy}>Batal</button>
        <button className="button primary" disabled={busy || locked || !date || date === entry.date}><Check size={17} aria-hidden="true" />{busy ? "Menyimpan…" : "Simpan tanggal"}</button>
      </div>
    </form>
  </WorkspaceModal>;
}

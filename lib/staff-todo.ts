// What billing staff still need to do, shown on Ringkasan and as menu counts.
export type StaffTodo = {
  month: string;               // current month, YYYY-MM
  issued: boolean;             // this month's bills went out for the whole neighborhood
  publishMonth: string | null; // the next ended month still to publish, if any
  publishReview: number;       // entries to check inside publishMonth
  review: number;              // all entries to check
  pending: number;             // payment proofs waiting for verification
};

const monthName = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" });
const name = (month: string) => monthName.format(new Date(`${month}-01T00:00:00Z`));

export function todoItems(todo: StaffTodo) {
  const items: { text: string; href: string; action: string }[] = [];
  if (!todo.issued) items.push({ text: `Tagihan ${name(todo.month)} belum diterbitkan.`, href: "/bills", action: "Terbitkan" });
  if (todo.pending) items.push({ text: `${todo.pending} bukti bayar menunggu verifikasi.`, href: "/workspace?view=payments", action: "Verifikasi" });
  if (todo.publishMonth) items.push(todo.publishReview
    ? { text: `Laporan kas ${name(todo.publishMonth)} belum bisa dipublikasikan: ${todo.publishReview} transaksi perlu dicek.`, href: "/workspace?view=cash", action: "Cek transaksi" }
    : { text: `Laporan kas ${name(todo.publishMonth)} siap dipublikasikan.`, href: "/workspace?view=cash", action: "Publikasikan" });
  const otherReview = todo.review - (todo.publishMonth ? todo.publishReview : 0);
  if (otherReview > 0) items.push({ text: `${otherReview} transaksi${todo.publishMonth && todo.publishReview ? " lain" : ""} di Buku kas perlu dicek.`, href: "/workspace?view=cash", action: "Cek transaksi" });
  return items;
}

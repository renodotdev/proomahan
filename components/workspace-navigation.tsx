"use client";
import { useEffect, useId, useRef } from "react";
import Link from "next/link";
import { BookOpen, Building2, DoorOpen, ExternalLink, FileText, Globe, House, KeyRound, LogOut, Menu, ReceiptText, UsersRound, X, LayoutDashboard, Megaphone, ClipboardCheck } from "lucide-react";
import type { CoreResource } from "@/lib/neon/core-input";
import type { StaffTodo } from "@/lib/staff-todo";

export type WorkspaceView = CoreResource | "password" | "documents" | "bills" | "rentals" | "summary" | "bulletin" | "public-page" | "payments" | "cash";

type Props = {
  active: WorkspaceView;
  staff: boolean;
  superAdmin: boolean;
  unreadBills: number;
  todo: StaffTodo | null;
  canManage: boolean;
  canBill: boolean;
  name: string;
  disabled: boolean;
  onChoose: (resource: CoreResource) => void;
  onPassword: () => void;
  onSignOut: () => void;
};

export default function WorkspaceNavigation({ active, staff, superAdmin, unreadBills, todo, canManage, canBill, name, disabled, onChoose, onPassword, onSignOut }: Props) {
  const drawer = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const drawerId = useId();
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 761px)");
    const closeOnDesktop = () => { if (desktop.matches) drawer.current?.close(); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);
  function choose(resource: CoreResource) {
    drawer.current?.close();
    onChoose(resource);
  }
  type Item = { view: WorkspaceView | "public-site"; label: string; icon: typeof House; href?: string; badge?: number; badgeLabel?: string };
  const link = (view: string) => `/workspace?view=${view}`;
  const bills: Item = { view: "bills", label: canBill ? "Tagihan" : "Tagihan saya", icon: ReceiptText, href: "/bills", badge: unreadBills, badgeLabel: `${unreadBills} tagihan baru` };
  const units: Item = { view: "units", label: canManage ? "Unit hunian" : "Hunian saya", icon: House };
  const people: Item = { view: "people", label: canManage ? "Warga" : "Profil saya", icon: UsersRound };
  const documents: Item = { view: "documents", label: "Dokumen saya", icon: FileText, href: "/documents" };
  const bulletin: Item = { view: "bulletin", label: "Papan pengumuman", icon: Megaphone, href: link("bulletin") };
  const publicSite: Item = { view: "public-site", label: "Lihat halaman publik", icon: ExternalLink, href: "/" };
  // Grouped by job: money, residents and units, information. Account actions sit by the account name.
  const groups: [string | null, Item[]][] = staff ? [
    [null, [{ view: "summary", label: "Ringkasan", icon: LayoutDashboard, href: link("summary") }]],
    ["Keuangan", canBill ? [bills, { view: "cash", label: "Buku kas", icon: BookOpen, href: link("cash"), badge: todo?.review, badgeLabel: `${todo?.review} transaksi perlu dicek` }, { view: "payments", label: "Verifikasi pembayaran", icon: ClipboardCheck, href: link("payments"), badge: todo?.pending, badgeLabel: `${todo?.pending} bukti bayar menunggu verifikasi` }] : [bills]],
    ["Warga & unit", [units, people, ...(canManage ? [{ view: "clusters" as const, label: "Klaster", icon: Building2 }] : []), { view: "rentals", label: "Sewa & kosong", icon: DoorOpen, href: link("rentals") }]],
    ["Informasi", [bulletin, documents, ...(superAdmin ? [{ view: "public-page" as const, label: "Atur halaman publik", icon: Globe, href: link("public-page") }] : []), publicSite]],
  ] : [
    [null, [bills]],
    ["Data saya", [units, people, documents]],
    ["Informasi", [bulletin, publicSite]],
  ];
  const item = ({ view, label, icon: Icon, href, badge, badgeLabel }: Item) => {
    const current = active === view;
    const inner = <><Icon size={18} />{label}{!!badge && <span className="live-status" aria-label={badgeLabel}>{badge}</span>}</>;
    if (disabled) return <button key={view} type="button" className="nav-item" disabled>{inner}</button>;
    if (href) return <Link key={view} href={href} className={`nav-item ${current ? "active" : ""}`} aria-current={current ? "page" : undefined} onClick={() => drawer.current?.close()}>{inner}</Link>;
    return <button key={view} type="button" className={`nav-item ${current ? "active" : ""}`} aria-current={current ? "page" : undefined} onClick={() => choose(view as CoreResource)}>{inner}</button>;
  };
  const content = <>
    <Link href="/" className="live-brand" onClick={() => drawer.current?.close()}>proomahan<span>.</span></Link>
    <div className="workspace-nav-heading"><span className="eyebrow">{staff ? "ADMINISTRASI" : "RUANG WARGA"}</span><strong>{name || "Memuat akun…"}</strong>
      <div className="workspace-account-actions">
        <button type="button" className={`button secondary compact ${active === "password" ? "active" : ""}`} aria-current={active === "password" ? "page" : undefined} disabled={disabled} onClick={() => { drawer.current?.close(); onPassword(); }}><KeyRound size={15} />Kata sandi</button>
        <button type="button" className="button secondary compact" onClick={() => { drawer.current?.close(); onSignOut(); }}><LogOut size={15} />Keluar</button>
      </div>
    </div>
    <nav aria-label="Menu dashboard">
      {groups.map(([title, items]) => <div key={title ?? "top"} style={{ display: "contents" }}>
        {title && <span className="workspace-nav-label">{title}</span>}
        {items.map(item)}
      </div>)}
    </nav>
  </>;
  return <>
    <aside className="workspace-sidebar" aria-label="Navigasi dashboard">{content}</aside>
    <div className="workspace-mobile-bar"><button type="button" className="button secondary" aria-label="Buka menu dashboard" aria-haspopup="dialog" aria-controls={drawerId} onClick={() => drawer.current?.showModal()}><Menu size={20} />Menu</button><Link href="/" className="live-brand">proomahan<span>.</span></Link></div>
    <dialog ref={drawer} id={drawerId} className="workspace-drawer" aria-labelledby={titleId}>
      <div className="workspace-drawer-heading"><h2 id={titleId}>Menu dashboard</h2><button type="button" className="button secondary compact" aria-label="Tutup menu dashboard" onClick={() => drawer.current?.close()}><X size={20} /></button></div>
      {content}
    </dialog>
  </>;
}

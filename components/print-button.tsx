"use client";
import { createPortal } from "react-dom";
import { Printer } from "lucide-react";

// Prints `text` alone. The sheet sits directly in <body> so print styles can hide the app and the open dialog,
// and it flows normally so long lists continue onto the next page (a phone's print or "save as PDF" works the same).
export default function PrintButton({ text, disabled = false }: { text: string; disabled?: boolean }) {
  const printed = new Intl.DateTimeFormat("id-ID", { dateStyle: "long", timeStyle: "short", timeZone: "Asia/Jakarta" }).format(new Date());
  return <>
    <button className="button secondary" type="button" disabled={disabled} onClick={() => window.print()}><Printer size={17} aria-hidden="true" />Cetak</button>
    {!disabled && createPortal(<div className="print-sheet" aria-hidden="true"><pre>{text}</pre><small>Dicetak {printed} · proomahan</small></div>, document.body)}
  </>;
}

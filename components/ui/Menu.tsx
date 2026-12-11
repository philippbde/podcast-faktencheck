"use client";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "@/lib/store";

/**
 * Aufklappmenü am Knopf (wie ein macOS-Pull-down). Schließt bei Klick außerhalb und mit Esc
 * (Esc wird vor den Tastenkürzeln der Folge abgefangen). Der Wrapper ist `relative`; Popovers aus
 * Overlays, die hier hineingerendert werden, verankern sich am selben Knopf.
 */
export function Menu({
  trigger,
  children,
  align = "right",
  width = "w-64",
  extra,
}: {
  trigger: (p: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
  width?: string;
  /** Wird neben dem Menü in den Wrapper gerendert (z. B. <Overlays>), bleibt auch bei geschlossenem Menü stehen. */
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const paletteOpen = useStore((x) => x.paletteOpen);
  const overlay = useStore((x) => x.overlay);
  // Suche oder Fenster gehen vor: Das Menü schließt, damit Esc dort ankommt
  useEffect(() => {
    if (paletteOpen || overlay) setOpen(false);
  }, [paletteOpen, overlay]);
  // Schmale Fenster: Menü im sichtbaren Bereich halten
  useLayoutEffect(() => {
    const el = panel.current;
    if (!open || !el) return;
    const r = el.getBoundingClientRect();
    const dx = r.left < 8 ? 8 - r.left : Math.min(0, window.innerWidth - 8 - r.right);
    if (dx) el.style.translate = `${dx}px 0`;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      setOpen(false);
      ref.current?.querySelector("button")?.focus();
    };
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  const close = () => setOpen(false);
  return (
    <div ref={ref} className="relative">
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && (
        <div ref={panel} role="menu" className={`menu unfold-popover absolute top-full z-40 mt-1.5 ${width} ${align === "right" ? "right-0" : "left-0"}`}>
          {children(close)}
        </div>
      )}
      {extra}
    </div>
  );
}

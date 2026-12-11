"use client";
import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

export function Disclosure({ label, className, children }: { label: ReactNode; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <div className={className}>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} data-disclosure className="press-control inline-flex flex-wrap items-center gap-x-1 gap-y-0.5 text-left text-ink-3 hover:text-ink">
      <ChevronDown size={13} aria-hidden className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      {label}
    </button>
    <div id={id} className="unfold-grid" data-open={open} inert={!open}><div>{children}</div></div>
  </div>;
}

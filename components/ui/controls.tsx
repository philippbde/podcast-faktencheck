/**
 * Native Bausteine nach dem Vorbild der macOS-Einstellungen.
 * Sie setzen die Klassen aus app/globals.css (@layer components): .card, .card-row, .seg, .switch, .kbd …
 * Keine Hooks, deshalb in Server- und Client-Komponenten nutzbar (Callbacks nur in Client-Komponenten).
 */
import type { ReactNode } from "react";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** Große, fette Seitenüberschrift mit grauer Unterzeile. */
export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-6 flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <h1 className="text-[26px] leading-tight font-bold tracking-[-0.01em]">{title}</h1>
        {subtitle && <p className="mt-1 text-[15px] text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2 pt-1">{actions}</div>}
    </header>
  );
}

/** Abschnittsüberschrift zwischen Karten. */
export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="section-title flex items-baseline justify-between gap-3">
      <h2>{children}</h2>
      {aside && <span className="text-xs font-normal text-ink-3">{aside}</span>}
    </div>
  );
}

/** Gruppierte Karte; Kinder sind meist <Row>s, getrennt durch Haarlinien. */
export function Card({ children, className, id }: { children: ReactNode; className?: string; id?: string }) {
  return (
    <div id={id} className={cx("card", className)}>
      {children}
    </div>
  );
}

/** Zeile: Titel und graue Erklärung links, Bedienelement rechts. `stack` legt das Bedienelement darunter. */
export function Row({
  title,
  description,
  children,
  htmlFor,
  stack,
  dimmed,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  htmlFor?: string;
  stack?: boolean;
  dimmed?: boolean;
  className?: string;
}) {
  const Label = htmlFor ? "label" : "div";
  return (
    <div className={cx("card-row", stack && "flex-col items-stretch gap-3", dimmed && "opacity-55", className)}>
      {(title || description) && (
        <Label htmlFor={htmlFor} className="min-w-0 flex-1">
          {title && <span className="block text-[13px] font-medium text-ink">{title}</span>}
          {description && <span className="mt-0.5 block text-[12px] leading-snug text-ink-2">{description}</span>}
        </Label>
      )}
      {children !== undefined && <div className={cx(stack ? "min-w-0" : "flex shrink-0 items-center gap-2")}>{children}</div>}
    </div>
  );
}

export interface SegOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
}

/** Segmented Control: weißer aktiver Reiter auf grauer Schiene. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  large,
  disabled,
  className,
}: {
  value: T | null;
  options: SegOption<T>[];
  onChange?: (v: T) => void;
  label: string;
  large?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cx("seg", large && "seg-lg", className)}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} title={o.title} disabled={disabled} onClick={() => onChange?.(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Schalter (an/aus). */
export function Switch({ checked, onChange, label, disabled, id }: { checked: boolean; onChange?: (v: boolean) => void; label: string; disabled?: boolean; id?: string }) {
  return <button id={id} type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange?.(!checked)} className="switch" />;
}

/** Tastenkappe. */
export function Kbd({ children, small }: { children: ReactNode; small?: boolean }) {
  return <kbd className={cx("kbd", small && "kbd-sm")}>{children}</kbd>;
}

/** Gelbes Ausrufezeichen für „hier fehlt etwas“. */
export function Attention({ title }: { title?: string }) {
  return (
    <span className="badge-attention" title={title} aria-label={title}>
      !
    </span>
  );
}

/** Erkennt ein erreichtes Limit des Claude-Abos und wann es endet. Ohne Abhängigkeiten, damit es sich einzeln testen lässt. */

/** Einzelne Limits gelten nur für ein Modell, alle anderen für das ganze Abo. */
export type PauseScope = "all" | "opus" | "sonnet";
export interface Limit { until: number; scope: PauseScope }

const MINUTE = 60_000;
/** Ohne erkennbares Ende so lange warten. */
export const DEFAULT_PAUSE = 30 * MINUTE;
/** Erst kurz nach dem Ende weitermachen, damit die erste Anfrage nicht noch am Limit scheitert. */
export const RESUME_GRACE = MINUTE;
const MAX_PAUSE = 8 * 24 * 60 * MINUTE;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Zeitpunkt einer Wanduhr-Angabe in einer Zeitzone (zwei Schritte genügen auch rund um die Zeitumstellung). */
function zoned(y: number, mo: number, d: number, h: number, mi: number, zone: string | undefined) {
  if (!zone) return new Date(y, mo, d, h, mi).getTime();
  const wall = Date.UTC(y, mo, d, h, mi);
  const read = (t: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric",
      day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(t).map(x => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  let t = wall;
  for (let i = 0; i < 2; i++) t += wall - read(t);
  return t;
}

/** „resets 8pm (Europe/Berlin)“ oder „resets Dec 14, 8:30pm (Europe/Berlin)“ → Zeitpunkt. */
export function resetFromText(text: string, now: number): number | null {
  const m = /resets\s+(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:,|\s+at)?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([^)]+)\))?/i.exec(text);
  if (!m) return null;
  const hour = (Number(m[3]) % 12) + (m[5].toLowerCase() === "pm" ? 12 : 0);
  const minute = Number(m[4] ?? 0);
  try {
    const zone = m[6]?.trim();
    const today = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" })
      .formatToParts(now).map(x => [x.type, Number(x.value)]));
    if (m[1]) {
      const month = MONTHS.indexOf(m[1].toLowerCase());
      if (month < 0) return null;
      const year = month < today.month - 1 ? today.year + 1 : today.year;
      return zoned(year, month, Number(m[2]), hour, minute, zone);
    }
    const at = zoned(today.year, today.month - 1, today.day, hour, minute, zone);
    return at > now ? at : zoned(today.year, today.month - 1, today.day + 1, hour, minute, zone);
  } catch {
    return null;
  }
}

/** `info` ist das letzte `rate_limit_info` des Laufs, `message` der Fehlertext der CLI. null = kein Limitfehler. */
export function limitFrom(message: string, info: unknown, now = Date.now()): Limit | null {
  if (!/\bhit your\b.{0,40}\blimit\b|\busage limit reached\b/i.test(message)) return null;
  const row = (info && typeof info === "object" ? info : {}) as Record<string, unknown>;
  const windows = Object.values((row.unifiedWindows ?? {}) as Record<string, Record<string, unknown> | null>);
  const ends = [row, ...windows].filter(w => w?.status === "rejected" && typeof w.resetsAt === "number").map(w => (w!.resetsAt as number) * 1000);
  const usable = (t: number | null) => t !== null && t > now && t < now + MAX_PAUSE;
  const reported = Math.max(...ends.filter(usable), 0);
  const written = resetFromText(message, now);
  const kind = `${typeof row.rateLimitType === "string" ? row.rateLimitType : ""} ${/hit your (.{0,40}?)\blimit/i.exec(message)?.[1] ?? ""}`;
  return {
    until: reported || (usable(written) ? written! : now + DEFAULT_PAUSE),
    scope: /opus/i.test(kind) ? "opus" : /sonnet/i.test(kind) ? "sonnet" : "all",
  };
}

const clock = (t: number, now: number) => {
  const time = new Date(t).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  const sameDay = new Date(t).toDateString() === new Date(now).toDateString();
  return sameDay ? `${time} Uhr` : `${new Date(t).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit" })}, ${time} Uhr`;
};
export const PAUSED = "Claude-Abo pausiert";
export const pauseText = (until: number, now = Date.now()) => `${PAUSED} bis ${clock(until, now)}.`;

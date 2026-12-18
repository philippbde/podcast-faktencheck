/**
 * Darstellung (Einstellungen → Allgemein): Design, Transkriptbreite, Bewegung.
 * Liegt nur im Browser (localStorage) und wirkt sofort über Attribute auf <html>:
 * data-theme, data-width, data-motion. Das Inline-Skript im Root-Layout setzt sie vor dem ersten Bild,
 * public/aufnahme.html liest denselben Schlüssel.
 */
export type Theme = "light" | "system" | "dark" | "black" | "warm";
export type TranscriptWidth = "narrow" | "medium" | "wide";
export type Motion = "system" | "reduced";
/** Skin: „Klassisch“ (Listen und Balken) oder „Studio“ (illustriert aus echten Daten, components/Studio.tsx). */
export type Skin = "classic" | "studio";
export interface Appearance {
  theme: Theme;
  width: TranscriptWidth;
  motion: Motion;
  skin: Skin;
}

export const APPEARANCE_KEY = "faktencheck.appearance";
export const DEFAULT_APPEARANCE: Appearance = { theme: "system", width: "medium", motion: "system", skin: "classic" };

/** Läuft im <head> vor dem ersten Bild. Muss ohne Importe auskommen. */
export const appearanceScript = `(function(){try{var a=JSON.parse(localStorage.getItem(${JSON.stringify(APPEARANCE_KEY)})||"{}"),d=document.documentElement;if(a.theme&&a.theme!=="system")d.setAttribute("data-theme",a.theme);if(a.width==="narrow"||a.width==="wide")d.setAttribute("data-width",a.width);if(a.motion==="reduced")d.setAttribute("data-motion","reduced");if(a.skin==="studio")d.setAttribute("data-skin","studio")}catch(e){}})()`;

/** Gilt, solange der Browser das Speichern verweigert (gesperrt oder voll). */
let unsaved: Appearance | null = null;

export function readAppearance(): Appearance {
  if (unsaved) return unsaved;
  try {
    const raw = JSON.parse(localStorage.getItem(APPEARANCE_KEY) || "{}") as Partial<Appearance>;
    return { ...DEFAULT_APPEARANCE, ...raw };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function applyAppearance(a: Appearance) {
  const d = document.documentElement;
  const set = (name: string, value: string | null) => (value ? d.setAttribute(name, value) : d.removeAttribute(name));
  set("data-theme", a.theme === "system" ? null : a.theme);
  set("data-width", a.width === "medium" ? null : a.width);
  set("data-motion", a.motion === "reduced" ? "reduced" : null);
  set("data-skin", a.skin === "studio" ? "studio" : null);
}

export function saveAppearance(a: Appearance) {
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(a));
    unsaved = null;
  } catch {
    unsaved = a;
  }
  applyAppearance(a);
  window.dispatchEvent(new Event("appearance-change"));
}

/** Bewegung reduziert – durch die Einstellung oder das System. */
export function reducedMotion() {
  return document.documentElement.dataset.motion === "reduced" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

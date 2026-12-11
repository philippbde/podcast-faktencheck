"use client";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { APPEARANCE_KEY, DEFAULT_APPEARANCE, applyAppearance, readAppearance, saveAppearance, type Appearance } from "@/lib/appearance";

/** Hält die Darstellung aktuell: nach dem Dev-Remount und wenn ein anderer Tab sie ändert. */
export function AppearanceSync() {
  useLayoutEffect(() => {
    applyAppearance(readAppearance());
    const onStorage = (e: StorageEvent) => e.key === APPEARANCE_KEY && applyAppearance(readAppearance());
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  return null;
}

let cache: { raw: string | null; value: Appearance } = { raw: null, value: DEFAULT_APPEARANCE };
function snapshot(): Appearance {
  const value = readAppearance();
  const raw = JSON.stringify(value);
  if (raw !== cache.raw) cache = { raw, value };
  return cache.value;
}
function subscribe(cb: () => void) {
  window.addEventListener("appearance-change", cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener("appearance-change", cb);
    window.removeEventListener("storage", cb);
  };
}

/** Darstellung lesen und ändern (sofort wirksam, im Browser gespeichert). */
export function useAppearance(): [Appearance, (patch: Partial<Appearance>) => void] {
  const value = useSyncExternalStore(subscribe, snapshot, () => DEFAULT_APPEARANCE);
  return [value, (patch) => saveAppearance({ ...snapshot(), ...patch })];
}

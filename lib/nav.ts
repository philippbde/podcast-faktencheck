"use client";
import { useParams, useRouter } from "next/navigation";
import { useCallback } from "react";
import type { Snapshot } from "./types";
import { aspectsOf, claimsOfAspect, matches, topicsSorted, type Filter } from "./tree";
import { useStore } from "./store";
import { reducedMotion } from "./appearance";

export type Dir = "in" | "out" | "next" | "prev" | "jump";

export const paths = {
  session: (s: string) => `/session/${s}`,
  topic: (s: string, id: string) => `/session/${s}/t/${id}`,
  aspect: (s: string, id: string) => `/session/${s}/a/${id}`,
  claim: (s: string, id: string) => `/session/${s}/c/${id}`,
};

let pendingResolve: (() => void) | null = null;

/** Scrollposition je Seite, damit man beim Zurückgehen dort landet, wo man war. */
const scrollMem = new Map<string, number>();
let lastDir: Dir = "jump";

/** Nach einem Seitenwechsel: beim Zurückgehen alte Position, sonst nach oben. */
export function restoreScroll(path: string) {
  const y = scrollMem.get(path);
  window.scrollTo({ top: lastDir === "out" && y !== undefined ? y : 0, behavior: "instant" as ScrollBehavior });
}

const isClaimPath = (p: string) => /\/c\/[^/]+$/.test(p);

/** Wird von der Shell aufgerufen, sobald sich die URL geändert hat. */
export function resolvePendingTransition() {
  pendingResolve?.();
  pendingResolve = null;
}

export function useGo() {
  const router = useRouter();
  return useCallback(
    (href: string, dir: Dir = "jump", replace = false) => {
      if (typeof window !== "undefined" && window.location.pathname === href) return;
      const from = window.location.pathname;
      scrollMem.set(from, window.scrollY);
      lastDir = dir;
      if (isClaimPath(href) && !isClaimPath(from)) useStore.getState().setReturnTo(from);
      else if (!isClaimPath(href)) useStore.getState().setReturnTo(null);
      const doc = document as Document & { startViewTransition?: (cb: () => Promise<void>) => unknown };
      const reduce = reducedMotion();
      const nav = () => (replace ? router.replace(href, { scroll: false }) : router.push(href, { scroll: false }));
      if (!doc.startViewTransition || reduce) {
        nav();
        return;
      }
      document.documentElement.dataset.nav = dir;
      doc.startViewTransition(
        () =>
          new Promise<void>((resolve) => {
            pendingResolve = resolve;
            setTimeout(resolve, 600); // Sicherheitsnetz
            nav();
          }),
      );
    },
    [router],
  );
}

export type Level =
  | { kind: "session" }
  | { kind: "topic"; id: string }
  | { kind: "aspect"; id: string }
  | { kind: "claim"; id: string };

export function useLevel(): Level {
  const p = useParams<{ topicId?: string; aspectId?: string; claimId?: string }>();
  if (p.claimId) return { kind: "claim", id: p.claimId };
  if (p.aspectId) return { kind: "aspect", id: p.aspectId };
  if (p.topicId) return { kind: "topic", id: p.topicId };
  return { kind: "session" };
}

/** Pfad (Thema/Aspekt/Fakt) für die aktuelle Ebene – robust gegen Umbauten. */
export function resolvePath(s: Snapshot, level: Level, mergedInto: Record<string, string>) {
  let topicId: string | undefined;
  let aspectId: string | undefined;
  let claimId: string | undefined;
  if (level.kind === "claim") {
    claimId = level.id;
    aspectId = s.claims.find((c) => c.id === claimId)?.aspectId;
  }
  if (level.kind === "aspect") aspectId = level.id;
  if (aspectId) topicId = s.aspects.find((a) => a.id === aspectId)?.topicId;
  if (level.kind === "topic") {
    topicId = level.id;
    while (topicId && mergedInto[topicId] && !s.topics.some((t) => t.id === topicId)) topicId = mergedInto[topicId];
  }
  return {
    topic: s.topics.find((t) => t.id === topicId),
    aspect: s.aspects.find((a) => a.id === aspectId),
    claim: s.claims.find((c) => c.id === claimId),
  };
}

/** Geschwister der aktuellen Ebene, in Anzeigereihenfolge. */
/** Alle Fakten der Folge in Lesereihenfolge (Thema → Aspekt → Zeit), bei aktivem Filter nur die Treffer. */
export function factSequence(s: Snapshot, filter: Filter, currentId?: string) {
  const all = topicsSorted(s).flatMap((t) => aspectsOf(s, t.id).flatMap((a) => claimsOfAspect(s, a.id)));
  const active = filter.mode !== "all" || !!filter.speakerId;
  if (!active) return { claims: all, filtered: false };
  const hits = all.filter((c) => matches(c, filter) || c.id === currentId);
  return { claims: hits, filtered: true };
}

export function siblingsOf(s: Snapshot, level: Level, mergedInto: Record<string, string>, filter: Filter = { mode: "all", speakerId: null }) {
  const p = resolvePath(s, level, mergedInto);
  if (level.kind === "topic") return { ids: topicsSorted(s).map((t) => t.id), current: p.topic?.id, kind: "topic" as const };
  if (level.kind === "aspect" && p.aspect)
    return { ids: aspectsOf(s, p.aspect.topicId).map((a) => a.id), current: p.aspect.id, kind: "aspect" as const };
  if (level.kind === "claim" && p.claim)
    return { ids: factSequence(s, filter, p.claim.id).claims.map((c) => c.id), current: p.claim.id, kind: "claim" as const };
  return null;
}

/** Menü „…“ → „Gliederung der Folge überarbeiten“: öffnet das Feld der ganzen Folge in der aktuellen Ansicht. */
export const DETAIL_WHOLE_EVENT = "faktencheck:detail-whole";

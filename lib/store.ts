"use client";
import { create } from "zustand";
import type { Op, Snapshot } from "./types";
import { applyOp, resolveSpeaker, type Filter, type SortMode } from "./tree";

export interface Notice {
  id: number;
  text: string;
}

interface State {
  snap: Snapshot | null;
  /** Für zusammengelegte Themen: alte ID → neue ID */
  mergedInto: Record<string, string>;
  /** Zeitpunkt, zu dem ein Element neu erschienen ist (für den „neu“-Puls) */
  fresh: Record<string, number>;
  notices: Notice[];
  filter: Filter;
  sort: SortMode;
  transcriptOpen: boolean;
  paletteOpen: boolean;
  /** Angefragter Sprung im Transkript/Player (Sekunden) */
  seek: { t: number; n: number } | null;
  playbackTime: number;
  setPlaybackTime(t: number): void;
  connected: boolean;
  /** Woher man in die Faktansicht gekommen ist */
  returnTo: string | null;
  /** Live-Ticker: Thema/Fakt-ID → wann es (zuletzt) etwas Neues gab */
  feed: Record<string, FeedEntry>;
  essentialFactsOnly: boolean;
  setEssentialFactsOnly(value: boolean): void;
  /** Ansicht der Folgenseite; null = automatisch (live, solange die Folge läuft) */
  view: "live" | "browse" | null;
  setView(v: "live" | "browse"): void;
  /** Offener Aufklapp-Tab unter der Kopfleiste (erneuter Aufruf mit demselben Wert klappt ihn zu) */
  overlay: "usage" | "activity" | "speakers" | "context" | null;
  setOverlay(o: "usage" | "activity" | "speakers" | "context" | null): void;
  /** Einblendung „Statistiken für Nerds“ */
  nerds: boolean;
  toggleNerds(on?: boolean): void;

  setSnapshot(s: Snapshot): void;
  apply(op: Op): void;
  notify(text: string): void;
  dismiss(id: number): void;
  setFilter(f: Partial<Filter>): void;
  setSort(s: SortMode): void;
  toggleTranscript(open?: boolean): void;
  setPalette(open: boolean): void;
  seekTo(t: number): void;
  consumeSeek(n: number): void;
  setConnected(c: boolean): void;
  setReturnTo(p: string | null): void;
}

export interface FeedEntry {
  kind: "topic" | "claim";
  at: number;
}

let noticeN = 0;

export const useStore = create<State>((set, get) => ({
  snap: null,
  mergedInto: {},
  fresh: {},
  notices: [],
  filter: { mode: "all", speakerId: null },
  sort: "time",
  transcriptOpen: true,
  paletteOpen: false,
  seek: null,
  playbackTime: 0,
  setPlaybackTime: (playbackTime) => set({ playbackTime }),
  connected: false,
  returnTo: null,
  feed: {},
  essentialFactsOnly: false,
  setEssentialFactsOnly: (essentialFactsOnly) => set({ essentialFactsOnly }),
  view: null,
  setView: (view) => set({ view }),
  overlay: null,
  setOverlay: (overlay) => set((st) => ({ overlay: st.overlay === overlay ? null : overlay })),
  nerds: false,
  toggleNerds: (on) => {
    const nerds = on ?? !get().nerds;
    try {
      localStorage.setItem("nerds", nerds ? "1" : "0");
    } catch {}
    set({ nerds });
  },

  setSnapshot: (snap) => {
    // Vorhandenes in zeitlicher Reihenfolge als Ausgangsstand übernehmen (ältere Einträge zuerst)
    const feed = { ...get().feed };
    const order = [
      ...snap.topics.map((t) => ({ id: t.id, kind: "topic" as const, t: Math.min(...snap.claims.filter((c) => snap.aspects.some((a) => a.id === c.aspectId && a.topicId === t.id)).map((c) => c.start), Infinity) })),
      ...snap.claims.map((c) => ({ id: c.id, kind: "claim" as const, t: c.start + 0.5 })),
    ].sort((a, b) => a.t - b.t);
    order.forEach((x, i) => (feed[x.id] ??= { kind: x.kind, at: i + 1 }));
    const changedSession = get().snap?.session.id !== snap.session.id;
    set({ snap, feed, ...(changedSession ? { playbackTime: 0, view: null, seek: null, mergedInto: {}, returnTo: null } : {}) });
  },
  apply: (op) => {
    const s = get().snap;
    if (!s) return;
    const fresh = { ...get().fresh };
    const now = Date.now();
    if (op.type === "add_topic") fresh[op.topic.id] = now;
    if (op.type === "add_aspect") fresh[op.aspect.id] = now;
    if (op.type === "add_claim") fresh[op.claim.id] = now;
    if (op.type === "add_segment") fresh[op.segment.id] = now;
    if (op.type === "set_check") fresh[op.claimId] = now;
    if (op.type === "rename") fresh[op.id] = now;
    const feed = get().feed;
    let nextFeed = feed;
    const bump = (id: string, kind: FeedEntry["kind"]) => (nextFeed = { ...nextFeed, [id]: { kind, at: now } });
    if (op.type === "add_topic") bump(op.topic.id, "topic");
    if (op.type === "add_claim") bump(op.claim.id, "claim");
    if (op.type === "set_check" && op.verdict !== "pending" && op.verdict !== "unchecked") bump(op.claimId, "claim");
    if (op.type === "merge_topics") {
      nextFeed = { ...nextFeed };
      delete nextFeed[op.from];
    }
    const mergedInto = op.type === "merge_topics" ? { ...get().mergedInto, [op.from]: op.into } : get().mergedInto;
    const snap = applyOp(s, op);
    const filter = get().filter;
    set({ snap, fresh, mergedInto, feed: nextFeed, filter: filter.speakerId ? { ...filter, speakerId: resolveSpeaker(snap, filter.speakerId) } : filter });
  },
  notify: (text) => {
    const id = ++noticeN;
    set({ notices: [...get().notices, { id, text }] });
    setTimeout(() => get().dismiss(id), 6000);
  },
  dismiss: (id) => set({ notices: get().notices.filter((n) => n.id !== id) }),
  setFilter: (f) => set({ filter: { ...get().filter, ...f } }),
  setSort: (sort) => set({ sort }),
  toggleTranscript: (open) => set({ transcriptOpen: open ?? !get().transcriptOpen }),
  setPalette: (paletteOpen) => set({ paletteOpen, ...(paletteOpen ? { overlay: null } : {}) }),
  seekTo: (t) => set({ seek: { t, n: (get().seek?.n ?? 0) + 1 } }),
  consumeSeek: (n) => set((st) => st.seek?.n === n ? { seek: null } : {}),
  setConnected: (connected) => set({ connected }),
  setReturnTo: (returnTo) => set({ returnTo }),
}));

export function useSnap() {
  return useStore((s) => s.snap);
}

export function isFresh(fresh: Record<string, number>, id: string) {
  const t = fresh[id];
  return t !== undefined && Date.now() - t < 4000;
}

/** Live-Ansicht automatisch, solange die Folge läuft – sonst Stöbern, bis man umschaltet. */
export function effectiveView(s: Snapshot, view: "live" | "browse" | null): "live" | "browse" {
  if (view) return view;
  return s.session.status === "running" && (s.session.source !== "episode" || s.session.mode === "follow") ? "live" : "browse";
}

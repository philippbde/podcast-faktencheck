"use client";
import { create } from "zustand";
import type { Op, Snapshot } from "./types";
import { applyOp, followsPlayer, resolveSpeaker, type Filter, type SortMode } from "./tree";

export interface Notice {
  id: number;
  text: string;
}

export type View = "overview" | "live" | "browse";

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
  /** Abgleich Player ↔ Transkript: der nächste Klick auf einen Absatz setzt den Versatz */
  syncPick: boolean;
  setSyncPick(on: boolean): void;
  connected: boolean;
  /** Woher man in die Faktansicht gekommen ist */
  returnTo: string | null;
  essentialFactsOnly: boolean;
  setEssentialFactsOnly(value: boolean): void;
  /** Ansicht der Folgenseite; null = automatisch (live, solange die Folge läuft) */
  view: View | null;
  setView(v: View): void;
  /** Folgen, deren Übersicht dieses Fenster gerade schreiben lässt */
  writingOverview: string[];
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
  syncPick: false,
  setSyncPick: (syncPick) => set({ syncPick }),
  connected: false,
  returnTo: null,
  essentialFactsOnly: false,
  setEssentialFactsOnly: (essentialFactsOnly) => set({ essentialFactsOnly }),
  view: null,
  setView: (view) => set({ view }),
  writingOverview: [],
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
    const changedSession = get().snap?.session.id !== snap.session.id;
    set({ snap, ...(changedSession ? { playbackTime: 0, syncPick: false, view: null, seek: null, mergedInto: {}, returnTo: null } : {}) });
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
    const mergedInto = op.type === "merge_topics" ? { ...get().mergedInto, [op.from]: op.into } : get().mergedInto;
    const snap = applyOp(s, op);
    const filter = get().filter;
    set({ snap, fresh, mergedInto, filter: filter.speakerId ? { ...filter, speakerId: resolveSpeaker(snap, filter.speakerId) } : filter });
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
export function effectiveView(s: Snapshot, view: View | null): View {
  if (view) return view;
  // Die Demo läuft auch im Zustand „fertig“ im Mitlauf-Modus: Ansicht folgt dem Player.
  if (s.session.source === "demo" && s.session.mode === "follow" && followsPlayer(s)) return "live";
  return s.session.status === "running" && (s.session.source !== "episode" || s.session.mode === "follow") ? "live" : "browse";
}

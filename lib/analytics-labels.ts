/** Keep the stored analytics stage key stable across changes to the UI wording. */
export function stageLabel(stage: string) {
  return stage === "Kontrollgang" ? "Gliederungsprüfung" : stage;
}

/** Anzeigenamen der Qualitätsereignisse (quality_events.kind). Ohne Server-Abhängigkeiten, auch für die Oberfläche. */
export const QUALITY_LABELS: Record<string, string> = {
  review_added: "Bei der Gliederungsprüfung ergänzt",
  review_moved: "Umgehängt",
  review_merged: "Zusammengeführt",
  review_removed: "Entfernt",
  review_aside: "Gewichtung geändert",
  claim_text: "Aussage präzisiert",
  user_claim: "Vom Nutzer nachgetragen",
  user_note: "Hinweise",
  user_speaker: "Sprecher umgehängt",
  user_merge_speakers: "Stimmen zusammengelegt",
  user_unmerge_speaker: "Stimmen getrennt",
  user_rename_speaker: "Sprecher umbenannt",
  user_segment_kind: "Einspieler markiert",
  user_focus: "Schwerpunkt gesetzt",
  verdict: "Urteile",
  recheck_started: "Neuprüfungen",
  check_failed: "Prüf-Fehlschläge",
  assessment: "Einordnungen",
  outline_retry: "Gliederung wiederholt",
  outline_invalid: "Gliederung ungültig",
};

import { controlDue, controlState, readControlSet } from "@/lib/decision-control";
import { decisionReport } from "@/lib/decide";
import { readDecisionConfig } from "@/lib/decisions";
import { getSettings, openaiKey } from "@/lib/settings";
import DecisionPanel from "./DecisionPanel";

export const dynamic = "force-dynamic";

export default function DecisionsPage() {
  const settings = getSettings();
  const set = readControlSet();
  const last = controlState();
  return <DecisionPanel initial={readDecisionConfig(settings.decisions)} hasKey={!!openaiKey(settings)} report={decisionReport()}
    control={{ measured: !!set, last, due: controlDue(set, last) }} />;
}

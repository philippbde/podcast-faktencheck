import { readDecisionConfig } from "@/lib/decisions";
import { getSettings } from "@/lib/settings";
import DecisionPanel from "./DecisionPanel";

export default function AdminPage() {
  const settings = getSettings();
  const config = readDecisionConfig(settings.decisions);
  const claude = (settings.useSubscriptionAux ?? settings.useSubscription) ? "Claude-Abo ausgewählt" :
    settings.anthropicKey ? "Anthropic-Key hinterlegt" : "Anthropic-Key fehlt";
  return (
    <DecisionPanel initial={config} access={{
      haiku: claude, sonnet: claude,
      luna: process.env.OPENAI_API_KEY ? "OpenAI-Key hinterlegt" : "OPENAI_API_KEY fehlt in .env.local",
      gemini: process.env.GEMINI_API_KEY ? "Gemini-Key hinterlegt" : "GEMINI_API_KEY fehlt in .env.local",
      ollama: "Lokaler Zugang ohne API-Key",
    }} />
  );
}

"use client";
import { TopicLevel } from "@/components/Levels";
import { useSnap } from "@/lib/store";

export default function Page() {
  const s = useSnap();
  return s ? <TopicLevel s={s} /> : null;
}

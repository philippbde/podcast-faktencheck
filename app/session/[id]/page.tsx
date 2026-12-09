"use client";
import { SessionLevel } from "@/components/Levels";
import { useSnap } from "@/lib/store";

export default function Page() {
  const s = useSnap();
  return s ? <SessionLevel s={s} /> : null;
}

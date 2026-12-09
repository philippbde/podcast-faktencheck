"use client";
import { ClaimLevel } from "@/components/Levels";
import { useSnap } from "@/lib/store";

export default function Page() {
  const s = useSnap();
  return s ? <ClaimLevel s={s} /> : null;
}

"use client";
import { AspectLevel } from "@/components/Levels";
import { useSnap } from "@/lib/store";

export default function Page() {
  const s = useSnap();
  return s ? <AspectLevel s={s} /> : null;
}

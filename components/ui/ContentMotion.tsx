"use client";
import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Animiert die Höhe von Textblöcken, auch wenn sich ihr Inhalt während der Wiedergabe ändert. */
export function ContentMotion({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const outer = frame.current;
    const inner = content.current;
    if (!outer || !inner) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let previous = { width: inner.offsetWidth, height: inner.offsetHeight };
    let animation: Animation | undefined;

    const observer = new ResizeObserver(() => {
      const next = { width: inner.offsetWidth, height: inner.offsetHeight };
      if (next.width === previous.width && next.height === previous.height) return;
      const start = animation?.playState === "running" ? outer.offsetHeight : previous.height;
      const sameWidth = next.width === previous.width;
      previous = next;
      animation?.cancel();
      if (!sameWidth || Math.abs(next.height - start) < 1 ||
          reduced.matches || document.documentElement.dataset.motion === "reduced") return;
      animation = outer.animate(
        [{ height: `${start}px`, overflow: "clip" }, { height: `${next.height}px`, overflow: "clip" }],
        { duration: 330, easing: "cubic-bezier(.25,.68,.25,1)" },
      );
    });
    observer.observe(inner);

    return () => {
      observer.disconnect();
      animation?.cancel();
    };
  }, []);

  return <div ref={frame}><div ref={content} className="flow-root">{children}</div></div>;
}

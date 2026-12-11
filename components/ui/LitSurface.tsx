"use client";
import { useEffect, useRef, type ReactNode } from "react";

/** Ein ortsfester Reflex mit weniger Kontrast, solange der Zeiger schnell unterwegs ist. */
export function LitSurface({ as: Element = "section", className, children, ...props }: {
  as?: "section" | "figure";
  className: string;
  children: ReactNode;
  "aria-label"?: string;
}) {
  const surface = useRef<HTMLElement>(null);

  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let sample: { x: number; y: number; time: number } | undefined;
    let frame = 0;
    let x = 0;
    let y = 0;
    let speed = 0;
    let intensity = 0.18;

    const clearLight = () => {
      element.removeAttribute("data-light");
      window.removeEventListener("scroll", clearLight, true);
      sample = undefined;
      cancelAnimationFrame(frame);
      frame = 0;
    };

    const draw = (now: number) => {
      frame = 0;
      if (!sample) return;
      const moving = now - sample.time <= 90;
      const target = moving ? 0.18 + 0.6 / (1 + speed * 5) : 0.78;
      x += (sample.x - x) * 0.17;
      y += (sample.y - y) * 0.17;
      intensity += (target - intensity) * 0.22;
      element.style.setProperty("--light-x", `${x * 100}%`);
      element.style.setProperty("--light-y", `${y * 100}%`);
      element.style.setProperty("--shadow-x", `${(0.5 - x) * 4}px`);
      element.style.setProperty("--shadow-y", `${3 - y * 2}px`);
      element.style.setProperty("--light-strength", intensity.toFixed(3));
      element.setAttribute("data-light", "");
      if (moving || Math.abs(target - intensity) > 0.005 ||
          Math.abs(sample.x - x) + Math.abs(sample.y - y) > 0.003) {
        frame = requestAnimationFrame(draw);
      }
    };

    const moveLight = (event: PointerEvent) => {
      if (event.pointerType === "touch" || reduced.matches ||
          document.documentElement.dataset.motion === "reduced") return;
      const bounds = element.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const next = {
        x: (event.clientX - bounds.left) / bounds.width,
        y: (event.clientY - bounds.top) / bounds.height,
        time: performance.now(),
      };
      if (sample) {
        const distance = Math.hypot((next.x - sample.x) * bounds.width, (next.y - sample.y) * bounds.height);
        speed = speed * 0.25 + 0.75 * distance / Math.max(8, next.time - sample.time);
      } else {
        window.addEventListener("scroll", clearLight, { capture: true, passive: true });
        x = next.x;
        y = next.y;
        speed = 0;
        intensity = 0.18;
      }
      sample = next;
      if (!frame) frame = requestAnimationFrame(draw);
    };
    element.addEventListener("pointermove", moveLight, { passive: true });
    element.addEventListener("pointerleave", clearLight);
    element.addEventListener("pointercancel", clearLight);
    reduced.addEventListener("change", clearLight);
    return () => {
      reduced.removeEventListener("change", clearLight);
      clearLight();
      element.removeEventListener("pointermove", moveLight);
      element.removeEventListener("pointerleave", clearLight);
      element.removeEventListener("pointercancel", clearLight);
    };
  }, []);

  return <Element ref={surface} className={`lit-surface ${className}`} {...props}>{children}</Element>;
}

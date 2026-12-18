import { useEffect, useState } from "react";

/** Chart cards can be narrow even on wide screens with an open sidebar. */
export function useChartLayout() {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [compact, setCompact] = useState(false);

  useEffect(() => {
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width < 530));
    observer.observe(container);
    return () => observer.disconnect();
  }, [container]);

  // Start the flow animation when its chart becomes visible, including below the fold.
  useEffect(() => {
    if (!container || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      container.classList.toggle("chart-visible", entry.isIntersecting);
    }, { threshold: 0.15 });
    observer.observe(container);
    return () => observer.disconnect();
  }, [container]);

  return { compact, setContainer };
}

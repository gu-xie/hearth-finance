import { useEffect, useState } from "react";

const DEFAULT_CHART_WIDTH = 680;

/** Chart cards can be narrow even on wide screens with an open sidebar. */
export function useChartLayout() {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(DEFAULT_CHART_WIDTH);

  useEffect(() => {
    if (!container || typeof ResizeObserver === "undefined") return;
    const measure = (nextWidth: number) => {
      if (nextWidth > 0) {
        setWidth(Math.round(nextWidth));
      }
    };
    const rect = container.getBoundingClientRect();
    measure(rect.width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [container]);

  // Start the flow animation when its chart becomes visible, including below the fold.
  useEffect(() => {
    if (!container || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) container.classList.toggle("chart-visible", entry.isIntersecting);
      },
      { threshold: 0.15 },
    );
    observer.observe(container);
    return () => observer.disconnect();
  }, [container]);

  return { compact: width < 530, width, setContainer };
}

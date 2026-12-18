/** Decorative contour lines stay behind the summary, outside the chart's plot. */
export function BalanceSky() {
  return (
    <svg className="balance-sky" viewBox="0 0 800 130" preserveAspectRatio="none" aria-hidden="true">
      {Array.from({ length: 19 }, (_, i) => (
        <path key={i} fill="none" stroke="currentColor" strokeWidth=".8"
          style={{ animationDelay: `${i * 46}ms` }}
          d={`M0 ${42 + i * 5} Q145 ${170 - i * 3} 350 ${80 + i * 4}
            T650 ${48 + i * 6} Q740 ${72 + i * 5} 800 ${10 + i * 4}`} />
      ))}
    </svg>
  );
}

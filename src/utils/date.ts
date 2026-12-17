const MONTH_NAMES_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const MONTH_NAMES_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Returns the current UTC calendar month in `YYYY-MM` format. */
export function getCurrentYearMonth(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/** Returns the number of calendar days in a `YYYY-MM` month. */
export function getDaysInYearMonth(ym: string): number {
  const [yStr, mStr] = ym.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) {
    return 30;
  }
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Formats a `YYYY-MM` string without local-timezone drift (e.g. "December 2026" or "Dec 2026"). */
export function formatYearMonth(ym: string, style: "long" | "short" = "long"): string {
  const [yStr, mStr] = ym.split("-");
  const m = Number(mStr);
  if (!yStr || !Number.isFinite(m) || m < 1 || m > 12) {
    return ym;
  }
  const names = style === "long" ? MONTH_NAMES_LONG : MONTH_NAMES_SHORT;
  return `${names[m - 1]} ${yStr}`;
}

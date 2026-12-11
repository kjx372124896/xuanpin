import categoryPaths from "./category-paths.json";

export type IndustryMetric = "exposure" | "clicks";
export const metricNames = ["exposure", "clicks", "clickRate", "conversionRate", "competition", "bid"] as const;
export type Metrics = Record<typeof metricNames[number], number | null>;
export interface IndustryRow extends Metrics { keyword: string; categoryPath: string; date: string; row: number }
export function resolveIndustryCategory(path: string) {
  const known = (categoryPaths as Record<string, (string | null)[]>)[path];
  if (known) return { level1: known[0], level2: known[1], level3: known[2], status: "MAPPED" };
  // Only explicitly spaced separators describe a hierarchy. Bare slashes can belong to a label.
  const parts = path.split(/\s+\/\s+/).map(v => v.trim());
  if (parts.length >= 2 && parts.length <= 3 && parts.every(Boolean)) {
    return { level1: parts[0], level2: parts[1], level3: parts[2] ?? null, status: "MAPPED" };
  }
  return { level1: null, level2: null, level3: null, status: "PENDING" };
}
export function parseIndustryNumber(value: string, rate = false): number | null {
  const text = value.trim().replace(/,/g, "");
  if (!text || ["-", "—", "--", "暂无", "N/A"].includes(text)) return null;
  const percent = text.endsWith("%");
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?%?$/.test(text)) throw new Error(`无效数值：${value}`);
  const result = Number(percent ? text.slice(0, -1) : text) / (percent ? 100 : 1);
  // Source ratios may exceed 100%; retain the source value rather than infer a denominator.
  if (!Number.isFinite(result) || result < 0 || (!rate && percent)) throw new Error(`数值超出范围：${value}`);
  return result;
}
export function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function monthDays(month: string) {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
}
export function previousMonth(month: string) {
  const date = new Date(`${month}-01T00:00:00Z`); date.setUTCMonth(date.getUTCMonth() - 1); return date.toISOString().slice(0, 7);
}
export function comparisonPeriods(month: string, latestDate: string) {
  if (!/^\d{4}-\d{2}$/.test(month) || !validDate(`${month}-01`)) throw new Error("月份无效");
  const currentDays = month === latestDate.slice(0, 7) ? Number(latestDate.slice(8)) : monthDays(month);
  const previous = previousMonth(month);
  const partial = currentDays < monthDays(month);
  const previousDays = partial ? Math.min(currentDays, monthDays(previous)) : monthDays(previous);
  return { month, previousMonth: previous, currentDays, previousDays, partial,
    start: `${month}-01`, end: `${month}-${String(currentDays).padStart(2, "0")}`,
    previousStart: `${previous}-01`, previousEnd: `${previous}-${String(previousDays).padStart(2, "0")}` };
}
export interface LunarMonthBoundary { lunarMonthKey: string; monthStart: Date; monthEnd: Date }
export const lunarMonthLabel = (year: number, month: number, leap: boolean) =>
  `${year}年${leap ? "闰" : ""}${["正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "腊"][month - 1]}月`;
export function lunarComparisonPeriods(current: LunarMonthBoundary, previous: LunarMonthBoundary, latestDate: string) {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const start = iso(current.monthStart), fullEnd = iso(current.monthEnd);
  if (start > latestDate) throw new Error("农历月份超过数据最新日期");
  const end = latestDate < fullEnd ? latestDate : fullEnd;
  const days = (start: string, end: string) => Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
  const currentDays = days(start, end), partial = end < fullEnd;
  const previousStart = iso(previous.monthStart), previousFullEnd = iso(previous.monthEnd);
  const previousDays = partial ? Math.min(currentDays, days(previousStart, previousFullEnd)) : days(previousStart, previousFullEnd);
  const previousEnd = iso(new Date(Date.parse(previousStart) + (previousDays - 1) * 86400000));
  return { calendar: "lunar" as const, month: current.lunarMonthKey, previousMonth: previous.lunarMonthKey,
    start, end, previousStart, previousEnd, currentDays, previousDays, partial };
}
export function growth(previous: number | null, current: number | null) {
  if (previous === null || current === null) return { growth: null, state: "INSUFFICIENT" };
  if (previous === 0) return { growth: null, state: current > 0 ? "FROM_ZERO" : "ZERO" };
  return { growth: (current / previous - 1) * 100, state: "COMPARABLE" };
}

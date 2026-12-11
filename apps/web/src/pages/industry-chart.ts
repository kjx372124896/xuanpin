import dayjs from "dayjs";
import type { IndustryCalendarDay, IndustryPoint } from "./industry-types";
export type DetailMetric = keyof Omit<IndustryPoint, "date">;
export function aggregateIndustryPoints(points: IndustryPoint[], metric: DetailMetric, granularity: string, calendar: IndustryCalendarDay[] = []) {
  const buckets = new Map<string, { sum: number; days: number }>();
  if (!points.length) return [];
  const lunarDays = new Map(calendar.map(d => [d.date, d]));
  const bucketKey = (date: dayjs.Dayjs) => {
    if (granularity === "lunarMonth") return lunarDays.get(date.format("YYYY-MM-DD"))?.lunarMonthLabel;
    return granularity === "month" ? date.format("YYYY-MM") : granularity === "week" ? date.subtract((date.day() + 6) % 7, "day").format("YYYY-MM-DD") : date.format("YYYY-MM-DD");
  };
  // Insert the calendar axis first so missing dates do not become fabricated zeroes or joined lines.
  for (let date = dayjs(points[0].date); !date.isAfter(dayjs(points.at(-1)!.date)); date = date.add(1, "day")) {
    const key = bucketKey(date);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, { sum: 0, days: 0 });
  }
  for (const p of points) {
    const key = bucketKey(dayjs(p.date));
    if (!key) continue;
    const bucket = buckets.get(key)!;
    if (p[metric] !== null) { bucket.sum += p[metric]!; bucket.days++; }
  }
  return [...buckets].map(([date, b]) => ({ date, value: b.days ? b.sum / b.days : null }));
}

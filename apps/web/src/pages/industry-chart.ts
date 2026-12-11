import dayjs from "dayjs";
import type { IndustryPoint } from "./industry-types";
export type DetailMetric = keyof Omit<IndustryPoint, "date">;
export function aggregateIndustryPoints(points: IndustryPoint[], metric: DetailMetric, granularity: string) {
  const buckets = new Map<string, { sum: number; days: number }>();
  if (!points.length) return [];
  // Insert the calendar axis first so missing dates do not become fabricated zeroes or joined lines.
  for (let date = dayjs(points[0].date); !date.isAfter(dayjs(points.at(-1)!.date)); date = date.add(1, "day")) {
    const key = granularity === "month" ? date.format("YYYY-MM") : granularity === "week" ? date.subtract((date.day() + 6) % 7, "day").format("YYYY-MM-DD") : date.format("YYYY-MM-DD");
    if (!buckets.has(key)) buckets.set(key, { sum: 0, days: 0 });
  }
  for (const p of points) {
    const date = dayjs(p.date), key = granularity === "month" ? date.format("YYYY-MM") : granularity === "week" ? date.subtract((date.day() + 6) % 7, "day").format("YYYY-MM-DD") : p.date;
    const bucket = buckets.get(key)!;
    if (p[metric] !== null) { bucket.sum += p[metric]!; bucket.days++; }
  }
  return [...buckets].map(([date, b]) => ({ date, value: b.days ? b.sum / b.days : null }));
}

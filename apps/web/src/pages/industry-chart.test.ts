import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateIndustryPoints } from "./industry-chart";
import type { IndustryCalendarDay, IndustryPoint } from "./industry-types";
const point = (date: string, exposure: number | null): IndustryPoint => ({ date, exposure, clicks: null, clickRate: null, conversionRate: null, competition: null, bid: null });
test("趋势日历轴保留缺失断点，零值参与周/月日均", () => {
  const points = [point("2026-12-01", 0), point("2026-12-03", 100), point("2026-12-04", null)];
  assert.deepEqual(aggregateIndustryPoints(points, "exposure", "day").map(p => p.value), [0, null, 100, null]);
  assert.equal(aggregateIndustryPoints(points, "exposure", "month")[0].value, 50);
  assert.equal(aggregateIndustryPoints(points, "exposure", "week")[0].date, "2026-11-30");
  assert.equal(aggregateIndustryPoints(points, "clicks", "month")[0].value, null);
});

test("农历趋势按春节与闰月边界分组，完整缺失月份保留断点，0参与日均", () => {
  const calendar: IndustryCalendarDay[] = [];
  for (let d = new Date("2025-07-24"); d <= new Date("2025-09-22"); d = new Date(+d + 86400000)) {
    const date = d.toISOString().slice(0, 10);
    const label = date < "2025-07-25" ? "2025年六月" : date < "2025-08-23" ? "2025年闰六月" : date < "2025-09-22" ? "2025年七月" : "2025年八月";
    calendar.push({ date, lunarMonthKey: label, lunarMonthLabel: label, lunarDate: label });
  }
  const values = aggregateIndustryPoints([point("2025-07-24", 100), point("2025-07-25", 0), point("2025-08-22", 200), point("2025-09-22", 400)], "exposure", "lunarMonth", calendar);
  assert.deepEqual(values, [{ date: "2025年六月", value: 100 }, { date: "2025年闰六月", value: 100 }, { date: "2025年七月", value: null }, { date: "2025年八月", value: 400 }]);
  const newYear = [
    { date: "2026-02-16", lunarMonthKey: "2025-12", lunarMonthLabel: "2025年腊月", lunarDate: "2025年腊月29日" },
    { date: "2026-02-17", lunarMonthKey: "2026-01", lunarMonthLabel: "2026年正月", lunarDate: "2026年正月1日" },
  ];
  assert.deepEqual(aggregateIndustryPoints([point("2026-02-16", 100), point("2026-02-17", 200)], "exposure", "lunarMonth", newYear).map(p => p.value), [100, 200]);
  assert.equal(aggregateIndustryPoints([point("2026-02-16", 100), point("2026-02-17", 200)], "exposure", "month", newYear)[0].value, 150);
});

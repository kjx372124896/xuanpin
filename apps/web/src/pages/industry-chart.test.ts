import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateIndustryPoints } from "./industry-chart";
import type { IndustryPoint } from "./industry-types";
const point = (date: string, exposure: number | null): IndustryPoint => ({ date, exposure, clicks: null, clickRate: null, conversionRate: null, competition: null, bid: null });
test("趋势日历轴保留缺失断点，零值参与周/月日均", () => {
  const points = [point("2026-12-01", 0), point("2026-12-03", 100), point("2026-12-04", null)];
  assert.deepEqual(aggregateIndustryPoints(points, "exposure", "day").map(p => p.value), [0, null, 100, null]);
  assert.equal(aggregateIndustryPoints(points, "exposure", "month")[0].value, 50);
  assert.equal(aggregateIndustryPoints(points, "exposure", "week")[0].date, "2026-11-30");
  assert.equal(aggregateIndustryPoints(points, "clicks", "month")[0].value, null);
});

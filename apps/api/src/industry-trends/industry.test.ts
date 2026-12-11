import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";
import { IndustryRow, comparisonPeriods, growth, lunarComparisonPeriods, parseIndustryNumber, resolveIndustryCategory } from "./industry.helpers";
import { parseIndustryWorkbook } from "./industry.parser";
import { IndustryImportService } from "./industry-import.service";
import { IndustryTrendsService } from "./industry-trends.service";

test("类目字典保留一级、二级名称内部斜杠；未知类目待确认；显式三级可解析", () => {
  assert.deepEqual(resolveIndustryCategory("服饰配件/皮带/帽子/围巾/帽子"), { level1: "服饰配件/皮带/帽子/围巾", level2: "帽子", level3: null, status: "MAPPED" });
  assert.equal(resolveIndustryCategory("餐饮具/杯子/水杯/水壶").level2, "杯子/水杯/水壶");
  assert.equal(resolveIndustryCategory("未知行业/未知商品").status, "PENDING");
  assert.equal(resolveIndustryCategory("餐饮具 / 杯子/水壶 / 保温杯").level3, "保温杯");
});
test("零值、空值、百分数、高比率与低基数增长边界", () => {
  assert.equal(parseIndustryNumber("0"), 0); assert.equal(parseIndustryNumber("—"), null);
  assert.equal(parseIndustryNumber("3.5%", true), .035); assert.equal(parseIndustryNumber("1.75", true), 1.75);
  assert.throws(() => parseIndustryNumber("abc")); assert.throws(() => parseIndustryNumber("-5")); assert.throws(() => parseIndustryNumber("5%"));
  assert.deepEqual(growth(0, 10), { growth: null, state: "FROM_ZERO" }); assert.equal(growth(null, 10).state, "INSUFFICIENT"); assert.equal(growth(100, 200).growth, 100);
});
test("月末、不完整月与闰年比较边界", () => {
  const p = comparisonPeriods("2026-12", "2026-12-08"); assert.equal(p.end, "2026-12-08"); assert.equal(p.previousEnd, "2026-11-08"); assert.equal(p.partial, true);
  const full = comparisonPeriods("2026-11", "2026-12-08"); assert.equal(full.currentDays, 30); assert.equal(full.previousDays, 31);
  assert.equal(comparisonPeriods("2024-02", "2024-03-02").currentDays, 29); assert.throws(() => comparisonPeriods("2026-13", "2026-12-08"));
});
test("真实表格格式：保留0/空值和源比率，去重，拒绝冲突与无效日期", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "industry-parser-"));
  try {
    const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("店透视");
    sheet.addRow(["日期", "关键词", "行业类目", "展现指数", "点击指数", "点击率", "点击转化率", "竞争指数", "市场平均出价"]);
    sheet.addRow(["2026-12-08", "帽子", "服饰配件/皮带/帽子/围巾/帽子", 0, null, .1, 1.75, 10, .5]);
    sheet.addRow(["2026-12-08", "帽子", "服饰配件/皮带/帽子/围巾/帽子", 0, null, .1, 1.75, 10, .5]);
    sheet.addRow(["2026-12-08", "帽子", "服饰配件/皮带/帽子/围巾/帽子", 100, null, .1, 1.75, 10, .5]);
    sheet.addRow(["2026-02-30", "帽子", "餐饮具/杯子/水杯/水壶", 100, 50]);
    const file = path.join(folder, "fixture.xlsx"); await book.xlsx.writeFile(file); const parsed = await parseIndustryWorkbook(file);
    assert.equal(parsed.rows.length, 1); assert.equal(parsed.duplicates, 1); assert.equal(parsed.errors.length, 2); assert.equal(parsed.rows[0].exposure, 0); assert.equal(parsed.rows[0].clicks, null); assert.equal(parsed.rows[0].conversionRate, 1.75);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("农历跨年与小月/大月环比：完整月使用各月天数，不完整月对齐农历日序", () => {
  const month = (key: string, start: string, end: string) => ({ lunarMonthKey: key, monthStart: new Date(start), monthEnd: new Date(end) });
  const current = month("2026-01", "2026-02-17", "2026-03-18"), previous = month("2025-12", "2026-01-19", "2026-02-16");
  const full = lunarComparisonPeriods(current, previous, "2026-03-18");
  assert.equal(full.currentDays, 30); assert.equal(full.previousDays, 29); assert.equal(full.previousMonth, "2025-12"); assert.equal(full.partial, false);
  const partial = lunarComparisonPeriods(current, previous, "2026-02-20");
  assert.equal(partial.currentDays, 4); assert.equal(partial.previousDays, 4); assert.equal(partial.previousEnd, "2026-01-22"); assert.equal(partial.partial, true);
  assert.throws(() => lunarComparisonPeriods(current, previous, "2026-02-16"));
});

const url = process.env.SELECTION_TEST_DATABASE_URL;
if (url) { const u = new URL(url); if (!["localhost", "127.0.0.1"].includes(u.hostname) || !/\/(selection_review|selection_test)$/.test(u.pathname)) throw new Error("需要独立的本地测试数据库"); }
const prisma = url ? new PrismaClient({ datasourceUrl: url }) : null;
after(async () => { await prisma?.$disconnect(); });

test("PostgreSQL：农历转换、闰月、春节跨年、大小月、同期、筛选与趋势均使用真实农历月界", { skip: !prisma }, async () => {
  const p = prisma!, prefix = `lunar-${randomUUID()}`, categoryPath = `${prefix} / 二级`;
  const batch = await p.industryImportBatch.create({ data: { userId: prefix.slice(0, 24) } });
  const file = await p.industryImportFile.create({ data: { batchId: batch.id, name: "lunar.xlsx", path: "unused", hash: prefix } });
  const imports = new IndustryImportService(p as never), trends = new IndustryTrendsService(p as never);
  const rows: IndustryRow[] = [];
  for (let d = new Date("2025-06-25"); d <= new Date("2026-03-22"); d = new Date(+d + 86400000)) {
    const date = d.toISOString().slice(0, 10);
    const exposure = date < "2025-07-25" ? 100 : date <= "2025-08-22" ? 200 : date < "2026-01-19" ? 400 : date < "2026-02-17" ? 100 : date <= "2026-03-18" ? 200 : 500;
    for (const name of ["rising", "sparse"]) {
      if (name === "sparse" && date === "2026-03-22") continue;
      rows.push({ keyword: `${prefix}-${name}`, categoryPath, date, row: rows.length + 2, exposure, clicks: exposure / 2, clickRate: .1, conversionRate: .2, competition: 3, bid: .5 });
    }
  }
  try {
    // Independent civil-date anchors from the HKO 2025/2026 conversion tables.
    for (const [date, key, lunarDay] of [["2025-07-25", "2025-06-leap", 1], ["2025-08-22", "2025-06-leap", 29], ["2026-02-16", "2025-12", 29], ["2026-02-17", "2026-01", 1], ["2026-03-18", "2026-01", 30]] as const) {
      const c = await p.industryCalendarDay.findUniqueOrThrow({ where: { date: new Date(date) } });
      assert.equal(c.lunarMonthKey, key); assert.equal(c.lunarDay, lunarDay); assert.equal(c.isLeapMonth, key.endsWith("leap"));
    }
    await imports.writeFile(file.id, prefix, rows); await imports.writeFile(file.id, prefix, rows);
    assert.equal(await p.industryDaily.count({ where: { keyword: { categoryPath } } }), rows.length);
    const leap = await trends.keywords({ categoryPath, lunarMonth: "2025-06-leap" }, "lunar-user");
    assert.equal(leap.periods!.start, "2025-07-25"); assert.equal(leap.periods!.end, "2025-08-22");
    assert.equal(leap.periods!.currentDays, 29); assert.equal(leap.periods!.previousDays, 30);
    assert.equal(leap.items[0].current, 200); assert.equal(leap.items[0].previous, 100); assert.equal(leap.items[0].growth, 100);
    const jan = await trends.keywords({ categoryPath, lunarMonth: "2026-01", minValue: "150", growthFilter: "90", exploding: "true" }, "lunar-user");
    assert.equal(jan.total, 2); assert.equal(jan.periods!.previousStart, "2026-01-19"); assert.equal(jan.periods!.previousEnd, "2026-02-16");
    assert.equal(jan.items[0].current, 200); assert.equal(jan.items[0].previous, 100); assert.equal(jan.items[0].growth, 100);
    assert.equal(jan.items[0].trend.find((t: { month: string; value: number | null }) => t.month === "2025-06-leap")!.value, 200);
    assert.equal(jan.items[0].peakDate, "2026-03-19"); assert.equal(jan.items[0].peakLunarDate, "2026年二月1日");
    const lunarExport = new ExcelJS.Workbook();
    await lunarExport.xlsx.load(Uint8Array.from(await trends.exportKeywords({ categoryPath, lunarMonth: "2026-01", minValue: "150", growthFilter: "90", exploding: "true", page: "2", pageSize: "1" }, "lunar-user")).buffer);
    const lunarSheet = lunarExport.getWorksheet("行业趋势")!;
    const lunarHeaders = lunarSheet.getRow(1).values; assert.ok(Array.isArray(lunarHeaders));
    const leapColumn = lunarHeaders.indexOf("农历2025-06-leap日均");
    assert.equal(lunarSheet.rowCount, 3); assert.ok(leapColumn > 0); assert.equal(lunarSheet.getRow(2).getCell(leapColumn).value, 200);
    assert.equal(lunarExport.getWorksheet("统计说明")!.getCell("B2").value, "2026-01");
    const partial = await trends.keywords({ categoryPath, lunarMonth: "2026-02", metric: "clicks" }, "lunar-user");
    assert.equal(partial.periods!.previousEnd, "2026-02-20"); assert.equal(partial.periods!.currentDays, 4);
    assert.equal(partial.items.find(i => i.keyword.endsWith("-rising"))!.growth, 150);
    assert.equal(partial.items.find(i => i.keyword.endsWith("-sparse"))!.state, "INSUFFICIENT");
    const solar = await trends.keywords({ categoryPath, month: "2026-02" }, "lunar-user");
    assert.ok(Math.abs(solar.items[0].current - (16 * 100 + 12 * 200) / 28) < 1e-8);
    const options = await trends.options(); assert.equal(options.defaultLunarMonth, "2026-01");
    assert.equal(options.lunarMonths.find(m => m.value === "2025-06-leap")!.label, "2025年闰六月");
    const detail = await trends.detail(jan.items[0].id, {});
    assert.equal(detail.calendar.find(c => c.date === "2026-02-17")!.lunarDate, "2026年正月1日");
    const opportunities = await trends.opportunities({ categoryPath, lunarMonth: "2026-01" }, "lunar-user");
    assert.equal(opportunities.heatmap.find(m => m.month === "2025-06-leap")!.growth, 100);
    assert.equal(opportunities.heatmap.find(m => m.month === "2026-02")!.growth, null);
    for (const q of [{ lunarMonth: "2026-01", month: "2026-02" }, { lunarMonth: "2026-13" }, { lunarMonth: "2026-06-leap" }, { lunarMonth: "2027-01" }]) await assert.rejects(trends.keywords(q, "lunar-user"));
    await assert.rejects(imports.writeFile(file.id, prefix, [{ ...rows[0], exposure: 999 }]));
    assert.equal((await trends.keywords({ categoryPath, lunarMonth: "2025-06-leap" }, "lunar-user")).items[0].growth, 100);
  } finally {
    await p.industryKeyword.deleteMany({ where: { categoryPath } }); await p.industryCategory.deleteMany({ where: { path: categoryPath } });
    await p.industryImportBatch.delete({ where: { id: batch.id } });
  }
});
test("PostgreSQL：月度/同期聚合、覆盖率、热力图、收藏隔离、映射修正、冲突回滚和重复入库", { skip: !prisma }, async () => {
  const p = prisma!, prefix = `industry-${randomUUID()}`, categoryPath = `${prefix} / 二级/名称`;
  const batch = await p.industryImportBatch.create({ data: { userId: prefix.slice(0, 24) } });
  const file = await p.industryImportFile.create({ data: { batchId: batch.id, name: "fixture.xlsx", path: "unused", hash: "fixture" } });
  const imports = new IndustryImportService(p as never), trends = new IndustryTrendsService(p as never);
  const rows: IndustryRow[] = [];
  for (let d = new Date("2026-10-01"); d <= new Date("2026-12-08"); d = new Date(+d + 86400000)) {
    const date = d.toISOString().slice(0, 10);
    for (const name of ["rising", "zero", "missing", "sparse"]) {
      if (name === "sparse" && date >= "2026-12-04") continue;
      const value = name === "missing" && date < "2026-12-01" ? null : name === "zero" && date < "2026-12-01" ? 0 : date < "2026-11-01" ? 50 : date < "2026-12-01" ? 100 : 200;
      rows.push({ keyword: `${prefix}-${name}`, categoryPath, date, row: rows.length + 2, exposure: value, clicks: value === null ? null : value / 2, clickRate: .1, conversionRate: 1.5, competition: 5, bid: .3 });
    }
  }
  try {
    await imports.writeFile(file.id, "fixture", rows); await imports.writeFile(file.id, "fixture", rows);
    assert.equal(await p.industryDaily.count({ where: { keyword: { categoryPath } } }), rows.length);
    const dec = await trends.keywords({ month: "2026-12", categoryPath, sort: "growth" }, "user-a");
    assert.equal(dec.periods!.previousEnd, "2026-11-08"); assert.equal(dec.total, 4);
    const rising = dec.items.find(i => i.keyword.endsWith("-rising"))!, zero = dec.items.find(i => i.keyword.endsWith("-zero"))!;
    assert.equal(rising.growth, 100); assert.equal(rising.current, 200); assert.equal(rising.exploding, true); assert.equal(zero.state, "FROM_ZERO");
    assert.equal(dec.items.find(i => i.keyword.endsWith("-missing"))!.state, "INSUFFICIENT"); assert.equal(dec.items.find(i => i.keyword.endsWith("-sparse"))!.state, "INSUFFICIENT");
    const custom = await trends.keywords({ categoryPath, startDate: "2026-12-01", endDate: "2026-12-08", metric: "clicks" }, "user-a"); assert.equal(custom.items.find(i => i.id === rising.id)!.current, 100);
    assert.equal((await trends.keywords({ categoryPath, month: "2026-12", exploding: "true" }, "user-a")).total, 1);
    await trends.favorite(rising.id, "user-a", true); assert.equal((await trends.keywords({ categoryPath, favorites: "true", month: "2026-12" }, "user-a")).total, 1);
    assert.equal((await trends.keywords({ categoryPath, favorites: "true", month: "2026-12" }, "user-b")).total, 0);
    const exported = new ExcelJS.Workbook();
    await exported.xlsx.load(Uint8Array.from(await trends.exportKeywords({ categoryPath, month: "2026-12", sort: "growth", page: "2", pageSize: "1" }, "user-a")).buffer);
    const exportedSheet = exported.getWorksheet("行业趋势")!;
    const column = (header: string) => {
      const values = exportedSheet.getRow(1).values;
      assert.ok(Array.isArray(values));
      const index = values.indexOf(header); assert.ok(index > 0, header); return index;
    };
    assert.equal(exportedSheet.rowCount, 5, "导出包含全部匹配结果，不受当前页码和每页条数限制");
    assert.deepEqual(exportedSheet.getRows(2, 4)!.map(row => row.getCell(column("关键词")).value), dec.items.map(item => item.keyword));
    const exportedRising = exportedSheet.getRows(2, 4)!.find(row => row.getCell(column("关键词")).value === rising.keyword)!;
    assert.equal(exportedRising.getCell(column("增长率")).value, 1);
    assert.equal(exportedRising.getCell(column("增长率")).numFmt, "0.0%");
    assert.equal(exportedRising.getCell(column("点击转化率（日均）")).value, 1.5);
    assert.equal(exportedRising.getCell(column("当期覆盖率")).value, 1);
    assert.equal(exportedRising.getCell(column("我的收藏")).value, "是");
    const exportedZero = exportedSheet.getRows(2, 4)!.find(row => row.getCell(column("关键词")).value === zero.keyword)!;
    assert.equal(exportedZero.getCell(column("对比期日均")).value, 0);
    assert.equal(exportedZero.getCell(column("增长率")).value, null);
    assert.equal(exportedZero.getCell(column("增长状态")).value, "从零增长");
    assert.equal(exportedZero.getCell(column("新历2026-11日均")).value, 0);
    assert.equal(exported.getWorksheet("统计说明")!.getCell("B4").value, "2026-11-01～2026-11-08");
    for (const [user, expectedRows] of [["user-a", 2], ["user-b", 1]] as const) {
      const favoritesExport = new ExcelJS.Workbook();
      await favoritesExport.xlsx.load(Uint8Array.from(await trends.exportKeywords({ categoryPath, favorites: "true", month: "2026-12" }, user)).buffer);
      assert.equal(favoritesExport.getWorksheet("行业趋势")!.rowCount, expectedRows, "导出遵守收藏筛选和用户隔离");
    }
    const opp = await trends.opportunities({ categoryPath, month: "2026-11" }, "user-a");
    assert.equal(opp.categories.length, 1); assert.equal(opp.categories[0].medianGrowth, 100); assert.equal(opp.heatmap.find(i => i.month === "2026-12")!.growth, null);
    await trends.mapCategory({ path: categoryPath, level1: prefix, level2: "修正二级", level3: "三级" });
    assert.equal((await trends.keywords({ level1: prefix, level3: "三级", month: "2026-12" }, "user-a")).total, 4);
    await assert.rejects(imports.writeFile(file.id, "fixture", [{ ...rows[0], exposure: 999 }, { ...rows[0], date: "2026-12-09" }]), /冲突/);
    assert.equal(await p.industryDaily.count({ where: { keyword: { categoryPath }, date: new Date("2026-12-09") } }), 0);
  } finally {
    await p.industryFavorite.deleteMany({ where: { userId: "user-a", keyword: { categoryPath } } });
    await p.industryKeyword.deleteMany({ where: { categoryPath } }); await p.industryCategory.deleteMany({ where: { path: categoryPath } });
    await p.industryImportBatch.delete({ where: { id: batch.id } });
  }
});

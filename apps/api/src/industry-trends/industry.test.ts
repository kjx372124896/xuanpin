import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";
import { IndustryRow, comparisonPeriods, growth, parseIndustryNumber, resolveIndustryCategory } from "./industry.helpers";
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

const url = process.env.SELECTION_TEST_DATABASE_URL;
if (url) { const u = new URL(url); if (!["localhost", "127.0.0.1"].includes(u.hostname) || !/\/(selection_review|selection_test)$/.test(u.pathname)) throw new Error("需要独立的本地测试数据库"); }
const prisma = url ? new PrismaClient({ datasourceUrl: url }) : null;
after(async () => { await prisma?.$disconnect(); });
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

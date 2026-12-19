import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCategoryName, parseMetric, parseWeekPeriod } from "./metric-parser";
import { detectBoardType, normalizeHeader, parseImportWorkbook } from "./import-parser";

test("根据专属表头自动识别两种榜单，并严格区分关键词字段", () => {
  assert.equal(detectBoardType(["商品ID", "加购人数", "关键词"]), "NEW_PRODUCT_TRAFFIC");
  assert.equal(detectBoardType(["商品ID", "商品关键词", "关键词"]), "TRANSACTION_GROWTH");
  assert.equal(normalizeHeader(" 商品关键词\r\n"), "商品关键词");
  assert.throws(() => detectBoardType(["加购人数", "商品关键词"]), /同时包含/);
  assert.throws(() => detectBoardType(["商品ID", "关键词"]), /未找到/);
});

async function parseWorkbook(headers: string[], specialValue: string) {
  const directory = await mkdtemp(join(tmpdir(), "selection-board-parser-"));
  const filePath = join(directory, "sample.xlsx");
  try {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("合并数据");
    sheet.addRow(headers);
    const values: ExcelJS.CellValue[] = [
      "市场", "商品排行", "商品", "周", "2026-11-02 至 2026-11-08", "厨房用品",
      "2026-11-09 12:00:00", 1, "上升", "厨房用品 / 厨房置物架 / 调料架/刀架", "测试商品",
      "1070000000000", "https://item.taobao.com/item.htm?id=1070000000000", "测试店铺",
      "天猫", "100~200", "10~20", specialValue, "https://img.example.com/item.jpg",
    ];
    sheet.addRow(values);
    await workbook.xlsx.writeFile(filePath);
    return await parseImportWorkbook(filePath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("新品流量文件解析后保存加购人数，商品关键词保持为空", async () => {
  const base = ["栏目", "菜单", "数据点", "维度", "日期范围", "关键词", "导出时间", "行业排名", "趋势", "类目名称", "商品名称", "商品ID", "商品链接", "店铺名称", "店铺类型", "访客数", "支付买家数", "商品图片链接"];
  const headers = [...base.slice(0, 17), "加购人数", base[17]];
  const result = await parseWorkbook(headers, "8");
  assert.equal(result.boardType, "NEW_PRODUCT_TRAFFIC");
  assert.equal(result.rows[0].cart.raw, "8");
  assert.equal(result.rows[0].productKeyword, null);
  assert.equal(result.rows[0].categoryLevel1, "厨房用品");
  assert.equal(result.rows[0].categoryLevel2, "厨房置物架");
  assert.equal(result.rows[0].categoryLevel3, "调料架/刀架");
});

test("交易增速文件解析后保存商品关键词，加购人数保持为空", async () => {
  const base = ["栏目", "菜单", "数据点", "维度", "日期范围", "关键词", "导出时间", "行业排名", "趋势", "类目名称", "商品名称", "商品ID", "商品链接", "店铺名称", "店铺类型", "访客数", "支付买家数", "商品图片链接"];
  const headers = [...base.slice(0, 17), "商品关键词", base[17]];
  const result = await parseWorkbook(headers, "调料架 厨房收纳");
  assert.equal(result.boardType, "TRANSACTION_GROWTH");
  assert.equal(result.rows[0].cart.raw, null);
  assert.equal(result.rows[0].productKeyword, "调料架 厨房收纳");
  assert.equal(result.rows[0].categoryLevel3, "调料架/刀架");
});

test("商品榜单校验维度和连续7天日期范围，逐行保留合规周数据", async () => {
  const directory = await mkdtemp(join(tmpdir(), "selection-weekly-board-"));
  try {
    for (const boardField of ["加购人数", "商品关键词"]) {
      const filePath = join(directory, `${boardField}.xlsx`);
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("合并数据");
      sheet.addRow(["维度", "日期范围", "类目名称", "商品名称", "商品ID", "访客数", "支付买家数", boardField]);
      const periods = [
        ["周", "2026-12-28 至 2027-01-03"],
        ["日", "2026-12-28 至 2026-12-28"],
        ["月", "2026-12-01 至 2026-12-31"],
        ["自定义", "2026-12-28 至 2027-01-03"],
        ["", "2026-12-28 至 2027-01-03"],
        ["周", "2026-12-28 至 2027-01-02"],
        ["周", "2026-12-28 至 2027-01-10"],
      ];
      periods.forEach(([dimension, dates], index) => {
        sheet.addRow([dimension, dates, "厨房用品", "测试商品", String(100 + index), "100", "10", "8"]);
      });
      await workbook.xlsx.writeFile(filePath);
      const result = await parseImportWorkbook(filePath);
      assert.equal(result.rowCount, periods.length);
      assert.deepEqual(result.rows.map((row) => row.productId), ["100"]);
      assert.deepEqual(result.errors.map((error) => error.row), [3, 4, 5, 6, 7, 8]);
      for (const error of result.errors.slice(0, 4)) assert.match(error.message, /仅允许周维度/);
      for (const error of result.errors.slice(4)) assert.match(error.message, /连续 7 天/);

      sheet.spliceColumns(1, 1);
      await workbook.xlsx.writeFile(filePath);
      const dimensionless = await parseImportWorkbook(filePath);
      assert.deepEqual(dimensionless.rows.map((row) => row.productId), ["100", "103", "104"]);
      assert.ok(dimensionless.errors.every((error) => /连续 7 天/.test(error.message)));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("解析精确值与常见区间", () => {
  assert.deepEqual(parseMetric("0").min, 0);
  assert.equal(parseMetric("6").max, 6);
  assert.equal(parseMetric("10 ~ 50").median, 30);
  assert.equal(parseMetric("1万 ~ 2.5万").min, 10000);
  assert.equal(parseMetric("1万 ~ 2.5万").max, 25000);
  assert.equal(parseMetric("2,500～5,000").median, 3750);
  assert.equal(parseMetric("2500-5000").median, 3750);
});

test("异常区间不伪装成零", () => {
  assert.equal(parseMetric("无法识别").valid, false);
  assert.equal(parseMetric("50 ~ 10").valid, false);
  assert.equal(parseMetric("").min, null);
  assert.equal(parseMetric("").median, null);
  assert.deepEqual(parseMetric("{}"), { raw: null, min: null, max: null, median: null, valid: true });
});

test("类目仅按两侧有空格的斜杠拆成最多三级，保留名称内部斜杠", () => {
  assert.deepEqual(parseCategoryName("餐饮具 / 咖啡杯"), {
    raw: "餐饮具 / 咖啡杯", level1: "餐饮具", level2: "咖啡杯", level3: "无三级类目",
  });
  assert.deepEqual(parseCategoryName("餐饮具 / 杯子/水杯/水壶 / 奶杯/牛奶杯"), {
    raw: "餐饮具 / 杯子/水杯/水壶 / 奶杯/牛奶杯",
    level1: "餐饮具", level2: "杯子/水杯/水壶", level3: "奶杯/牛奶杯",
  });
  assert.deepEqual(parseCategoryName(" 家居用品/收纳/旅行收纳 "), {
    raw: "家居用品/收纳/旅行收纳", level1: "家居用品/收纳/旅行收纳",
    level2: "无二级类目", level3: "无三级类目",
  });
  assert.deepEqual(parseCategoryName("厨房用品"), {
    raw: "厨房用品", level1: "厨房用品", level2: "无二级类目", level3: "无三级类目",
  });
  assert.equal(parseCategoryName("餐饮具 / "), null);
  assert.equal(parseCategoryName(" / 咖啡杯"), null);
  assert.equal(parseCategoryName("一级 / 二级 / 三级 / 四级"), null);
  assert.equal(parseCategoryName("一级 /  / 三级"), null);
});

test("解析周周期", () => {
  const period = parseWeekPeriod("2026-08-31|2026-09-06");
  assert.equal(period?.start.toISOString(), "2026-08-31T00:00:00.000Z");
  assert.equal(period?.end.toISOString(), "2026-09-06T00:00:00.000Z");
  assert.equal(parseWeekPeriod("2026/08/31 - 2026/09/06")?.start.toISOString(), "2026-08-31T00:00:00.000Z");
  assert.equal(parseWeekPeriod("2026-08-31 ~ 2026-09-06")?.end.toISOString(), "2026-09-06T00:00:00.000Z");
  assert.equal(parseWeekPeriod("2026-02-31|2026-03-06"), null);
  assert.equal(parseWeekPeriod("2026-09-06|2026-08-31"), null);
});

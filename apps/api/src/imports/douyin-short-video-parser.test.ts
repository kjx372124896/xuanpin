import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { douyinHistoryUpsertQuery } from "./douyin-import-utils";
import {
  parseDouyinCategoryPath,
  parseDouyinMetric,
  parseDouyinWeekPeriod,
  parseDouyinShortVideoWorkbook,
} from "./douyin-short-video-parser";

test("解析抖音成交金额货币区间并保留原始值", () => {
  const parsed = parseDouyinMetric("¥100万-¥250万", true);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.raw, "¥100万-¥250万");
  assert.equal(parsed.min, 1_000_000);
  assert.equal(parsed.max, 2_500_000);
  assert.equal(parsed.median, 1_750_000);
});

test("解析人数和订单区间", () => {
  const parsed = parseDouyinMetric("7500-1万");
  assert.equal(parsed.valid, true);
  assert.equal(parsed.min, 7500);
  assert.equal(parsed.max, 10000);
  assert.equal(parsed.median, 8750);
});

test("类目路径不限制层级", () => {
  assert.deepEqual(parseDouyinCategoryPath("一级 / 二级 / 三级 / 四级 / 五级"), ["一级", "二级", "三级", "四级", "五级"]);
  assert.equal(parseDouyinCategoryPath("一级 /  / 三级"), null);
});

test("解析抖音导出的完整时间范围", () => {
  const parsed = parseDouyinWeekPeriod("2026/11/16 00:00:00 - 2026/11/22 23:59:59");
  assert.equal(parsed?.start.toISOString(), "2026-11-16T00:00:00.000Z");
  assert.equal(parsed?.end.toISOString(), "2026-11-22T00:00:00.000Z");
  for (const value of ["2026/11/23 - 2026/11/23", "2026/11/01 - 2026/11/30", "2026/02/30 - 2026/03/08"]) {
    assert.equal(parseDouyinWeekPeriod(value), null);
  }
});

test("错误榜单、不安全的数值ID和超长字段按行报错，公式指标按缓存值读取", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "douyin-validation-"));
  try {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("短视频榜");
    sheet.addRow(["统计日期", "榜单", "行业类目", "品牌类型", "价格带筛选", "商品名筛选", "排名", "排名变化", "商品ID", "商品名称", "商品价格带", "商品链接", "商品图片", "店铺ID", "店铺名称", "成交金额", "商品点击人数", "成交订单数"]);
    const row = ["2026/11/16 - 2026/11/22", "短视频榜", "家居 / 被子", "不限", "不限", "", 1, "", "3853412211825442931", "商品", "", "", "", "123", "店铺", "¥100万-¥250万", "100-200", "10-20"];
    sheet.addRow([...row.slice(0, 1), "直播榜", ...row.slice(2)]);
    sheet.addRow([...row.slice(0, 8), 3853412211825442931, ...row.slice(9)]);
    sheet.addRow([...row.slice(0, 14), "名".repeat(256), ...row.slice(15)]);
    sheet.addRow([...row.slice(0, 15), { formula: "100+200", result: 300 }, ...row.slice(16)]);
    const filePath = path.join(directory, "validation.xlsx");
    await workbook.xlsx.writeFile(filePath);
    const result = await parseDouyinShortVideoWorkbook(filePath);
    assert.equal(result.rowCount, 4);
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].dealAmount.median, 300);
    assert.match(result.errors[0].message, /短视频榜/);
    assert.match(result.errors[1].message, /安全精度/);
    assert.match(result.errors[2].message, /255/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("解析短视频榜Excel且完全忽略视频与达人字段", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "douyin-parser-"));
  const filePath = path.join(directory, "short-video.xlsx");
  try {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("短视频榜");
    const headers = [
      "统计日期", "榜单", "行业类目", "品牌类型", "价格带筛选", "商品名筛选", "排名", "排名变化",
      "商品ID", "商品名称", "商品价格带", "商品链接", "商品图片", "店铺ID", "店铺名称",
      "成交金额", "商品点击人数", "成交订单数", "带货视频数", "视频ID", "视频名称",
      "视频达人ID", "视频达人名称", "视频发布时间", "视频下载地址", "视频播放地址",
    ];
    sheet.addRow(headers);
    sheet.addRow([
      "2026/11/16 00:00:00 - 2026/11/22 23:59:59", "短视频榜", "智能家居 / 居家日用 / 床上用品 / 被子",
      "不限", "不限", "", 1, "上升35", "3853412211825442931", "冬被商品", "¥78-¥149",
      "https://example.com/product", "https://example.com/image.png", "25622988", "店铺名称",
      "¥100万-¥250万", "25万-50万", "1万-2.5万", "750-1000", "", "视频名1\n视频名2",
      "达人ID1", "达人名1", "2026-11-17 00:50:40", "", "",
    ]);
    await workbook.xlsx.writeFile(filePath);
    const result = await parseDouyinShortVideoWorkbook(filePath);
    assert.equal(result.rowCount, 1);
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].categoryPath.length, 4);
    assert.equal(result.rows[0].dealAmount.median, 1_750_000);
    assert.equal(result.rows[0].clickPeople.min, 250_000);
    assert.equal(result.rows[0].orderCount.max, 25_000);
    assert.equal(result.rows[0].rank, 1);
    assert.equal(result.rows[0].productId, "3853412211825442931");
    assert.equal("videoName" in result.rows[0], false);
    assert.equal("creatorName" in result.rows[0], false);
    const query = douyinHistoryUpsertQuery([{ row: result.rows[0], scopeId: "scope", categoryId: "category", fileId: "file", fileName: "短视频榜.xlsx" }]);
    const [record] = JSON.parse(String(query.values[0]));
    assert.equal(record["商品ID"], result.rows[0].productId);
    assert.equal(record["成交金额中值"], 1_750_000);
    assert.equal(record["来源文件名"], "短视频榜.xlsx");
    assert.ok(record["历史记录ID"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

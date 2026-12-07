import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseWorkbookFile } from "./workbook-worker";

test("本地高并发档位的解析池隔离并发文件结果，解析失败后仍能继续处理", async () => {
  const previous = process.env.PERFORMANCE_PROFILE;
  process.env.PERFORMANCE_PROFILE = "local-server-high";
  const directory = await mkdtemp(path.join(tmpdir(), "selection-worker-pool-"));
  try {
    const files = await Promise.all(Array.from({ length: 6 }, async (_, index) => {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("合并数据");
      sheet.addRow(["栏目", "菜单", "数据点", "维度", "日期范围", "关键词", "导出时间", "行业排名", "趋势", "类目名称", "商品名称", "商品ID", "商品链接", "店铺名称", "店铺类型", "访客数", "支付买家数", "加购人数", "商品图片链接"]);
      sheet.addRow(["市场", "商品排行", "商品", "周", "2026-11-02 至 2026-11-08", "厨房用品", "2026-11-09 12:00:00", 1, "上升", "厨房用品", `商品${index}`, `107000000000${index}`, "https://example.com", "店铺", "天猫", "100~200", "10~20", "8", ""]);
      const file = path.join(directory, `${index}.xlsx`);
      await workbook.xlsx.writeFile(file);
      return file;
    }));
    const results = await Promise.all(files.map((file) => parseWorkbookFile(file, "product")));
    results.forEach((result, index) => {
      assert.equal(result.errors.length, 0);
      assert.equal(result.rows[0].productId, `107000000000${index}`);
    });
    const [failed, successful] = await Promise.allSettled([
      parseWorkbookFile(path.join(directory, "missing.xlsx"), "product"),
      parseWorkbookFile(files[1], "product"),
    ]);
    assert.equal(failed.status, "rejected");
    assert.equal(successful.status, "fulfilled");
    const recovered = await parseWorkbookFile(files[0], "product");
    assert.equal(recovered.rows[0].productId, "1070000000000");
  } finally {
    if (previous === undefined) delete process.env.PERFORMANCE_PROFILE;
    else process.env.PERFORMANCE_PROFILE = previous;
    await rm(directory, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { ImportsService } from "./imports.service";
import type { ParsedImportRow } from "./import-parser";

for (const productCount of [18_292, 32_768]) {
  test(`商品导入 ${productCount} 个商品时，所有统计刷新语句仅绑定一个商品ID集合`, async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "selection-import-bind-"));
    const storagePath = path.join(directory, "batch.preview.json");
    const productIds = Array.from({ length: productCount }, (_, index) => `bind-${index}`);
    const metric = { raw: "100", min: 100, max: 100, median: 100, valid: true };
    const rows: ParsedImportRow[] = productIds.map((productId, index) => ({
      productId, productName: productId, productUrl: null, shopName: null, shopType: null, imageUrl: null,
      boardType: index % 2 ? "TRANSACTION_GROWTH" : "NEW_PRODUCT_TRAFFIC",
      weekStart: new Date("2026-11-23"), weekEnd: new Date("2026-11-29"), rawPeriod: "2026-11-23~2026-11-29",
      categoryName: "参数测试 / 杯子", categoryLevel1: "参数测试", categoryLevel2: "杯子", categoryLevel3: "无三级类目",
      rank: 1, trend: null, visitor: metric, buyer: metric, cart: metric,
      productKeyword: null, exportTime: null, sourceName: null, sourceRowNumber: index + 2,
    }));
    const queries: Prisma.Sql[] = [];
    const batchUpdates: Array<Record<string, unknown>> = [];
    const fileUpdates: Array<Record<string, unknown>> = [];
    const service = new ImportsService({
      importBatch: {
        findUnique: async () => ({ id: "batch", status: "QUEUED", importKind: "PRODUCT_BOARD", files: [{
          id: "file", status: "PREVIEW", originalName: "batch.xlsx", storagePath, errorsJson: null, errorCount: 0,
        }] }),
        update: async ({ data }: { data: Record<string, unknown> }) => { batchUpdates.push(data); },
      },
      importFile: {
        update: async ({ data }: { data: Record<string, unknown> }) => { fileUpdates.push(data); },
        updateMany: async () => ({}),
      },
      product: { createMany: async ({ data }: { data: unknown[] }) => ({ count: data.length }) },
      category: { createMany: async () => ({ count: 2 }) },
      $queryRaw: async (query: Prisma.Sql) => JSON.parse(String(query.values[0])).map(() => ({ fileId: "file", inserted: true })),
      $executeRaw: async (query: Prisma.Sql) => { queries.push(query); return 0; },
      $transaction: async (operations: Promise<unknown>[]) => Promise.all(operations),
    } as never);
    try {
      await writeFile(storagePath, JSON.stringify({ version: 1, rows }));
      await (service as unknown as { processBatch(id: string): Promise<void> }).processBatch("batch");
      assert.equal(batchUpdates.at(-1)?.status, "COMPLETED", String(batchUpdates.at(-1)?.errorSummary));
      assert.equal(batchUpdates.at(-1)?.importedRows, productCount);
      assert.equal(fileUpdates.at(-1)?.importedCount, productCount);
      // Metadata, period streak delete/insert, board stats, and latest category.
      assert.equal(queries.length, 5);
      for (const query of queries.slice(1)) {
        assert.equal(query.values.filter((value) => value === JSON.stringify(productIds)).length, 1);
        assert.equal(query.values.length, query.text.includes('"商品周期连续上榜统计表"') ? 3 : 1);
        assert.ok(!query.text.includes(productIds[0]), "商品ID必须保留为绑定参数");
      }
    } finally {
      service.onModuleDestroy();
      const relative = path.relative(tmpdir(), directory);
      if (!relative.startsWith("..") && !path.isAbsolute(relative)) await rm(directory, { recursive: true, force: true });
    }
  });
}

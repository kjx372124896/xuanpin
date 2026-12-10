import assert from "node:assert/strict";
import test from "node:test";
import { CompetitorsService, shanghaiDate } from "./competitors.service";
import { CompetitorsController } from "./competitors.controller";
import { ROLES_KEY } from "../auth/auth.decorators";
import { DmpJobsService } from "../dmp/dmp-jobs.service";

test("只有管理员和超级管理员可以批量新增竞品", () => {
  assert.deepEqual(Reflect.getMetadata(ROLES_KEY, CompetitorsController.prototype.addMany), ["ADMIN", "SUPER_ADMIN"]);
});

test("竞品查询接口仅允许管理员和超级管理员访问", () => {
  assert.deepEqual(Reflect.getMetadata(ROLES_KEY, CompetitorsController.prototype.list), ["ADMIN", "SUPER_ADMIN"]);
});

test("competitor list sorts by added date descending with stable tie-breakers", async () => {
  let findManyArgs: any;
  const service = new CompetitorsService({
    competitorProduct: {
      count: async () => 0,
      findMany: async (args: any) => { findManyArgs = args; return []; },
    },
  } as never);

  await service.list({ page: "2", pageSize: "50" });

  assert.deepEqual(findManyArgs.orderBy, [
    { addedDate: "desc" },
    { createdAt: "desc" },
    { productId: "desc" },
  ]);
  assert.equal(findManyArgs.skip, 50);
  assert.equal(findManyArgs.take, 50);
});

test("竞品上架日期使用商品选品相同的商品ID计算规则", async () => {
  const service = new CompetitorsService({
    competitorProduct: {
      count: async () => 2,
      findMany: async () => [
        { productId: "1070000000000", addedDate: "2026-12-10" },
        { productId: "1070278550000", addedDate: "2026-12-10" },
      ],
    },
  } as never);
  const result = await service.list({});
  assert.deepEqual(result.items.map((item) => item.listingDate), ["2026-07-29", "2026-07-30"]);
});

const productId = "1072161563583";
const markdown = [
  "| 商品ID | 上期销售额 | 销售额 | 点击率 | 转化率 | 加购率 | 加购成本 | 投产比 | 件单价 | 花费 | CPC |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  `| ${productId} | 5万-6万 | 6万-7万 | 2%-3% | 3%-4% | 8%-9% | 12-15 | 3-4 | 45-50 | 800-1000 | 0.8-1 |`,
].join("\n");

test("加入和数据日期按中国日期计算", () => {
  assert.equal(shanghaiDate(new Date("2026-12-09T15:59:59Z")), "2026-12-09");
  assert.equal(shanghaiDate(new Date("2026-12-09T16:00:00Z")), "2026-12-10");
});

test("重复商品ID只提示，不覆盖原竞品记录", async () => {
  const writes: any[] = [];
  const service = new CompetitorsService({
    competitorProduct: {
      findMany: async () => [{ productId }],
      createMany: async (args: any) => { writes.push(args); return { count: args.data.length }; },
    },
  } as never);
  const result = await service.addMany([productId, productId, "1072161563584"]);
  assert.equal(result.createdCount, 1);
  assert.deepEqual(result.existingIds, [productId]);
  assert.deepEqual(result.duplicateInputIds, [productId]);
  assert.deepEqual(writes[0].data.map((row: any) => row.productId), ["1072161563584"]);
});

test("DMP 指标只写竞品表并记录数据日期", async () => {
  const writes: any[] = [];
  const service = new CompetitorsService({
    competitorProduct: {
      findMany: async () => [{ productId }],
      update: (args: any) => { writes.push(args); return Promise.resolve({}); },
    },
    $transaction: async (operations: Promise<unknown>[]) => Promise.all(operations),
  } as never);
  const result = await service.importAiMetrics([productId], markdown);
  assert.equal(result.savedCount, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].where.productId, productId);
  assert.equal(writes[0].data.aiSales, "6万-7万");
  assert.match(writes[0].data.dataDate, /^\d{4}-\d{2}-\d{2}$/);
});

test("竞品 DMP 任务查竞品表，导入结果只调用竞品保存逻辑", async () => {
  let createdTask: any;
  let imported = 0;
  const task = { id: "task-1", createdById: "admin", target: "COMPETITOR", status: "QUEUED", productIdsJson: JSON.stringify([productId]), createdAt: new Date(), updatedAt: new Date(), batches: [] };
  const batch = { id: "batch-1", taskId: task.id, task, productIdsJson: task.productIdsJson };
  const prisma = {
    product: { findMany: () => { throw new Error("商品主表不应被查询"); } },
    competitorProduct: { findMany: async () => [{ productId }] },
    dmpCollectionTask: {
      create: async ({ data }: any) => { createdTask = data; return task; },
      findUnique: async () => task,
      update: async () => task,
    },
    dmpCollectionBatch: {
      update: async () => ({}),
      findMany: async () => [{ status: "COMPLETED", savedProducts: 1 }],
    },
  };
  const jobs = new DmpJobsService(prisma as never, { getStatus: async () => ({ configured: true, lastStatus: "VALID" }) } as never, {} as never,
    { importAiMetrics: () => { throw new Error("商品主表不应被更新"); } } as never,
    { importAiMetrics: async () => { imported++; return { savedCount: 1 }; } } as never);
  try {
    await jobs.createTask("admin", [productId], "COMPETITOR");
    assert.equal(createdTask.target, "COMPETITOR");
    await (jobs as any).importBatchResult(batch, markdown);
    assert.equal(imported, 1);
  } finally { jobs.onModuleDestroy(); }
});

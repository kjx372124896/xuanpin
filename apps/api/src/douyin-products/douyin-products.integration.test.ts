import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { ImportKind, PrismaClient } from "@prisma/client";
import { ImportsService } from "../imports/imports.service";
import { DouyinProductsService } from "./douyin-products.service";

const databaseUrl = process.env.SELECTION_TEST_DATABASE_URL;
if (databaseUrl) {
  const url = new URL(databaseUrl);
  if (!["127.0.0.1", "localhost"].includes(url.hostname) || !/^\/(selection_review|selection_test)$/.test(url.pathname)) {
    throw new Error("抖音集成测试仅允许连接本机独立的 selection_review / selection_test 数据库。");
  }
}
const prisma = databaseUrl ? new PrismaClient({ datasourceUrl: databaseUrl }) : null;
after(async () => { await prisma?.$disconnect(); });

test("PostgreSQL：抖音关键词按账号和平台隔离，分页、组合筛选、收藏与清空恢复一致", { skip: !prisma }, async () => {
  const db = prisma!;
  const prefix = `dy-filter-${randomBytes(6).toString("hex")}`;
  const ids = Array.from({ length: 14 }, (_, index) => `${prefix}-${String(index).padStart(2, "0")}`);
  const users: string[] = [];
  let categoryId: string | undefined;
  let scopeId: string | undefined;
  try {
    for (const suffix of ["a", "b"]) {
      const user = await db.user.create({ data: { username: `${prefix}-${suffix}`, name: `${prefix}-${suffix}`, passwordHash: "unused", productFilterKeywords: ["淘宝"] } });
      users.push(user.id);
    }
    const category = await db.douyinCategory.create({ data: {
      name: prefix, fullPath: prefix, depth: 1, pathKey: createHash("sha256").update(prefix).digest("hex"),
    } });
    categoryId = category.id;
    const scope = await db.douyinBoardScope.create({ data: {
      categoryId, categoryPath: prefix, scopeKey: createHash("sha256").update(`${prefix}-scope`).digest("hex"),
    } });
    scopeId = scope.id;
    const weekStart = new Date("2026-11-23");
    const weekEnd = new Date("2026-11-29");
    for (const [index, productId] of ids.entries()) {
      await db.douyinProduct.create({ data: {
        productId,
        productName: index < 11 ? `${prefix} 手机壳${index}` : index === 11 ? `${prefix} ABC 50%_\\` : index === 12 ? `${prefix} ABC 500xyz` : `${prefix} 普通商品`,
        shopName: prefix,
        stats: { create: { latestCategoryId: categoryId, latestWeekStart: weekStart, latestWeekEnd: weekEnd, latestRank: index + 1, latestOrderCountMedian: 100 } },
        histories: { create: { categoryId, scopeId, weekStart, weekEnd } },
        favorites: { create: users.map((userId) => ({ userId })) },
      } });
    }
    const service = new DouyinProductsService(db as never);
    const query = { userId: users[0], keyword: prefix, pageSize: 10 };
    assert.equal((await service.list({ ...query, blockedOnly: true })).total, 0);
    await service.saveFilterKeywords(users[0], ["手机壳", "50%_\\"]);
    assert.deepEqual(await service.filterKeywords(users[0]), { keywords: ["手机壳", "50%_\\"] });
    const visible = await service.list(query);
    assert.deepEqual(visible.items.map((item) => item.productId), ids.slice(12));
    assert.equal(visible.total, 2);
    const blocked = await service.list({ ...query, blockedOnly: true });
    assert.equal(blocked.total, 12);
    assert.deepEqual(blocked.items.map((item) => item.productId), ids.slice(0, 10));
    const next = await service.list({ ...query, blockedOnly: true, page: 2, cursor: blocked.nextCursor! });
    assert.deepEqual(next.items.map((item) => item.productId), ids.slice(10, 12));
    assert.equal(next.hasNextPage, false);
    const combined = await service.list({ ...query, blockedOnly: true, favoritesOnly: true,
      categoryPaths: [prefix], periodStarts: ["2026-11-23"], orderCountMin: 100, orderCountMax: 100 });
    assert.equal(combined.total, 12);
    assert.equal((await service.list({ ...query, userId: users[1] })).total, 14);
    await service.saveFilterKeywords(users[1], ["普通"]);
    assert.equal((await service.list({ ...query, userId: users[1] })).total, 13);
    const team = await service.teamFavorites({ ...query, memberKeyword: `${prefix}-b` });
    assert.equal(team.total, 2, "成员收藏使用查看人的规则，不使用成员自己的规则");
    assert.deepEqual(team.items.map((item) => item.productId), ids.slice(12));
    assert.equal((await service.teamFavorites({ ...query, blockedOnly: true })).total, 12);
    assert.deepEqual((await db.user.findUniqueOrThrow({ where: { id: users[0] } })).productFilterKeywords, ["淘宝"]);
    await service.saveFilterKeywords(users[0], ["手机壳", "abc"]);
    assert.equal((await service.list({ ...query, blockedOnly: true })).total, 13);
    await service.saveFilterKeywords(users[0], []);
    assert.equal((await service.list(query)).total, 14);
    assert.equal((await service.list({ ...query, blockedOnly: true })).total, 0);
  } finally {
    await db.douyinProduct.deleteMany({ where: { productId: { in: ids } } });
    if (scopeId) await db.douyinBoardScope.deleteMany({ where: { id: scopeId } });
    if (categoryId) await db.douyinCategory.deleteMany({ where: { id: categoryId } });
    await db.user.deleteMany({ where: { id: { in: users } } });
  }
});

test("PostgreSQL：抖音Excel预览归并、确认入库、补导及同周更新、筛选分页和收藏完整流程", { skip: !prisma }, async () => {
  const db = prisma!;
  const prefix = `dy-${randomBytes(6).toString("hex")}`;
  const directory = await mkdtemp(path.join(tmpdir(), "douyin-integration-"));
  const imports = new ImportsService(db as never);
  const products = new DouyinProductsService(db as never);
  const ids = Array.from({ length: 13 }, (_, index) => `${prefix}-${index.toString().padStart(2, "0")}`);
  const batches: string[] = [];
  const users: string[] = [];
  const category = `${prefix} / 家居,日用 / 床品 / 被子`;
  const headers = ["统计日期", "榜单", "行业类目", "品牌类型", "价格带筛选", "商品名筛选", "排名", "排名变化", "商品ID", "商品名称", "商品价格带", "商品链接", "商品图片", "店铺ID", "店铺名称", "成交金额", "商品点击人数", "成交订单数"];
  type Row = { id: string; name?: string; period?: string; category?: string; amount?: string; orders?: string; rank?: number };
  const file = async (name: string, rows: Row[]) => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("短视频榜");
    sheet.addRow(headers);
    for (const row of rows) sheet.addRow([
      row.period ?? "2026/11/23 - 2026/11/29", "短视频榜", row.category ?? category,
      "不限", "不限", "", row.rank ?? 1, "上升2", row.id, row.name ?? `${prefix} 最新商品`,
      "¥20-¥50", "https://example.com/product", "https://example.com/image.png", "123", `${prefix} 店铺`,
      row.amount ?? "¥100万-¥250万", "25万-50万", row.orders ?? "1万-2.5万",
    ]);
    const filePath = path.join(directory, name);
    await workbook.xlsx.writeFile(filePath);
    return { path: filePath, originalname: name, size: (await stat(filePath)).size } as Express.Multer.File;
  };
  const preview = async (files: Express.Multer.File[]) => {
    const result = await imports.createPreview(files, users[0], ImportKind.DOUYIN_SHORT_VIDEO_BOARD);
    batches.push(result.batchId);
    return result as any;
  };
  const processBatch = async (batchId: string) => {
    await imports.confirm(batchId);
    await (imports as unknown as { processBatch(id: string): Promise<void> }).processBatch(batchId);
    const saved = await db.importBatch.findUniqueOrThrow({ where: { id: batchId }, include: { files: true } });
    assert.equal(saved.status, "COMPLETED", saved.errorSummary ?? "");
    return saved;
  };
  try {
    for (let index = 0; index < 3; index++) {
      const user = await db.user.create({ data: { username: `${prefix}-${index}`, name: `成员${index}`, passwordHash: "unused", accountStatus: index === 2 ? "DISABLED" : "ACTIVE" } });
      users.push(user.id);
    }
    // The same external product ID can exist on both platforms without sharing data or favorites.
    await db.product.create({ data: { productId: ids[0], productName: "淘宝商品" } });
    const first = await file("首批.xlsx", [
      ...ids.map((id, index) => ({ id, rank: index + 1 })),
      { id: ids[0], amount: "¥200万-¥300万" },
      { id: `${prefix}-invalid`, orders: "错误数值" },
    ]);
    const initial = await preview([first]);
    assert.equal(initial.validRows, 13);
    assert.equal(initial.duplicateRows, 1);
    assert.equal(initial.errorRows, 1);
    assert.equal(initial.previewRows[0].dealAmount.median, 2_500_000);
    const saved = await processBatch(initial.batchId);
    assert.equal(saved.newProducts, 13);
    assert.equal(saved.createdHistories, 13);
    assert.equal(saved.errorRows, 1);
    assert.equal(saved.files[0].importedCount, 13);
    assert.equal(JSON.parse(saved.files[0].errorsJson!).duplicateRows, 1);
    assert.equal(await db.douyinProduct.count({ where: { productId: `${prefix}-invalid` } }), 0);
    const repeated = await preview([first]);
    assert.equal(repeated.validRows, 0);
    assert.equal(repeated.duplicateFiles, 1);

    const update = await preview([await file("同周更新.xlsx", [{ id: ids[0], name: `${prefix} 更新商品`, orders: "2万-3万" }])]);
    const updated = await processBatch(update.batchId);
    assert.equal(updated.createdHistories, 0);
    assert.equal(updated.updatedHistories, 1);
    assert.equal(updated.newProducts, 0);
    const old = await preview([await file("补导旧周.xlsx", [{ id: ids[0], name: `${prefix} 旧商品`, period: "2026/11/16 - 2026/11/22" }])]);
    await processBatch(old.batchId);
    assert.equal((await db.douyinProduct.findUniqueOrThrow({ where: { productId: ids[0] } })).productName, `${prefix} 更新商品`);
    // Same-week broader scopes must not replace the deeper scope's product information or metrics.
    const broad = await preview([await file("父类目.xlsx", [{ id: ids[0], name: `${prefix} 父级商品`, category: prefix, orders: "1" }])]);
    await processBatch(broad.batchId);
    assert.equal(await db.douyinProductHistory.count({ where: { productId: ids[0] } }), 3);

    const query = { keyword: prefix, userId: users[0], pageSize: 10 };
    const page1 = await products.list(query);
    assert.equal(page1.total, 13);
    assert.equal(page1.items.length, 10);
    assert.ok(page1.nextCursor);
    const page2 = await products.list({ ...query, page: 2, cursor: page1.nextCursor! });
    assert.equal(page2.items.length, 3);
    assert.equal(page2.hasNextPage, false);
    assert.equal(new Set([...page1.items, ...page2.items].map((item) => item.productId)).size, 13);
    await assert.rejects(products.list({ ...query, page: 2 }), /游标/);
    const one = await products.list({ ...query, orderCountMin: 20_000, orderCountMax: 30_000 });
    assert.equal(one.total, 1);
    assert.equal(one.items[0].productName, `${prefix} 更新商品`);
    assert.equal(one.items[0].orderCount.median, 25_000);
    assert.equal(one.items[0].latestCategoryPath, category);
    assert.equal(one.items[0].historyWeekCount, 2);
    assert.equal(one.items[0].dealAmountTrend.length, 2, "同周不同范围只选择最深类目的一条趋势");
    assert.equal((await products.list({ ...query, categoryPaths: [`${prefix} / 家居,日用`] })).total, 13);
    assert.equal((await products.list({ ...query, periodStarts: ["2026-11-16"] })).total, 1);
    const tree = (await products.categories()).items.find((item) => item.value === prefix)!;
    assert.equal(tree.children[0].children[0].children[0].value, category);

    await products.favorite(users[0], ids[0]);
    await products.favorite(users[0], ids[0]);
    assert.equal((await products.list({ ...query, favoritesOnly: true })).total, 1);
    assert.equal((await products.list({ ...query, userId: users[1], favoritesOnly: true })).total, 0);
    const assignment = await products.assignFavorite(ids[0], [users[0], users[1], users[1]]);
    assert.equal(assignment.createdCount, 1);
    await assert.rejects(products.assignFavorite(ids[1], [users[0], users[2]]), /部分人员/);
    assert.equal(await db.douyinProductFavorite.count({ where: { productId: ids[1] } }), 0);
    const team = await products.teamFavorites({ ...query, memberKeyword: "成员1" });
    assert.equal(team.total, 1);
    assert.equal(team.items[0].favoriteCount, 2);
    assert.equal(team.items[0].isFavorited, true);
    await products.unfavorite(users[0], ids[0]);
    assert.equal((await products.list({ ...query, favoritesOnly: true })).total, 0);
    assert.equal(await db.productFavorite.count({ where: { productId: ids[0] } }), 0);
    assert.equal((await db.product.findUniqueOrThrow({ where: { productId: ids[0] } })).productName, "淘宝商品");
  } finally {
    imports.onModuleDestroy();
    await db.douyinProduct.deleteMany({ where: { productId: { in: ids } } });
    await db.product.deleteMany({ where: { productId: ids[0] } });
    await db.douyinBoardScope.deleteMany({ where: { categoryPath: { startsWith: prefix } } });
    await db.douyinCategory.deleteMany({ where: { fullPath: { startsWith: prefix } } });
    await db.importBatch.deleteMany({ where: { id: { in: batches } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await rm(directory, { recursive: true, force: true });
  }
});

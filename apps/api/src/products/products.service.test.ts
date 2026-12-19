import test from "node:test";
import assert from "node:assert/strict";
import { ProductsService } from "./products.service";

test("周期选项在数据库按榜单去重，只返回唯一周期", async () => {
  const queries: any[] = [];
  const service = new ProductsService({ $queryRaw: async (query: unknown) => {
    queries.push(query);
    return [{ weekStart: new Date("2026-11-23T00:00:00Z") }];
  } } as never);
  assert.deepEqual(await service.periods("TRANSACTION_GROWTH"), { periods: ["2026-11-23"] });
  assert.match(queries[0].sql, /SELECT DISTINCT/);
  assert.ok(queries[0].values.includes("TRANSACTION_GROWTH"));
});

test("仅关键词过滤的总数使用正向匹配统计，特殊字符参数化并复用缓存", async () => {
  for (const blockedOnly of [false, true]) {
    const queries: any[] = [];
    const service = new ProductsService({
      user: { findUnique: async () => ({ productFilterKeywords: ["50%_\\"] }) },
      productBoardStats: { findMany: async () => [], count: async () => { throw new Error("Unexpected wide join count"); } },
      $queryRaw: async (query: unknown) => { queries.push(query); return [{ total: 7n }]; },
    } as never);
    assert.equal((await service.list({ userId: "member", blockedOnly })).total, 7);
    assert.equal((await service.list({ userId: "member", blockedOnly })).total, 7);
    assert.equal(queries.length, 1);
    assert.ok(queries[0].values.includes("%50\\%\\_\\\\%"));
    assert.equal(queries[0].sql.includes("50%"), false);
    assert.equal(queries[0].sql.includes(" - ("), !blockedOnly);
  }
});
import { ProductsController } from "./products.controller";
import { ROLES_KEY } from "../auth/auth.decorators";
import { Reflector } from "@nestjs/core";
import { AuthGuard } from "../auth/auth.guard";
import { hashDeviceToken } from "../auth/device-binding.service";

test("分配收藏前校验全部人员，去重写入且已有收藏不重复创建", async () => {
  const writes: unknown[] = [];
  const scopes: unknown[] = [];
  const tx = {
    product: { findUnique: async () => ({ productId: "product-1" }) },
    user: { findMany: async (args: unknown) => { scopes.push(args); return [{ id: "a" }, { id: "b" }]; } },
    productFavorite: { createMany: async (args: unknown) => { writes.push(args); return { count: 1 }; } },
  };
  const service = new ProductsService({ $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never);
  assert.deepEqual(await service.assignFavorite("product-1", [" a ", "b", "a"]), {
    productId: "product-1", userIds: ["a", "b"], assignedCount: 2, createdCount: 1,
  });
  assert.deepEqual(scopes, [{ where: { id: { in: ["a", "b"] }, accountStatus: "ACTIVE", employmentStatus: "ACTIVE" }, select: { id: true } }]);
  assert.deepEqual(writes, [{ data: [{ userId: "a", productId: "product-1" }, { userId: "b", productId: "product-1" }], skipDuplicates: true }]);
  tx.user.findMany = async () => [{ id: "a" }];
  await assert.rejects(service.assignFavorite("product-1", ["a", "disabled"]), /部分人员不存在/);
  assert.equal(writes.length, 1, "存在失效人员时不能部分写入");
});

test("分配收藏拒绝空人员、非法输入及不存在的商品", async () => {
  let transactions = 0;
  const tx = { product: { findUnique: async () => null } };
  const service = new ProductsService({ $transaction: async (run: (client: typeof tx) => unknown) => { transactions += 1; return run(tx); } } as never);
  for (const value of [undefined, null, "a", [], [null], [123], [" "], ["a".repeat(101)], Array(1001).fill("a")]) {
    await assert.rejects(service.assignFavorite("missing", value), /请选择/);
  }
  assert.equal(transactions, 0);
  await assert.rejects(service.assignFavorite("missing", ["a"]), /没有找到这件商品/);
});

test("可分配人员仅返回在职启用账号的姓名、账号及部门", async () => {
  let scope: unknown;
  const people = [{ id: "a", name: "张三", username: "zhangsan", department: "选品" }];
  const service = new ProductsService({ user: { findMany: async (args: unknown) => { scope = args; return people; } } } as never);
  assert.deepEqual(await service.favoriteAssignees(), people);
  assert.deepEqual(scope, {
    where: { accountStatus: "ACTIVE", employmentStatus: "ACTIVE" },
    select: { id: true, name: true, username: true, department: true },
    orderBy: [{ name: "asc" }, { username: "asc" }],
  });
});

for (const handler of [ProductsController.prototype.favoriteAssignees, ProductsController.prototype.assignFavorite, ProductsController.prototype.teamFavorites]) {
  test(`${handler.name}：管理员与超级管理员可调用，普通员工被鉴权层拒绝`, async () => {
    assert.deepEqual(Reflect.getMetadata(ROLES_KEY, handler), ["ADMIN", "SUPER_ADMIN"]);
    for (const role of ["EMPLOYEE", "ADMIN", "SUPER_ADMIN"]) {
      const token = "a".repeat(64);
      const deviceTokenHash = hashDeviceToken(token);
      const guard = new AuthGuard(new Reflector(), {
        loginSession: { findUnique: async () => ({ expiresAt: new Date(Date.now() + 60_000), deviceTokenHash,
          user: { id: "actor", role, accountStatus: "ACTIVE", employmentStatus: "ACTIVE" } }) },
        userDeviceBinding: { findUnique: async () => ({ tokenHash: deviceTokenHash }) },
      } as never);
      const context = {
        getHandler: () => handler, getClass: () => ProductsController,
        switchToHttp: () => ({ getRequest: () => ({ cookies: { sid: "session", device_token: token } }) }),
      } as never;
      if (role === "EMPLOYEE") await assert.rejects(guard.canActivate(context), /没有权限/);
      else assert.equal(await guard.canActivate(context), true);
    }
  });
}

test("关键词保存按当前账号去空白、去重，支持删除和清空，并拒绝无效输入", async () => {
  let saved: unknown;
  const service = new ProductsService({ user: {
    update: async (args: unknown) => { saved = args; },
  } } as never);
  assert.deepEqual(await service.saveFilterKeywords("user-a", [" 手机壳 ", "", "ABC", "abc", "手机壳"]), { keywords: ["手机壳", "ABC"] });
  assert.deepEqual(saved, { where: { id: "user-a" }, data: { productFilterKeywords: ["手机壳", "ABC"] } });
  assert.deepEqual(await service.saveFilterKeywords("user-a", []), { keywords: [] });
  assert.deepEqual(saved, { where: { id: "user-a" }, data: { productFilterKeywords: [] } });
  const manyKeywords = Array.from({ length: 1000 }, (_, index) => `关键词${index}`);
  assert.deepEqual(await service.saveFilterKeywords("user-a", manyKeywords), { keywords: manyKeywords });
  assert.deepEqual(saved, { where: { id: "user-a" }, data: { productFilterKeywords: manyKeywords } });
  assert.deepEqual(await service.saveFilterKeywords("user-a", Array(201).fill(" 手机壳 ")), { keywords: ["手机壳"] });
  for (const input of [undefined, "手机壳", [123], ["a".repeat(101)]]) {
    await assert.rejects(service.saveFilterKeywords("user-a", input));
  }
});

for (const boardType of ["NEW_PRODUCT_TRAFFIC", "TRANSACTION_GROWTH"] as const) {
  for (const blockedOnly of [false, true]) {
    test(`${boardType}：${blockedOnly ? "屏蔽品" : "正常商品"}在分页和计数前应用当前账号规则，兼容搜索和收藏`, async () => {
      const calls: Array<{ where: any; take?: number }> = [];
      const userIds: string[] = [];
      const service = new ProductsService({
        user: { findUnique: async ({ where }: any) => { userIds.push(where.id); return { productFilterKeywords: ["手机壳", "50%_\\"] }; } },
        productBoardStats: {
          findMany: async (args: any) => { calls.push(args); return []; },
          count: async (args: any) => { calls.push(args); return 0; },
        },
      } as never);
      await service.list({ userId: "user-a", boardType, blockedOnly, keyword: "店铺", favoritesOnly: true });
      assert.deepEqual(userIds, ["user-a"]);
      assert.deepEqual(calls[0].where, calls[1].where);
      assert.equal(calls[0].where.boardType, boardType);
      assert.equal(calls[0].take, 21);
      const conditions = calls[0].where.product.AND;
      const matches = { OR: [
        { productName: { contains: "手机壳", mode: "insensitive" } },
        { productName: { contains: "50\\%\\_\\\\", mode: "insensitive" } },
      ] };
      assert.deepEqual(conditions[0], blockedOnly ? matches : { NOT: matches });
      assert.ok(conditions.some((item: any) => item.favorites?.some.userId === "user-a"));
      assert.ok(conditions.some((item: any) => item.OR?.some((match: any) => match.shopName?.contains === "店铺")));
    });
  }
}

test("未设置关键词时屏蔽品列表为空，成员收藏使用当前管理员的规则", async () => {
  let where: any;
  const service = new ProductsService({
    user: { findUnique: async ({ where: userWhere }: any) => {
      assert.equal(userWhere.id, "admin-a");
      return { productFilterKeywords: [] };
    } },
    productBoardStats: {
      findMany: async (args: any) => { where = args.where; return []; },
      count: async () => 0,
    },
  } as never);
  const result = await service.teamFavorites({ adminUserId: "admin-a", blockedOnly: true });
  assert.deepEqual(where.product.AND[1], { productId: { in: [] } });
  assert.equal(result.total, 0);
  assert.deepEqual(result.items, []);
});

test("类目选项按当前榜单和上级类目返回最近一条有数据的周期", async ({ mock }) => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-19T12:00:00Z") });
  const previous = { weekStart: "2026-11-30", weekEnd: "2026-12-06" };
  const latest = { weekStart: "2026-12-07", weekEnd: "2026-12-13" };
  const rows = [
    { categoryLevel1: "厨房用品", categoryLevel2: "厨房置物架", categoryLevel3: "调料架", period: previous },
    { categoryLevel1: "厨房用品", categoryLevel2: "调料收纳", categoryLevel3: "调料盒", period: latest },
    { categoryLevel1: "宠物用品", categoryLevel2: "厨房置物架", categoryLevel3: "调料架", period: latest },
  ].map(({ period, ...row }) => ({ ...row, period: [new Date(period.weekStart), new Date(period.weekEnd)] }));
  const queries: Array<{ values: unknown[] }> = [];
  const service = new ProductsService({ $queryRaw: async (query: { values: unknown[] }) => {
    queries.push(query);
    return rows;
  } } as never);
  const result = await service.categories(["厨房用品"], ["厨房置物架"], "TRANSACTION_GROWTH");

  assert.deepEqual(result.level1, ["厨房用品", "宠物用品"]);
  assert.deepEqual(result.level2, ["厨房置物架", "调料收纳"]);
  assert.deepEqual(result.level3, ["调料架"]);
  assert.deepEqual(result.latestPeriods, {
    level1: { 厨房用品: latest, 宠物用品: latest },
    level2: { 厨房置物架: previous, 调料收纳: latest },
    level3: { 调料架: previous },
  });
  assert.equal(result.latestWeekStart, latest.weekStart);
  assert.deepEqual(queries[0].values, ["TRANSACTION_GROWTH"]);

  const multipleParents = await service.categories(["厨房用品", "宠物用品"], ["厨房置物架"], "TRANSACTION_GROWTH");
  assert.deepEqual(multipleParents.latestPeriods.level2.厨房置物架, latest);
  assert.deepEqual(multipleParents.latestPeriods.level3.调料架, latest);
});

test("未选择一级类目时保留当前榜单的全部一级选项且不展示二级选项", async () => {
  const period = [new Date("2026-11-23"), new Date("2026-11-29")];
  const prisma = {
    $queryRaw: async () => [
      { categoryLevel1: "厨房用品", categoryLevel2: "厨房置物架", categoryLevel3: "调料架", period },
      { categoryLevel1: "宠物用品", categoryLevel2: "宠物垫", categoryLevel3: "防水垫", period },
    ],
  };

  const result = await new ProductsService(prisma as never).categories(undefined, undefined, "NEW_PRODUCT_TRAFFIC");

  assert.deepEqual(result.level1, ["厨房用品", "宠物用品"]);
  assert.deepEqual(result.level2, []);
  assert.deepEqual(result.level3, []);
  assert.deepEqual(result.latestPeriods.level2, {});
  assert.deepEqual(result.latestPeriods.level3, {});
});

test("商品列表按当前榜单读取独立统计，且不向页面返回加购人数", async () => {
  let statsWhere: Record<string, unknown> | undefined;
  let historyQuery: { sql?: string } | undefined;
  const latestWeekStart = new Date("2026-11-02T00:00:00.000Z");
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    productBoardStats: {
      findMany: async (args: { where: Record<string, unknown> }) => {
        statsWhere = args.where;
        return [{
          productId: "1070000000000",
          boardType: "TRANSACTION_GROWTH",
          latestCategory: "厨房用品/厨房置物架",
          latestCategoryLevel1: "厨房用品",
          latestCategoryLevel2: "厨房置物架",
          firstWeekStart: latestWeekStart,
          latestWeekStart,
          latestWeekEnd: new Date("2026-11-08T00:00:00.000Z"),
          latestRank: 1,
          historyWeekCount: 1,
          historyRecordCount: 1,
          consecutiveWeekCount: 1,
          latestVisitorRaw: "100",
          latestVisitorMin: 100,
          latestVisitorMax: 100,
          latestVisitorMedian: 100,
          latestBuyerRaw: "10",
          latestBuyerMin: 10,
          latestBuyerMax: 10,
          latestBuyerMedian: 10,
          product: {
            productId: "1070000000000",
            productName: "测试商品",
            productUrl: null,
            shopName: "测试店铺",
            shopType: "天猫",
            imageUrl: null,
            aiPreviousSales: null,
            aiSales: null,
            aiSalesChange: null,
            aiSalesChangeRate: null,
            aiPrice: null,
            aiCategoryRank: null,
            aiSalesRank: null,
            aiFetchedAt: null,
            aiMetricsFetchedAt: null,
          },
        }];
      },
      count: async () => 1,
    },
    $queryRaw: async (query: { sql?: string }) => {
      historyQuery = query;
      return [];
    },
    productFavorite: {
      findMany: async () => [],
    },
  };

  const result = await new ProductsService(prisma as never).list({
    boardType: "TRANSACTION_GROWTH",
    userId: "user-1",
  });

  assert.equal(statsWhere?.boardType, "TRANSACTION_GROWTH");
  assert.match(historyQuery?.sql ?? "", /ROW_NUMBER\(\) OVER/);
  assert.match(historyQuery?.sql ?? "", /weekRank.*<= 12/s);
  assert.match(historyQuery?.sql ?? "", /CASE WHEN h\."二级类目"/);
  assert.match(historyQuery?.sql ?? "", /"导出时间" DESC NULLS LAST/);
  assert.equal(result.items[0].latestWeekStart, latestWeekStart.toISOString());
  assert.equal("cart" in result.items[0], false);
});

test("同一商品同一周期同时存在一级类目和真实二级类目时，列表只展示二级类目记录", async () => {
  const latestWeekStart = new Date("2026-11-02T00:00:00.000Z");
  const previousWeekStart = new Date("2026-10-26T00:00:00.000Z");
  const makeProduct = (productId: string, productName: string) => ({
    productId,
    productName,
    productUrl: null,
    shopName: "测试店铺",
    shopType: "天猫",
    imageUrl: null,
    aiPreviousSales: null,
    aiSales: null,
    aiClickRate: null,
    aiConversionRate: null,
    aiAddToCartRate: null,
    aiAddToCartCost: null,
    aiRoi: null,
    aiUnitPrice: null,
    aiSpend: null,
    aiCpc: null,
  });
  const makeStats = (productId: string, productName: string, latestWeek: Date) => ({
    productId,
    boardType: "TRANSACTION_GROWTH",
    latestCategory: "餐饮具",
    latestCategoryLevel1: "餐饮具",
    latestCategoryLevel2: "无二级类目",
    firstWeekStart: previousWeekStart,
    latestWeekStart: latestWeek,
    latestWeekEnd: new Date(latestWeek.getTime() + 6 * 24 * 60 * 60 * 1000),
    latestRank: 1,
    historyWeekCount: 2,
    historyRecordCount: 3,
    consecutiveWeekCount: 2,
    latestVisitorRaw: "100",
    latestVisitorMin: 100,
    latestVisitorMax: 100,
    latestVisitorMedian: 100,
    latestBuyerRaw: "20",
    latestBuyerMin: 20,
    latestBuyerMax: 20,
    latestBuyerMedian: 20,
    product: makeProduct(productId, productName),
  });
  const historyRows = [
    {
      productId: "product-a",
      weekStart: latestWeekStart,
      weekEnd: new Date("2026-11-08T00:00:00.000Z"),
      buyerRaw: "20",
      buyerMin: 20,
      buyerMax: 20,
      buyerMedian: 20,
      exportTime: new Date("2026-11-23T15:00:00.000Z"),
      importedAt: new Date("2026-11-23T15:01:00.000Z"),
      categoryName: "餐饮具",
      categoryLevel1: "餐饮具",
      categoryLevel2: "无二级类目",
    },
    {
      productId: "product-a",
      weekStart: latestWeekStart,
      weekEnd: new Date("2026-11-08T00:00:00.000Z"),
      buyerRaw: "20",
      buyerMin: 20,
      buyerMax: 20,
      buyerMedian: 20,
      exportTime: new Date("2026-11-23T14:00:00.000Z"),
      importedAt: new Date("2026-11-23T14:01:00.000Z"),
      categoryName: "餐饮具 / 咖啡杯",
      categoryLevel1: "餐饮具",
      categoryLevel2: "咖啡杯",
    },
    {
      productId: "product-b",
      weekStart: previousWeekStart,
      weekEnd: new Date("2026-11-01T00:00:00.000Z"),
      buyerRaw: "15",
      buyerMin: 15,
      buyerMax: 15,
      buyerMedian: 15,
      exportTime: new Date("2026-11-01T15:00:00.000Z"),
      importedAt: new Date("2026-11-01T15:01:00.000Z"),
      categoryName: "餐饮具 / 咖啡杯",
      categoryLevel1: "餐饮具",
      categoryLevel2: "咖啡杯",
    },
    {
      productId: "product-b",
      weekStart: latestWeekStart,
      weekEnd: new Date("2026-11-08T00:00:00.000Z"),
      buyerRaw: "20",
      buyerMin: 20,
      buyerMax: 20,
      buyerMedian: 20,
      exportTime: new Date("2026-11-23T15:00:00.000Z"),
      importedAt: new Date("2026-11-23T15:01:00.000Z"),
      categoryName: "餐饮具",
      categoryLevel1: "餐饮具",
      categoryLevel2: "无二级类目",
    },
  ];
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    productBoardStats: {
      findMany: async () => [
        makeStats("product-a", "商品A", latestWeekStart),
        makeStats("product-b", "商品B", latestWeekStart),
      ],
      count: async () => 2,
    },
    $queryRaw: async () => [historyRows[1], historyRows[2], historyRows[3]],
    productFavorite: {
      findMany: async () => [],
    },
  };

  const result = await new ProductsService(prisma as never).list({
    boardType: "TRANSACTION_GROWTH",
    userId: "user-1",
  });

  const productA = result.items.find((item) => item.productId === "product-a");
  const productB = result.items.find((item) => item.productId === "product-b");
  assert.equal(result.total, 2);
  assert.equal(productA?.latestCategory, "餐饮具 / 咖啡杯");
  assert.equal(productA?.latestCategoryLevel2, "咖啡杯");
  assert.equal(productA?.buyerTrend.length, 1);
  assert.equal(productB?.latestCategoryLevel2, "无二级类目");
  assert.equal(productB?.buyerTrend.length, 2);
});

test("二级类目筛选直接使用统计表的优先二级类目，不再先查询商品ID", async () => {
  let rawQueryCount = 0;
  let statsWhere: Record<string, unknown> | undefined;
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    $queryRaw: async () => {
      rawQueryCount += 1;
      return [];
    },
    productBoardStats: {
      findMany: async (args: { where: Record<string, unknown> }) => {
        statsWhere = args.where;
        return [];
      },
      count: async () => 0,
    },
    productHistory: { findMany: async () => [] },
    productFavorite: { findMany: async () => [] },
  };

  const result = await new ProductsService(prisma as never).list({
    categoryLevel2: ["咖啡杯"],
    userId: "user-1",
  });

  assert.equal(rawQueryCount, 0);
  assert.deepEqual(statsWhere?.latestCategoryLevel2, { in: ["咖啡杯"] });
  assert.equal(result.total, 0);
});

test("上架日期筛选直接下推到商品关联条件，不再生成商品ID数组", async () => {
  let statsWhere: Record<string, unknown> | undefined;
  let rawQueryCount = 0;
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    $queryRaw: async () => { rawQueryCount += 1; return []; },
    productBoardStats: {
      findMany: async (args: { where: Record<string, unknown> }) => { statsWhere = args.where; return []; },
      count: async () => 0,
    },
    productHistory: { findMany: async () => [] },
    productFavorite: { findMany: async () => [] },
  };

  await new ProductsService(prisma as never).list({
    listingDateFrom: "2026-11-01",
    listingDateTo: "2026-11-15",
    userId: "user-1",
  });

  const productWhere = statsWhere?.product as { AND: Array<Record<string, unknown>> };
  assert.deepEqual(productWhere.AND.find((condition) => "listingDate" in condition), {
    listingDate: { gte: new Date("2026-11-01T00:00:00.000Z"), lte: new Date("2026-11-15T00:00:00.000Z") },
  });
  assert.equal(rawQueryCount, 0);
});

test("选中周期的连续上榜筛选使用周期统计表关系，不回传大批商品ID", async () => {
  let statsWhere: Record<string, unknown> | undefined;
  let rawQueryCount = 0;
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    $queryRaw: async () => { rawQueryCount += 1; return []; },
    productBoardStats: {
      findMany: async (args: { where: Record<string, unknown> }) => { statsWhere = args.where; return []; },
      count: async () => 0,
    },
    productHistory: { findMany: async () => [] },
    productFavorite: { findMany: async () => [] },
  };

  await new ProductsService(prisma as never).list({
    latestWeekStarts: ["2026-11-23"],
    consecutiveWeekCountMin: 2,
    consecutiveWeekCountMax: 4,
    userId: "user-1",
  });

  const productWhere = statsWhere?.product as { AND: Array<Record<string, any>> };
  const streakCondition = productWhere.AND.find((condition) => "periodStreaks" in condition);
  assert.deepEqual(streakCondition, {
    periodStreaks: {
      some: {
        boardType: "NEW_PRODUCT_TRAFFIC",
        weekStart: { in: [new Date("2026-11-23T00:00:00.000Z")] },
        consecutiveWeekCount: { gte: 2, lte: 4 },
      },
    },
  });
  assert.equal(rawQueryCount, 0);
});

test("商品列表的总数统计与列表查询串行执行，并在15秒内复用相同筛选统计", async () => {
  const calls: string[] = [];
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    productBoardStats: {
      findMany: async () => { calls.push("findMany"); return []; },
      count: async () => { calls.push("count"); return 12; },
    },
    productHistory: { findMany: async () => [] },
    productFavorite: { findMany: async () => [] },
  };
  const service = new ProductsService(prisma as never);

  const first = await service.list({ userId: "user-1" });
  const second = await service.list({ userId: "user-1", page: 1 });

  assert.equal(first.total, 12);
  assert.equal(second.total, 12);
  assert.deepEqual(calls, ["findMany", "count", "findMany"]);
});

test("商品列表和团队收藏查询按服务器档位共用并发闸门", async (t) => {
  for (const [profile, expected] of [["small-server", 2], ["local-server", 8], ["local-server-high", 16]] as const) {
    await t.test(profile, async () => {
      const previous = process.env.PERFORMANCE_PROFILE;
      process.env.PERFORMANCE_PROFILE = profile;
      try {
        let active = 0;
        let maximumActive = 0;
        const prisma = {
          user: { findUnique: async () => ({ productFilterKeywords: [] }) },
          productBoardStats: {
            findMany: async () => {
              active += 1;
              maximumActive = Math.max(maximumActive, active);
              await new Promise((resolve) => setTimeout(resolve, 20));
              active -= 1;
              return [];
            },
            count: async () => 0,
          },
          productHistory: { findMany: async () => [] },
          productFavorite: { findMany: async () => [] },
        };
        const service = new ProductsService(prisma as never);

        await Promise.all(Array.from({ length: 20 }, (_, index) => index % 2 === 0
          ? service.list({ userId: `user-${index}` })
          : service.teamFavorites({ adminUserId: `admin-${index}` })));

        assert.equal(maximumActive, expected);
      } finally {
        if (previous === undefined) delete process.env.PERFORMANCE_PROFILE;
        else process.env.PERFORMANCE_PROFILE = previous;
      }
    });
  }
});

test("本地高并发档位并行查询商品分页和总数，并继续复用统计缓存", async () => {
  const previous = process.env.PERFORMANCE_PROFILE;
  process.env.PERFORMANCE_PROFILE = "local-server-high";
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const calls: string[] = [];
  const service = new ProductsService({
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    productBoardStats: {
      findMany: async () => { calls.push("list"); await pending; return []; },
      count: async () => { calls.push("count"); return 12; },
    },
  } as never);
  try {
    const first = service.list({ userId: "user-1" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ["list", "count"]);
    release();
    assert.equal((await first).total, 12);
    assert.equal((await service.list({ userId: "user-1" })).total, 12);
    assert.deepEqual(calls, ["list", "count", "list"]);
  } finally {
    release();
    if (previous === undefined) delete process.env.PERFORMANCE_PROFILE;
    else process.env.PERFORMANCE_PROFILE = previous;
  }
});

test("商品列表使用 Keyset 游标和商品ID稳定排序，相同支付买家数不会跨页重复", async () => {
  const calls: Array<{ where: Record<string, any>; orderBy: unknown; take: number; skip?: number }> = [];
  const rows = Array.from({ length: 11 }, (_, index) => {
    const productId = "product-" + String(index + 1).padStart(2, "0");
    return {
      productId,
      boardType: "NEW_PRODUCT_TRAFFIC",
      latestCategory: "餐饮具",
      latestCategoryLevel1: "餐饮具",
      latestCategoryLevel2: "咖啡杯",
      firstWeekStart: new Date("2026-09-01T00:00:00.000Z"),
      latestWeekStart: new Date("2026-11-16T00:00:00.000Z"),
      latestWeekEnd: new Date("2026-11-22T00:00:00.000Z"),
      latestRank: 1,
      historyWeekCount: 12,
      historyRecordCount: 12,
      consecutiveWeekCount: 12,
      latestVisitorRaw: "100",
      latestVisitorMin: 100,
      latestVisitorMax: 100,
      latestVisitorMedian: 100,
      latestBuyerRaw: "50",
      latestBuyerMin: 50,
      latestBuyerMax: 50,
      latestBuyerMedian: 100,
      product: {
        productId,
        productName: "测试商品" + (index + 1),
        productUrl: null,
        shopName: "测试店铺",
        shopType: "天猫",
        imageUrl: null,
        listingDate: null,
        aiPreviousSales: null,
        aiSales: null,
        aiClickRate: null,
        aiConversionRate: null,
        aiAddToCartRate: null,
        aiAddToCartCost: null,
        aiRoi: null,
        aiUnitPrice: null,
        aiSpend: null,
        aiCpc: null,
      },
    };
  });
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    productBoardStats: {
      findMany: async (args: { where: Record<string, any>; orderBy: unknown; take: number; skip?: number }) => {
        calls.push(args);
        return calls.length === 1 ? rows : [rows[10]];
      },
      count: async () => 11,
    },
    $queryRaw: async () => [],
    productFavorite: { findMany: async () => [] },
  };
  const service = new ProductsService(prisma as never);

  const first = await service.list({ userId: "user-1", page: 1, pageSize: 10 });
  assert.equal(first.items.length, 10);
  assert.equal(first.hasNextPage, true);
  assert.ok(first.nextCursor);
  assert.deepEqual(calls[0].orderBy, [
    { latestBuyerMedian: { sort: "desc", nulls: "last" } },
    { productId: "asc" },
  ]);
  assert.equal("skip" in calls[0], false);

  const cursorPayload = JSON.parse(Buffer.from(first.nextCursor!, "base64url").toString("utf8"));
  assert.equal(cursorPayload.productId, "product-10");
  const second = await service.list({ userId: "user-1", page: 2, pageSize: 10, cursor: first.nextCursor! });

  assert.deepEqual(second.items.map((item) => item.productId), ["product-11"]);
  assert.equal(second.hasPreviousPage, true);
  assert.equal(second.hasNextPage, false);
  assert.equal(second.nextCursor, null);
  assert.equal("skip" in calls[1], false);
  const cursorCondition = calls[1].where.AND[1];
  assert.equal(cursorCondition.OR[1].productId.gt, "product-10");
  assert.equal(cursorCondition.OR[1].latestBuyerMedian.toString(), "100");
  await assert.rejects(
    service.list({ userId: "user-1", page: 2, pageSize: 10, cursor: first.nextCursor!, keyword: "条件已变化" }),
    (error: any) => error?.status === 400,
  );
  await assert.rejects(
    service.list({ userId: "user-1", page: 2, pageSize: 10, cursor: Buffer.from("null").toString("base64url") }),
    (error: any) => error?.status === 400,
  );
});

test("支付买家数为空时，Keyset 游标按 nulls last 和商品ID继续翻页", async () => {
  const calls: Array<{ where: Record<string, any> }> = [];
  const rows = Array.from({ length: 11 }, (_, index) => {
    const productId = "null-product-" + String(index + 1).padStart(2, "0");
    return { productId, latestBuyerMedian: null, product: { productId, productName: "商品" + (index + 1) } };
  });
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    productBoardStats: {
      findMany: async (args: { where: Record<string, any> }) => {
        calls.push(args);
        return calls.length === 1 ? rows : [rows[10]];
      },
      count: async () => 11,
    },
    $queryRaw: async () => [],
    productFavorite: { findMany: async () => [] },
  };
  const service = new ProductsService(prisma as never);
  const first = await service.list({ userId: "user-1", pageSize: 10 });
  assert.ok(first.nextCursor);
  const second = await service.list({ userId: "user-1", page: 2, pageSize: 10, cursor: first.nextCursor! });

  assert.equal(second.items[0].productId, "null-product-11");
  assert.deepEqual(calls[1].where.AND[1], {
    AND: [{ latestBuyerMedian: null }, { productId: { gt: "null-product-10" } }],
  });
});

test("最近上榜日期为 NULL 时，nulls first 游标下一页仍包含非空日期", async () => {
  const calls: Array<{ where: Record<string, any> }> = [];
  const rows = Array.from({ length: 11 }, (_, index) => {
    const productId = "date-product-" + String(index + 1).padStart(2, "0");
    return {
      productId,
      latestWeekStart: index === 10 ? new Date("2026-11-16T00:00:00.000Z") : null,
      product: { productId, productName: "日期商品" + (index + 1) },
    };
  });
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    productBoardStats: {
      findMany: async (args: { where: Record<string, any> }) => {
        calls.push(args);
        return calls.length === 1 ? rows : [rows[10]];
      },
      count: async () => 11,
    },
    $queryRaw: async () => [],
    productFavorite: { findMany: async () => [] },
  };
  const service = new ProductsService(prisma as never);
  const first = await service.list({ userId: "user-1", pageSize: 10, sort: "latestWeekStart" });
  const second = await service.list({ userId: "user-1", page: 2, pageSize: 10, sort: "latestWeekStart", cursor: first.nextCursor! });

  assert.equal(second.items[0].productId, "date-product-11");
  assert.deepEqual(calls[1].where.AND[1], {
    OR: [
      { AND: [{ latestWeekStart: null }, { productId: { gt: "date-product-10" } }] },
      { latestWeekStart: { not: null } },
    ],
  });
});

test("商品名称排序的 Keyset 游标使用商品关联字段比较并保留商品ID尾键", async () => {
  const calls: Array<{ where: Record<string, any>; orderBy: unknown }> = [];
  const rows = Array.from({ length: 11 }, (_, index) => {
    const productId = "name-product-" + String(index + 1).padStart(2, "0");
    return {
      productId,
      latestBuyerMedian: 10,
      product: { productId, productName: "商品名称" + String(index + 1).padStart(2, "0") },
    };
  });
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    productBoardStats: {
      findMany: async (args: { where: Record<string, any>; orderBy: unknown }) => {
        calls.push(args);
        return calls.length === 1 ? rows : [rows[10]];
      },
      count: async () => 11,
    },
    $queryRaw: async () => [],
    productFavorite: { findMany: async () => [] },
  };
  const service = new ProductsService(prisma as never);
  const first = await service.list({ userId: "user-1", pageSize: 10, sort: "productName" });
  assert.deepEqual(calls[0].orderBy, [
    { product: { productName: "asc" } },
    { productId: "asc" },
  ]);
  await service.list({ userId: "user-1", page: 2, pageSize: 10, sort: "productName", cursor: first.nextCursor! });
  assert.equal(calls[1].where.AND[1].OR[0].product.productName.gt, "商品名称10");
  assert.equal(calls[1].where.AND[1].OR[1].product.productName, "商品名称10");
  assert.equal(calls[1].where.AND[1].OR[1].productId.gt, "name-product-10");
});

test("管理员成员收藏列表同样使用 Keyset 游标，不使用 OFFSET 深分页", async () => {
  const calls: Array<{ where: Record<string, any>; orderBy: unknown; take: number; skip?: number }> = [];
  const rows = Array.from({ length: 11 }, (_, index) => {
    const productId = "team-product-" + String(index + 1).padStart(2, "0");
    return {
      productId,
      latestBuyerMedian: 88,
      product: {
        productId,
        productName: "团队收藏商品" + (index + 1),
        productUrl: null,
        shopName: "测试店铺",
        shopType: "天猫",
        imageUrl: null,
        listingDate: null,
        aiPreviousSales: null,
        aiSales: null,
        aiClickRate: null,
        aiConversionRate: null,
        aiAddToCartRate: null,
        aiAddToCartCost: null,
        aiRoi: null,
        aiUnitPrice: null,
        aiSpend: null,
        aiCpc: null,
        favorites: [],
      },
    };
  });
  const prisma = {
    user: { findUnique: async () => ({ productFilterKeywords: [] }) },
    productBoardStats: {
      findMany: async (args: { where: Record<string, any>; orderBy: unknown; take: number; skip?: number }) => {
        calls.push(args);
        return calls.length === 1 ? rows : [rows[10]];
      },
      count: async () => 11,
    },
    $queryRaw: async () => [],
    productFavorite: { findMany: async () => [] },
  };
  const service = new ProductsService(prisma as never);
  const first = await service.teamFavorites({ adminUserId: "admin-1", pageSize: 10 });
  assert.ok(first.nextCursor);
  const second = await service.teamFavorites({ adminUserId: "admin-1", page: 2, pageSize: 10, cursor: first.nextCursor! });

  assert.equal(second.items[0].productId, "team-product-11");
  assert.equal("skip" in calls[0], false);
  assert.equal("skip" in calls[1], false);
  assert.deepEqual(calls[0].orderBy, [
    { latestBuyerMedian: { sort: "desc", nulls: "last" } },
    { productId: "asc" },
  ]);
});

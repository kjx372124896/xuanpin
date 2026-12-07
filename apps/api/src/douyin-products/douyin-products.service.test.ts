import assert from "node:assert/strict";
import test from "node:test";
import { Reflector } from "@nestjs/core";
import { ROLES_KEY } from "../auth/auth.decorators";
import { DouyinProductsController } from "./douyin-products.controller";
import { DouyinProductsService } from "./douyin-products.service";

test("抖音周期选项在数据库去重排序并限制104个周期", async () => {
  let query: any;
  const service = new DouyinProductsService({ $queryRaw: async (input: unknown) => {
    query = input;
    return [{ weekStart: new Date("2026-11-23T00:00:00Z") }];
  } } as never);
  assert.deepEqual(await service.periods(), { periods: ["2026-11-23"] });
  assert.match(query.sql, /SELECT DISTINCT/);
  assert.match(query.sql, /ORDER BY "weekStart" DESC LIMIT 104/);
});

test("抖音类目筛选保留逗号，用户身份取自登录会话", () => {
  const controller = new DouyinProductsController({ list: (query: unknown) => query } as never);
  const result = controller.list({ categoryPaths: JSON.stringify(["家居 / 居家,日用", "服饰"]), userId: "forged", favoritesOnly: "true", blockedOnly: "true" }, { user: { id: "actual" } } as never) as any;
  assert.deepEqual(result.categoryPaths, ["家居 / 居家,日用", "服饰"]);
  assert.equal(result.userId, "actual");
  assert.equal(result.favoritesOnly, true);
  assert.equal(result.blockedOnly, true);
  assert.throws(() => controller.list({ categoryPaths: '["家居",1]' }, { user: { id: "actual" } } as never), /格式无效/);
});

test("抖音关键词接口从会话取账号，不接受请求体伪造账号", async () => {
  const controller = new DouyinProductsController({
    filterKeywords: (userId: string) => userId,
    saveFilterKeywords: (userId: string, keywords: unknown) => ({ userId, keywords }),
  } as never);
  const request = { user: { id: "actual" } } as never;
  assert.equal(controller.filterKeywords(request), "actual");
  assert.deepEqual(controller.saveFilterKeywords({ keywords: ["手机壳"], userId: "forged" } as any, request), { userId: "actual", keywords: ["手机壳"] });
});

test("抖音关键词独立保存，支持去重、删除、清空并校验输入", async () => {
  const writes: unknown[] = [];
  const service = new DouyinProductsService({ user: { update: async (args: unknown) => { writes.push(args); } } } as never);
  assert.deepEqual(await service.saveFilterKeywords("user-a", [" 手机壳 ", "", "ABC", "abc", "手机壳"]), { keywords: ["手机壳", "ABC"] });
  assert.deepEqual(writes[0], { where: { id: "user-a" }, data: { douyinProductFilterKeywords: ["手机壳", "ABC"] } });
  assert.deepEqual(await service.saveFilterKeywords("user-a", []), { keywords: [] });
  for (const input of [undefined, "手机壳", [123], ["a".repeat(101)]]) await assert.rejects(service.saveFilterKeywords("user-a", input));
  assert.equal(writes.length, 2);
});

for (const teamMode of [false, true]) {
  for (const blockedOnly of [false, true]) {
    test(`抖音${teamMode ? "成员收藏" : "列表"}${blockedOnly ? "屏蔽品" : "正常商品"}在分页计数前组合当前账号的字面匹配规则`, async () => {
      const calls: any[] = [];
      const service = new DouyinProductsService({
        user: { findUnique: async ({ where }: any) => {
          assert.equal(where.id, "actual");
          return { douyinProductFilterKeywords: ["手机壳", "50%_\\"] };
        } },
        douyinProduct: {
          count: async (args: unknown) => { calls.push(args); return 0; },
          findMany: async (args: unknown) => { calls.push(args); return []; },
        },
      } as never);
      const query = { userId: "actual", blockedOnly, keyword: "店铺", favoritesOnly: true };
      await (teamMode ? service.teamFavorites(query) : service.list(query));
      assert.deepEqual(calls[0].where, calls[1].where);
      assert.equal(calls[1].take, 51);
      const matches = { OR: [
        { productName: { contains: "手机壳", mode: "insensitive" } },
        { productName: { contains: "50\\%\\_\\\\", mode: "insensitive" } },
      ] };
      assert.deepEqual(calls[0].where.AND[1], blockedOnly ? matches : { NOT: matches });
      assert.ok(calls[0].where.AND[0].AND.some((condition: any) => condition.favorites));
    });
  }
}

test("抖音列表和成员收藏拒绝倒置的订单数筛选", () => {
  const controller = new DouyinProductsController({} as never);
  for (const method of ["list", "teamFavorites"] as const) {
    assert.throws(() => controller[method]({ orderCountMin: "200", orderCountMax: "100" }, { user: { id: "actual" } } as never), /最小值不能大于最大值/);
  }
});

test("抖音成员收藏、人员列表和分配接口限制管理员角色", () => {
  const reflector = new Reflector();
  for (const method of ["teamFavorites", "favoriteAssignees", "assignFavorite"] as const) {
    assert.deepEqual(reflector.get(ROLES_KEY, DouyinProductsController.prototype[method]), ["ADMIN", "SUPER_ADMIN"]);
  }
});

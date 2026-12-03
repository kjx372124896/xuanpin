import test from "node:test";
import assert from "node:assert/strict";
import { buildDouyinCategoryRows, filterDouyinCategoryRows, type DouyinCategoryNode } from "./douyin-category-progress";

const periods = Array.from({ length: 12 }, (_, index) => ({ weekStart: `week-${index}` }));
function node(id: string, depth: number, children: DouyinCategoryNode[] = [], complete = false): DouyinCategoryNode {
  return { id, name: id, fullPath: `一级 / ${id}`, depth, parentId: depth === 1 ? null : "parent", responsibleUserId: null,
    ownerUserId: id === "第四级" ? "member" : null, ownerName: null, inherited: false,
    weekCounts: [...periods.map((period) => ({ ...period, count: complete ? 2 : 0 })), { weekStart: "outside", count: 10 }], children };
}
test("抖音四级及更深类目直接导入独立统计，子级完整不能使父级完整，额外周期不计入", () => {
  const root = node("一级", 1, [node("二级", 2, [node("三级", 3, [node("第四级", 4, [node("五级", 5, [], true)], true)])])]);
  const rows = buildDouyinCategoryRows([root], periods);
  assert.equal(rows[0].progress[1].complete, false);
  assert.equal(rows[0].progress[3].complete, false);
  assert.equal(rows[0].progress[4].complete, true);
  assert.equal(rows[0].progress[5].complete, true);
  assert.equal(rows[0].progress[4].imported, 1);
  assert.equal(rows[0].progress[4].completedWeeks, 12);
  const missingWeek = structuredClone(root);
  missingWeek.children[0].children[0].children[0].weekCounts[5].count = 0;
  assert.equal(buildDouyinCategoryRows([missingWeek], periods)[0].progress[4].complete, false);
  assert.equal(buildDouyinCategoryRows([root], [])[0].progress[4].complete, false);
});
test("同层级所有类目必须完成，搜索、我的类目、未完成筛选保留匹配节点的祖先", () => {
  const root = node("一级", 1, [node("二级", 2, [node("三级", 3, [node("第四级", 4, [], true), node("未导入四级", 4)])])]);
  const rows = buildDouyinCategoryRows([root], periods);
  assert.equal(rows[0].progress[4].total, 2);
  assert.equal(rows[0].progress[4].imported, 1);
  assert.equal(rows[0].progress[4].complete, false);
  const mine = filterDouyinCategoryRows(rows, { keyword: "第四级", mineOnly: true, userId: "member", incompleteOnly: false });
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].children![0].children![0].children!.map((row) => row.id), ["第四级"]);
  assert.deepEqual(filterDouyinCategoryRows(rows, { keyword: "第四级", mineOnly: true, userId: "member", incompleteOnly: true }), []);
  const incomplete = filterDouyinCategoryRows(rows, { keyword: "", mineOnly: false, incompleteOnly: true });
  assert.deepEqual(incomplete[0].children![0].children![0].children!.map((row) => row.id), ["未导入四级"]);
});

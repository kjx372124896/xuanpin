export interface DouyinCategoryNode {
  id: string;
  name: string;
  fullPath: string;
  depth: number;
  parentId: string | null;
  responsibleUserId: string | null;
  ownerUserId: string | null;
  ownerName: string | null;
  inherited: boolean;
  weekCounts: Array<{ weekStart: string; count: number }>;
  children: DouyinCategoryNode[];
}
export interface DouyinCategoryProgress {
  total: number;
  imported: number;
  completedWeeks: number;
  totalWeeks: number;
  complete: boolean;
}
export interface DouyinCategoryRow extends Omit<DouyinCategoryNode, "children"> {
  progress: Record<number, DouyinCategoryProgress>;
  children?: DouyinCategoryRow[];
}
export function flattenDouyinCategories(nodes: DouyinCategoryNode[]): DouyinCategoryNode[] {
  return nodes.flatMap((node) => [node, ...flattenDouyinCategories(node.children)]);
}
export function buildDouyinCategoryRows(nodes: DouyinCategoryNode[], periods: Array<{ weekStart: string }>): DouyinCategoryRow[] {
  const periodKeys = new Set(periods.map((period) => period.weekStart));
  return nodes.map((node) => {
    const branches = flattenDouyinCategories([node]);
    const progress: Record<number, DouyinCategoryProgress> = {};
    for (const depth of new Set(branches.map((branch) => branch.depth))) {
      const selected = branches.filter((branch) => branch.depth === depth);
      const importedWeeks = selected.map((branch) => new Set(branch.weekCounts
        .filter((week) => periodKeys.has(week.weekStart) && week.count > 0).map((week) => week.weekStart)));
      const completedWeeks = [...periodKeys].filter((key) => importedWeeks.every((weeks) => weeks.has(key))).length;
      progress[depth] = {
        total: selected.length, imported: importedWeeks.filter((weeks) => periodKeys.size > 0 && weeks.size === periodKeys.size).length,
        completedWeeks, totalWeeks: periodKeys.size, complete: periodKeys.size > 0 && completedWeeks === periodKeys.size,
      };
    }
    const children = buildDouyinCategoryRows(node.children, periods);
    return { ...node, progress, children: children.length ? children : undefined };
  });
}
export function filterDouyinCategoryRows(rows: DouyinCategoryRow[], filters: { keyword: string; mineOnly: boolean; userId?: string; incompleteOnly: boolean }): DouyinCategoryRow[] {
  const keyword = filters.keyword.trim().toLocaleLowerCase();
  return rows.flatMap((row) => {
    const children = filterDouyinCategoryRows(row.children ?? [], filters);
    const own = row.progress[row.depth];
    const matches = (!keyword || row.fullPath.toLocaleLowerCase().includes(keyword)) &&
      (!filters.mineOnly || row.ownerUserId === filters.userId) && (!filters.incompleteOnly || !own.complete);
    return matches || children.length ? [{ ...row, children: children.length ? children : undefined }] : [];
  });
}
export function douyinCategoryLevelName(depth: number) {
  return `${["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"][depth] ?? depth}级`;
}

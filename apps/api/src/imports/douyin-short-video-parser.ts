import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { assertWorkbookLimits } from "./workbook-limits";
import { cellText, normalizeHeader, readWorkbookBuffer } from "./import-parser";
import { parseMetric, type ParsedMetric } from "./metric-parser";

export interface ParsedDouyinMetric extends Omit<ParsedMetric, "raw"> {
  raw: string | null;
}

export interface ParsedDouyinImportRow {
  productId: string;
  productName: string;
  productUrl: string | null;
  imageUrl: string | null;
  shopId: string | null;
  shopName: string | null;
  weekStart: Date;
  weekEnd: Date;
  rawPeriod: string;
  categoryPath: string[];
  categoryName: string;
  brandType: string;
  priceBandFilter: string;
  productNameFilter: string;
  scopeKey: string;
  rank: number | null;
  rankChange: string | null;
  productPriceBand: string | null;
  dealAmount: ParsedDouyinMetric;
  clickPeople: ParsedDouyinMetric;
  orderCount: ParsedDouyinMetric;
  sourceRowNumber: number;
}

export interface DouyinImportParseResult {
  sheetName: string;
  rows: ParsedDouyinImportRow[];
  rowCount: number;
  errors: Array<{ row: number; productId?: string; message: string }>;
  weekStart: Date | null;
  weekEnd: Date | null;
  categoryName: string | null;
  scopeCount: number;
}

const REQUIRED_HEADERS = [
  "统计日期", "榜单", "行业类目", "品牌类型", "价格带筛选", "商品名筛选",
  "排名", "排名变化", "商品ID", "商品名称", "商品价格带", "商品链接",
  "商品图片", "店铺ID", "店铺名称", "成交金额", "商品点击人数", "成交订单数",
] as const;

function parseDateToken(value: string): Date | null {
  const match = value.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (!match) return null;
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

export function parseDouyinWeekPeriod(value: unknown): { start: Date; end: Date; raw: string } | null {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  const tokens = raw.match(/\d{4}[/-]\d{1,2}[/-]\d{1,2}/g);
  if (!tokens || tokens.length !== 2) return null;
  const start = parseDateToken(tokens[0]);
  const end = parseDateToken(tokens[1]);
  if (!start || !end || end.getTime() - start.getTime() !== 6 * 86400000) return null;
  return { start, end, raw };
}

export function parseDouyinCategoryPath(value: unknown): string[] | null {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const parts = raw.split(/\s*\/\s*/).map((part) => part.trim());
  if (!parts.length || parts.some((part) => !part)) return null;
  return parts;
}

export function parseDouyinMetric(value: unknown, currency = false): ParsedDouyinMetric {
  const raw = value === null || value === undefined || String(value).trim() === "" ? null : String(value).trim();
  if (raw === null) return { raw: null, min: null, max: null, median: null, valid: true };
  const normalized = currency ? raw.replace(/[¥￥元,，\s]/g, "") : raw.replace(/[,，\s]/g, "");
  const parsed = parseMetric(normalized);
  return { ...parsed, raw };
}

function scopeKeyFor(row: Pick<ParsedDouyinImportRow, "categoryPath" | "brandType" | "priceBandFilter" | "productNameFilter">) {
  const source = JSON.stringify(["SHORT_VIDEO", row.categoryPath, row.brandType, row.priceBandFilter, row.productNameFilter]);
  return createHash("sha256").update(source, "utf8").digest("hex");
}

function findWorksheet(workbook: ExcelJS.Workbook) {
  const candidates = workbook.worksheets.filter((sheet) => {
    const headers = new Set<string>();
    sheet.getRow(1).eachCell((cell) => headers.add(normalizeHeader(cellText(cell.value))));
    return headers.has("统计日期") && headers.has("商品ID") && headers.has("行业类目") && headers.has("成交金额");
  });
  const named = workbook.getWorksheet("短视频榜");
  return named && candidates.includes(named) ? named : candidates[0];
}

export async function parseDouyinShortVideoWorkbook(filePath: string): Promise<DouyinImportParseResult> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await readWorkbookBuffer(filePath)) as any);
  assertWorkbookLimits(workbook);
  const worksheet = findWorksheet(workbook);
  if (!worksheet) throw new Error("没有找到抖音短视频榜工作表，请确认包含统计日期、行业类目、商品ID和成交金额字段。");

  const columns = new Map<string, number>();
  const duplicateHeaders = new Set<string>();
  worksheet.getRow(1).eachCell((cell, col) => {
    const header = normalizeHeader(cellText(cell.value));
    if (!header) return;
    if (columns.has(header)) duplicateHeaders.add(header);
    columns.set(header, col);
  });
  if (duplicateHeaders.size) throw new Error(`表头存在重复字段：${[...duplicateHeaders].join("、")}`);
  const missing = REQUIRED_HEADERS.filter((header) => !columns.has(header));
  if (missing.length) throw new Error(`缺少必要字段：${missing.join("、")}`);

  const read = (row: ExcelJS.Row, header: string) => {
    const col = columns.get(header);
    return col ? row.getCell(col).value : undefined;
  };
  const rows: ParsedDouyinImportRow[] = [];
  const errors: DouyinImportParseResult["errors"] = [];
  let rowCount = 0;

  for (let rowNo = 2; rowNo <= worksheet.rowCount; rowNo += 1) {
    const row = worksheet.getRow(rowNo);
    const productId = cellText(read(row, "商品ID"));
    const productName = cellText(read(row, "商品名称"));
    if (!productId && !productName) continue;
    rowCount += 1;

    const period = parseDouyinWeekPeriod(cellText(read(row, "统计日期")));
    const categoryPath = parseDouyinCategoryPath(cellText(read(row, "行业类目")));
    const dealAmount = parseDouyinMetric(cellText(read(row, "成交金额")), true);
    const clickPeople = parseDouyinMetric(cellText(read(row, "商品点击人数")));
    const orderCount = parseDouyinMetric(cellText(read(row, "成交订单数")));
    const rankText = cellText(read(row, "排名"));
    const rankNumber = rankText ? Number(rankText) : null;
    const problems: string[] = [];
    if (!productId) problems.push("商品ID为空");
    if (productId.length > 80) problems.push("商品ID不能超过80个字符");
    if (typeof read(row, "商品ID") === "number" && !Number.isSafeInteger(read(row, "商品ID"))) problems.push("商品ID以数值保存且已超出安全精度，请将原始ID按文本重新导出");
    if (cellText(read(row, "榜单")) !== "短视频榜") problems.push("榜单类型必须为短视频榜");
    if (!productName) problems.push("商品名称为空");
    if (!period) problems.push("统计日期必须是有效的连续7天周周期");
    if (!categoryPath) problems.push("行业类目为空或层级路径格式错误");
    if (!dealAmount.valid) problems.push(`成交金额无法解析：${dealAmount.raw ?? "空值"}`);
    if (!clickPeople.valid) problems.push(`商品点击人数无法解析：${clickPeople.raw ?? "空值"}`);
    if (!orderCount.valid) problems.push(`成交订单数无法解析：${orderCount.raw ?? "空值"}`);
    if (rankText && (!Number.isInteger(rankNumber) || Number(rankNumber) < 1 || Number(rankNumber) > 2147483647)) problems.push("排名不是有效正整数");
    for (const [header, limit] of [["店铺ID", 80], ["店铺名称", 255], ["品牌类型", 120], ["价格带筛选", 120], ["商品价格带", 120], ["排名变化", 80], ["成交金额", 120], ["商品点击人数", 120], ["成交订单数", 120]] as const) {
      if (cellText(read(row, header)).length > limit) problems.push(`${header}不能超过${limit}个字符`);
    }
    if (categoryPath?.some((part) => part.length > 255)) problems.push("单级类目名称不能超过255个字符");
    if ([dealAmount, clickPeople, orderCount].some((value) => value.max !== null && value.max >= 1e18)) problems.push("交易指标超出数据库支持的数值范围");
    if (problems.length || !period || !categoryPath) {
      errors.push({ row: rowNo, ...(productId ? { productId } : {}), message: problems.join("；") });
      continue;
    }

    const base = {
      productId,
      productName,
      productUrl: cellText(read(row, "商品链接")) || null,
      imageUrl: cellText(read(row, "商品图片")) || null,
      shopId: cellText(read(row, "店铺ID")) || null,
      shopName: cellText(read(row, "店铺名称")) || null,
      weekStart: period.start,
      weekEnd: period.end,
      rawPeriod: period.raw,
      categoryPath,
      categoryName: categoryPath.join(" / "),
      brandType: cellText(read(row, "品牌类型")) || "不限",
      priceBandFilter: cellText(read(row, "价格带筛选")) || "不限",
      productNameFilter: cellText(read(row, "商品名筛选")),
      rank: rankNumber,
      rankChange: cellText(read(row, "排名变化")) || null,
      productPriceBand: cellText(read(row, "商品价格带")) || null,
      dealAmount,
      clickPeople,
      orderCount,
      sourceRowNumber: rowNo,
    };
    rows.push({ ...base, scopeKey: scopeKeyFor(base) });
    // 视频ID、视频名称、达人和视频链接字段按产品口径明确忽略，不读取、不入库。
  }

  const periods = rows.map((row) => row.weekStart.getTime());
  const ends = rows.map((row) => row.weekEnd.getTime());
  const categoryNames = [...new Set(rows.map((row) => row.categoryName))];
  return {
    sheetName: worksheet.name,
    rows,
    rowCount,
    errors,
    weekStart: periods.length ? new Date(Math.min(...periods)) : null,
    weekEnd: ends.length ? new Date(Math.max(...ends)) : null,
    categoryName: categoryNames.join("；") || null,
    scopeCount: new Set(rows.map((row) => row.scopeKey)).size,
  };
}

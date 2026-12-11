import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import { cellText, normalizeHeader, readWorkbookBuffer } from "../imports/import-parser";
import { assertWorkbookLimits, readBoundedArchive } from "../imports/workbook-limits";
import { IndustryRow, parseIndustryNumber, validDate } from "./industry.helpers";

const headers = ["日期", "关键词", "行业类目", "展现指数", "点击指数", "点击率", "点击转化率", "竞争指数", "市场平均出价"];
export async function parseIndustryWorkbook(file: string) {
  const workbook = new ExcelJS.Workbook();
  const buffer = await readFile(file);
  readBoundedArchive(buffer);
  try { await workbook.xlsx.load(buffer as any); }
  catch { await workbook.xlsx.load(await readWorkbookBuffer(file) as any); }
  assertWorkbookLimits(workbook);
  const sheets = workbook.worksheets.filter(s => {
    const names = new Set<string>(); s.getRow(1).eachCell(c => names.add(normalizeHeader(cellText(c.value))));
    return headers.every(h => names.has(h));
  });
  if (sheets.length !== 1) throw new Error("需要且只能有一个包含行业趋势九个字段的工作表。");
  const sheet = sheets[0], columns = new Map<string, number>();
  sheet.getRow(1).eachCell((c, n) => { const h = normalizeHeader(cellText(c.value)); if (columns.has(h) && headers.includes(h)) throw new Error(`重复表头：${h}`); columns.set(h, n); });
  const rows: IndustryRow[] = [], errors: { row: number; message: string }[] = [];
  const seen = new Map<string, IndustryRow>(); let duplicates = 0;
  for (let n = 2; n <= sheet.rowCount; n++) {
    const row = sheet.getRow(n), read = (h: string) => cellText(row.getCell(columns.get(h)!).value).trim();
    if (headers.every(h => !read(h))) continue;
    try {
      const rawDate = row.getCell(columns.get("日期")!).value;
      const date = rawDate instanceof Date ? rawDate.toISOString().slice(0, 10) : read("日期");
      if (!validDate(date)) throw new Error("日期必须是有效的 YYYY-MM-DD 日期");
      if (date < "1900-01-01" || date > "2100-12-31") throw new Error("新历日期须在1900年至2100年之间，以便计算农历日期");
      const keyword = read("关键词"), categoryPath = read("行业类目");
      if (!keyword || keyword.length > 500 || !categoryPath || categoryPath.length > 500) throw new Error("关键词或行业类目为空或超过500字");
      const record: IndustryRow = { row: n, date, keyword, categoryPath,
        exposure: parseIndustryNumber(read("展现指数")), clicks: parseIndustryNumber(read("点击指数")),
        clickRate: parseIndustryNumber(read("点击率"), true), conversionRate: parseIndustryNumber(read("点击转化率"), true),
        competition: parseIndustryNumber(read("竞争指数")), bid: parseIndustryNumber(read("市场平均出价")) };
      const key = JSON.stringify([keyword, categoryPath, date]), existing = seen.get(key);
      if (existing) {
        const { row: _, ...a } = existing, { row: __, ...b } = record;
        if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error("同一关键词、类目、日期存在数值冲突");
        duplicates++; continue;
      }
      seen.set(key, record); rows.push(record);
    } catch (e) { errors.push({ row: n, message: e instanceof Error ? e.message : String(e) }); }
  }
  if (!rows.length && !errors.length) throw new Error("文件中没有数据行");
  return { rows, errors, duplicates, rowCount: rows.length + duplicates + errors.length };
}

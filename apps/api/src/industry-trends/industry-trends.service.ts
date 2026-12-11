import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import ExcelJS from "exceljs";
import { PrismaService } from "../prisma/prisma.service";
import { comparisonPeriods, lunarComparisonPeriods, lunarMonthLabel, monthDays, previousMonth, validDate } from "./industry.helpers";

export type IndustryQuery = Record<string, string | undefined>;
const safeMetric = (q: IndustryQuery) => q.metric === "clicks" ? "clicks" : "exposure";
function number(q: IndustryQuery, key: string, fallback: number, min: number, max: number) {
  if (q[key] === undefined || q[key] === "") return fallback;
  const value = Number(q[key]); if (!Number.isFinite(value) || value < min || value > max) throw new BadRequestException(`${key} 超出范围`); return value;
}
const day = (value: Date) => value.toISOString().slice(0, 10);
const addDays = (value: string, days: number) => day(new Date(Date.parse(value) + days * 86400000));
const like = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;

@Injectable()
export class IndustryTrendsService {
  constructor(private readonly prisma: PrismaService) {}
  async options() {
    const [range, categories, months, lunarMonths] = await Promise.all([
      this.prisma.industryMonthly.aggregate({ _min: { firstDate: true }, _max: { lastDate: true } }),
      this.prisma.industryCategory.findMany({ orderBy: { path: "asc" } }),
      this.prisma.$queryRaw<{ month: string }[]>(Prisma.sql`SELECT to_char(month,'YYYY-MM') AS month FROM "IndustryMonthly" GROUP BY month ORDER BY month`),
      this.prisma.$queryRaw<{ lunarMonthKey: string; lunarYear: number; lunarMonth: number; isLeapMonth: boolean; monthStart: Date; monthEnd: Date }[]>(Prisma.sql`
        SELECT c."lunarMonthKey",c."lunarYear",c."lunarMonth",c."isLeapMonth",c."monthStart",c."monthEnd"
        FROM (SELECT DISTINCT month FROM "IndustryLunarMonthly") m JOIN "IndustryCalendarDay" c ON c.date=m.month ORDER BY c.date`),
    ]);
    const latestDate = range._max.lastDate ? day(range._max.lastDate) : null;
    const firstDate = range._min.firstDate ? day(range._min.firstDate) : null;
    const latestMonth = latestDate?.slice(0, 7);
    const defaultMonth = latestDate && latestMonth ? (Number(latestDate.slice(8)) === monthDays(latestMonth) ? latestMonth : previousMonth(latestMonth)) : null;
    return { latestDate, firstDate, defaultMonth: months.some(m => m.month === defaultMonth) ? defaultMonth : latestMonth,
      defaultLunarMonth: lunarMonths.filter(m => latestDate && day(m.monthEnd) <= latestDate).at(-1)?.lunarMonthKey ?? lunarMonths.at(-1)?.lunarMonthKey ?? null,
      lunarMonths: lunarMonths.map(m => ({ value: m.lunarMonthKey, label: lunarMonthLabel(m.lunarYear, m.lunarMonth, m.isLeapMonth), start: day(m.monthStart), end: day(m.monthEnd) })),
      months: months.map(m => m.month), categories };
  }
  private scope(q: IndustryQuery, userId: string) {
    return Prisma.sql`WHERE true
      ${q.level1 ? Prisma.sql`AND c.level1=${q.level1}` : Prisma.empty}
      ${q.level2 ? Prisma.sql`AND c.level2=${q.level2}` : Prisma.empty}
      ${q.level3 ? Prisma.sql`AND c.level3=${q.level3}` : Prisma.empty}
      ${q.categoryPath ? Prisma.sql`AND k."categoryPath"=${q.categoryPath}` : Prisma.empty}
      ${q.keyword ? Prisma.sql`AND k.keyword ILIKE ${like(q.keyword)}` : Prisma.empty}
      ${q.pending === "true" ? Prisma.sql`AND c.status='PENDING'` : Prisma.empty}
      ${q.favorites === "true" ? Prisma.sql`AND EXISTS (SELECT 1 FROM "IndustryFavorite" f WHERE f."keywordId"=k.id AND f."userId"=${userId})` : Prisma.empty}`;
  }
  private async base(q: IndustryQuery, userId: string) {
    if (q.lunarMonth && (q.month || q.startDate || q.endDate)) throw new BadRequestException("新历月份与农历月份请选择其中一项。");
    const range = await this.prisma.industryMonthly.aggregate({ _max: { lastDate: true } });
    const latest = range._max.lastDate ? day(range._max.lastDate) : null;
    if (!latest) return null;
    const metric = safeMetric(q), metricColumn = Prisma.raw(`"${metric}"`), daysColumn = Prisma.raw(metric === "clicks" ? '"clickDays"' : '"exposureDays"');
    let current: Prisma.Sql, previous: Prisma.Sql;
    let periods: { start: string; end: string; previousStart: string; previousEnd: string; currentDays: number; previousDays: number; partial: boolean; calendar?: string; month?: string; previousMonth?: string };
    const aggregate = (start: string, end: string) => Prisma.sql`SELECT d."keywordId",avg(d.${metricColumn}) AS value,count(d.${metricColumn})::int AS days,
      avg(d."clickRate") AS "clickRate",avg(d."conversionRate") AS "conversionRate",avg(d.competition) AS competition,avg(d.bid) AS bid
      FROM "IndustryDaily" d JOIN scoped s ON s.id=d."keywordId" WHERE d.date BETWEEN ${start}::date AND ${end}::date GROUP BY d."keywordId"`;
    if (q.lunarMonth) {
      if (!/^\d{4}-(0[1-9]|1[0-2])(-leap)?$/.test(q.lunarMonth)) throw new BadRequestException("农历月份无效。");
      const currentMonth = await this.prisma.industryCalendarDay.findFirst({ where: { lunarMonthKey: q.lunarMonth, lunarDay: 1 } });
      const previousCalendar = currentMonth ? await this.prisma.industryCalendarDay.findUnique({ where: { date: new Date(+currentMonth.monthStart - 86400000) } }) : null;
      if (!currentMonth || !previousCalendar || day(currentMonth.monthStart) > latest) throw new BadRequestException("农历月份无效或超过数据最新日期。");
      periods = lunarComparisonPeriods(currentMonth, previousCalendar, latest);
      const monthly = (month: Date) => Prisma.sql`SELECT m."keywordId",m.${metricColumn} AS value,m.${daysColumn} AS days,m."clickRate",m."conversionRate",m.competition,m.bid
        FROM "IndustryLunarMonthly" m JOIN scoped s ON s.id=m."keywordId" WHERE m.month=${month}::date`;
      current = monthly(currentMonth.monthStart);
      previous = periods.partial ? aggregate(periods.previousStart, periods.previousEnd) : monthly(previousCalendar.monthStart);
    } else if (q.startDate || q.endDate) {
      const end = q.endDate || latest, start = q.startDate || addDays(end, -29);
      if (!validDate(start) || !validDate(end) || end < start || end > latest) throw new BadRequestException("日期范围无效或超过数据最新日期。");
      const length = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
      if (length > 730) throw new BadRequestException("单次最多查询730天。");
      periods = { start, end, previousStart: addDays(start, -length), previousEnd: addDays(start, -1), currentDays: length, previousDays: length, partial: false };
      current = aggregate(start, end); previous = aggregate(periods.previousStart, periods.previousEnd);
    } else {
      const month = q.month || latest.slice(0, 7);
      if (month > latest.slice(0, 7)) throw new BadRequestException("月份超过数据最新日期。");
      try { periods = comparisonPeriods(month, latest); } catch { throw new BadRequestException("月份无效。"); }
      const monthly = (month: string) => Prisma.sql`SELECT m."keywordId",m.${metricColumn} AS value,m.${daysColumn} AS days,m."clickRate",m."conversionRate",m.competition,m.bid
        FROM "IndustryMonthly" m JOIN scoped s ON s.id=m."keywordId" WHERE m.month=${month + "-01"}::date`;
      current = monthly(month); previous = periods.partial ? aggregate(periods.previousStart, periods.previousEnd) : monthly(previousMonth(month));
    }
    const coverage = number(q, "coverage", 80, 0, 100) / 100;
    const minGrowth = number(q, "minGrowth", 50, -100, 1e9), minValue = number(q, "minValue", 0, 0, 1e15), minIncrease = number(q, "minIncrease", 0, 0, 1e15);
    const cte = Prisma.sql`WITH scoped AS (SELECT k.id,k.keyword,k."categoryPath",c.level1,c.level2,c.level3,c.status AS "mappingStatus"
      FROM "IndustryKeyword" k JOIN "IndustryCategory" c ON c.path=k."categoryPath" ${this.scope(q, userId)}),
      cur AS (${current}), prev AS (${previous}), paired AS (
      SELECT s.*,a.value AS current,b.value AS previous,coalesce(a.days,0) AS "currentDays",coalesce(b.days,0) AS "previousDays",
        a."clickRate",a."conversionRate",a.competition,a.bid,
        CASE WHEN b.value>0 AND a.value IS NOT NULL AND a.days>=${periods.currentDays * coverage} AND b.days>=${periods.previousDays * coverage}
          THEN (a.value/b.value-1)*100 ELSE NULL END AS growth,
        a.value-b.value AS increase,
        CASE WHEN a.value IS NULL OR b.value IS NULL OR coalesce(a.days,0)<${periods.currentDays * coverage} OR coalesce(b.days,0)<${periods.previousDays * coverage} THEN 'INSUFFICIENT'
          WHEN b.value=0 AND a.value>0 THEN 'FROM_ZERO' WHEN b.value=0 THEN 'ZERO' ELSE 'COMPARABLE' END AS state
      FROM scoped s JOIN cur a ON a."keywordId"=s.id LEFT JOIN prev b ON b."keywordId"=s.id),
      scored AS (SELECT *,coalesce(growth>=${minGrowth} AND current>=${minValue} AND increase>=${minIncrease},false) AS exploding FROM paired)`;
    return { cte, periods, metric, minValue, minGrowth, lunar: Boolean(q.lunarMonth) };
  }
  async keywords(q: IndustryQuery, userId: string, paginate = true) {
    const base = await this.base(q, userId);
    if (!base) return { items: [], total: 0, periods: null };
    const page = Math.floor(number(q, "page", 1, 1, 1e7)), pageSize = Math.floor(number(q, "pageSize", 50, 1, 100));
    const sort = ["growth", "increase", "current", "keyword"].includes(q.sort ?? "") ? q.sort! : "current";
    const order = q.order === "asc" ? "ASC" : "DESC";
    const filter = Prisma.sql`WHERE true ${q.exploding === "true" ? Prisma.sql`AND exploding` : Prisma.empty}
      ${q.growthFilter ? Prisma.sql`AND growth>=${number(q, "growthFilter", 0, -100, 1e9)}` : Prisma.empty}
      ${q.minValue ? Prisma.sql`AND current>=${base.minValue}` : Prisma.empty}
      ${q.zero === "hide" ? Prisma.sql`AND current>0` : q.zero === "only" ? Prisma.sql`AND current=0` : Prisma.empty}`;
    const [items, total] = await Promise.all([
      this.prisma.$queryRaw<any[]>(Prisma.sql`${base.cte} SELECT s.*,EXISTS(SELECT 1 FROM "IndustryFavorite" f WHERE f."keywordId"=s.id AND f."userId"=${userId}) AS favorite
        FROM scored s ${filter} ORDER BY ${Prisma.raw(sort)} ${Prisma.raw(order)} NULLS LAST,id ${paginate ? Prisma.sql`LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}` : Prisma.empty}`),
      this.prisma.$queryRaw<{ count: number }[]>(Prisma.sql`${base.cte} SELECT count(*)::int AS count FROM scored ${filter}`),
    ]);
    const ids = items.map(r => r.id);
    const trendTable = Prisma.raw(base.lunar ? '"IndustryLunarMonthly"' : '"IndustryMonthly"');
    const trends = ids.length ? await this.prisma.$queryRaw<{ keywordId: number; month: string; value: number | null }[]>(Prisma.sql`
      SELECT m."keywordId",to_char(m.month,'YYYY-MM-DD') AS month,m.${Prisma.raw(base.metric)} AS value
      FROM ${trendTable} m WHERE m."keywordId" IN (${Prisma.join(ids)}) ORDER BY m.month`) : [];
    const lunarAxis = base.lunar && trends.length ? await this.prisma.industryCalendarDay.findMany({ where: { lunarDay: 1, date: { gte: new Date(trends[0].month), lte: new Date(trends.at(-1)!.month) } }, orderBy: { date: "asc" } }) : [];
    const peaks = ids.length ? await this.prisma.$queryRaw<{ keywordId: number; date: Date; value: number }[]>(Prisma.sql`SELECT DISTINCT ON ("keywordId") "keywordId",date,${Prisma.raw(base.metric)} AS value
      FROM "IndustryDaily" WHERE "keywordId" IN (${Prisma.join(ids)}) AND ${Prisma.raw(base.metric)} IS NOT NULL ORDER BY "keywordId",${Prisma.raw(base.metric)} DESC,date`) : [];
    const peakCalendar = peaks.length ? await this.prisma.industryCalendarDay.findMany({ where: { date: { in: peaks.map(p => p.date) } } }) : [];
    const peaksById = new Map(peaks.map(p => [p.keywordId, p]));
    const calendarByDate = new Map(peakCalendar.map(c => [+c.date, c]));
    const trendsById = new Map<number, typeof trends>();
    for (const trend of trends) {
      const group = trendsById.get(trend.keywordId);
      if (group) group.push(trend); else trendsById.set(trend.keywordId, [trend]);
    }
    return { items: items.map(item => {
      const peak = peaksById.get(item.id), available = trendsById.get(item.id) ?? [], values = new Map(available.map(t => [t.month, t.value]));
      const trend: { month: string; value: number | null }[] = [];
      if (available.length && base.lunar) for (const c of lunarAxis) {
        const month = day(c.date);
        if (month >= available[0].month && month <= available.at(-1)!.month) trend.push({ month: c.lunarMonthKey, value: values.get(month) ?? null });
      }
      else if (available.length) for (let d = new Date(available[0].month); day(d) <= available.at(-1)!.month; d.setUTCMonth(d.getUTCMonth() + 1)) {
        const month = day(d); trend.push({ month: month.slice(0, 7), value: values.get(month) ?? null });
      }
      const calendar = peak && calendarByDate.get(+peak.date);
      return { ...item, trend, peakDate: peak ? day(peak.date) : null, peakValue: peak?.value ?? null,
        peakLunarDate: calendar ? `${lunarMonthLabel(calendar.lunarYear, calendar.lunarMonth, calendar.isLeapMonth)}${calendar.lunarDay}日` : null };
    }), total: total[0].count, page, pageSize, periods: base.periods };
  }
  async exportKeywords(q: IndustryQuery, userId: string) {
    const data = await this.keywords({ ...q, page: "1", pageSize: "100" }, userId, false);
    const workbook = new ExcelJS.Workbook(), sheet = workbook.addWorksheet("行业趋势");
    const historyMonths = [...new Set<string>(data.items.flatMap(item => item.trend.map((point: { month: string }) => point.month)))].sort();
    sheet.columns = [
      { header: "关键词", key: "keyword", width: 28 }, { header: "行业类目", key: "categoryPath", width: 40 },
      { header: "一级类目", key: "level1", width: 24 }, { header: "二级类目", key: "level2", width: 24 }, { header: "三级类目", key: "level3", width: 24 },
      { header: "类目状态", key: "mappingStatus", width: 16 }, { header: "历史峰值日期", key: "peakDate", width: 18 }, { header: "历史峰值农历日期", key: "peakLunarDate", width: 25 },
      { header: "当期日均", key: "current", width: 18, style: { numFmt: "0.00" } }, { header: "对比期日均", key: "previous", width: 18, style: { numFmt: "0.00" } },
      { header: "增长率", key: "growth", width: 16, style: { numFmt: "0.0%" } }, { header: "增长状态", key: "state", width: 16 },
      { header: "日均增加值", key: "increase", width: 18, style: { numFmt: "0.00" } },
      { header: "当期有效天数", key: "currentDays", width: 18 }, { header: "当期覆盖率", key: "currentCoverage", width: 18, style: { numFmt: "0%" } },
      { header: "对比期有效天数", key: "previousDays", width: 18 }, { header: "对比期覆盖率", key: "previousCoverage", width: 18, style: { numFmt: "0%" } },
      { header: "点击率（日均）", key: "clickRate", width: 20, style: { numFmt: "0.00%" } }, { header: "点击转化率（日均）", key: "conversionRate", width: 22, style: { numFmt: "0.00%" } },
      { header: "竞争指数（日均）", key: "competition", width: 22, style: { numFmt: "0.00" } }, { header: "平均出价（日均）", key: "bid", width: 22, style: { numFmt: "0.00" } },
      { header: "我的收藏", key: "favorite", width: 14 }, { header: "暴增词", key: "exploding", width: 14 },
      ...historyMonths.map(month => ({ header: `${q.lunarMonth ? "农历" : "新历"}${month}日均`, key: `history:${month}`, width: 25, style: { numFmt: "0.00" } })),
    ];
    const states: Record<string, string> = { FROM_ZERO: "从零增长", INSUFFICIENT: "数据不足", ZERO: "持平（零值）", COMPARABLE: "可比较" };
    for (const item of data.items) sheet.addRow({
      ...item, mappingStatus: item.mappingStatus === "PENDING" ? "类目待确认" : "已确认",
      growth: item.growth === null ? null : item.growth / 100, state: states[item.state] ?? item.state,
      currentCoverage: data.periods?.currentDays ? item.currentDays / data.periods.currentDays : null,
      previousCoverage: data.periods?.previousDays ? item.previousDays / data.periods.previousDays : null,
      favorite: item.favorite ? "是" : "否", exploding: item.exploding ? "是" : "否",
      ...Object.fromEntries(item.trend.map((point: { month: string; value: number | null }) => [`history:${point.month}`, point.value])),
    });
    sheet.views = [{ state: "frozen", ySplit: 1, xSplit: 1 }];
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, sheet.rowCount), column: sheet.columnCount } };
    sheet.getRow(1).font = { bold: true };
    const info = workbook.addWorksheet("统计说明");
    info.columns = [{ width: 24 }, { width: 80 }];
    info.addRows([
      ["统计口径", q.lunarMonth ? "农历月" : "新历月"], ["统计月份", q.lunarMonth || q.month || data.periods?.start.slice(0, 7) || "无数据"],
      ["当期新历日期", data.periods ? `${data.periods.start}～${data.periods.end}` : "无数据"],
      ["对比期新历日期", data.periods ? `${data.periods.previousStart}～${data.periods.previousEnd}` : "无数据"],
      ["统计指标", safeMetric(q) === "clicks" ? "点击指数" : "展现指数"], ["导出条数", data.items.length],
      ["导出范围", "当前筛选和排序下的全部结果"], ["空值说明", "空白表示无数据，0 为有效数值；增长率沿用列表的覆盖率规则。"],
    ]);
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
  async opportunities(q: IndustryQuery, userId: string) {
    const base = await this.base(q, userId);
    if (!base) return { categories: [], heatmap: [], periods: null };
    const group = q.level === "3" ? 'coalesce(level3,\'无三级类目\')' : 'coalesce(level2,\'无二级类目\')';
    const categories = await this.prisma.$queryRaw<any[]>(Prisma.sql`${base.cte}
      SELECT level1,level2,${q.level === "3" ? Prisma.sql`level3` : Prisma.sql`NULL::text AS level3`},${Prisma.raw(group)} AS name,
        count(*)::int AS words,count(*) FILTER(WHERE state='COMPARABLE')::int AS comparable,
        count(*) FILTER(WHERE exploding)::int AS explosions,count(*) FILTER(WHERE growth>0)::int AS rising,
        percentile_cont(0.5) WITHIN GROUP(ORDER BY growth) AS "medianGrowth",
        (array_agg(keyword ORDER BY exploding DESC,growth DESC NULLS LAST,id))[1:3] AS representatives
      FROM scored GROUP BY level1,level2${q.level === "3" ? Prisma.sql`,level3` : Prisma.empty}
      ORDER BY explosions DESC,"medianGrowth" DESC NULLS LAST,level1,level2 LIMIT 100`);
    // Full-month comparisons only; partial boundary months remain visibly unavailable.
    const metric = Prisma.raw(safeMetric(q)), countColumn = Prisma.raw(safeMetric(q) === "clicks" ? '"clickDays"' : '"exposureDays"');
    const coverage = number(q, "coverage", 80, 0, 100) / 100;
    const table = Prisma.raw(base.lunar ? '"IndustryLunarMonthly"' : '"IndustryMonthly"');
    const boundaries = base.lunar ? Prisma.sql`SELECT date AS month,"monthEnd" AS ending,"lunarMonthKey" AS key FROM "IndustryCalendarDay" WHERE "lunarDay"=1`
      : Prisma.sql`SELECT month,(month+interval '1 month'-interval '1 day')::date AS ending,to_char(month,'YYYY-MM') AS key
          FROM (SELECT month FROM "IndustryMonthly" UNION SELECT (month-interval '1 month')::date FROM "IndustryMonthly") months`;
    const heatmap = await this.prisma.$queryRaw<any[]>(Prisma.sql`WITH scoped AS (SELECT k.id,c.level1,c.level2,c.level3 FROM "IndustryKeyword" k JOIN "IndustryCategory" c ON c.path=k."categoryPath" ${this.scope(q, userId)}),
      boundaries AS (${boundaries}), calendar AS (SELECT *,lag(month) OVER(ORDER BY month) AS previous,lag(ending) OVER(ORDER BY month) AS "previousEnd" FROM boundaries), points AS (
      SELECT s.*,c.key AS month, CASE WHEN p.${metric}>0 AND m.${countColumn}>=(c.ending-c.month+1)*${coverage}
        AND p.${countColumn}>=(c."previousEnd"-c.previous+1)*${coverage}
        AND m."lastDate">=c.ending AND m."firstDate"=c.month
        AND p."firstDate"=c.previous AND p."lastDate">=c."previousEnd"
        THEN (m.${metric}/p.${metric}-1)*100 END AS growth
      FROM scoped s JOIN ${table} m ON m."keywordId"=s.id JOIN calendar c ON c.month=m.month
      LEFT JOIN ${table} p ON p."keywordId"=s.id AND p.month=c.previous)
      SELECT level1,level2,${q.level === "3" ? Prisma.sql`level3` : Prisma.sql`NULL::text AS level3`},month,
        percentile_cont(0.5) WITHIN GROUP(ORDER BY growth) AS growth
      FROM points GROUP BY level1,level2${q.level === "3" ? Prisma.sql`,level3` : Prisma.empty},month ORDER BY month`);
    return { categories, heatmap, periods: base.periods };
  }
  async detail(id: number, q: IndustryQuery) {
    const keyword = await this.prisma.industryKeyword.findUnique({ where: { id }, include: { category: true } });
    if (!keyword) throw new NotFoundException("关键词不存在。");
    const where: Prisma.IndustryDailyWhereInput = { keywordId: id };
    if (q.startDate || q.endDate) {
      if ((q.startDate && !validDate(q.startDate)) || (q.endDate && !validDate(q.endDate))) throw new BadRequestException("日期格式无效。");
      where.date = { ...(q.startDate ? { gte: new Date(q.startDate) } : {}), ...(q.endDate ? { lte: new Date(q.endDate) } : {}) };
    }
    const points = await this.prisma.industryDaily.findMany({ where, orderBy: { date: "asc" }, take: 2000,
      select: { date: true, exposure: true, clicks: true, clickRate: true, conversionRate: true, competition: true, bid: true } });
    const calendar = points.length ? await this.prisma.industryCalendarDay.findMany({ where: { date: { gte: points[0].date, lte: points.at(-1)!.date } }, orderBy: { date: "asc" } }) : [];
    return { ...keyword, points: points.map(p => ({ ...p, date: day(p.date) })),
      calendar: calendar.map(c => ({ date: day(c.date), lunarMonthKey: c.lunarMonthKey,
        lunarMonthLabel: lunarMonthLabel(c.lunarYear, c.lunarMonth, c.isLeapMonth),
        lunarDate: `${lunarMonthLabel(c.lunarYear, c.lunarMonth, c.isLeapMonth)}${c.lunarDay}日` })) };
  }
  async favorite(id: number, userId: string, enabled: boolean) {
    if (!await this.prisma.industryKeyword.findUnique({ where: { id }, select: { id: true } })) throw new NotFoundException("关键词不存在。");
    if (enabled) await this.prisma.industryFavorite.upsert({ where: { userId_keywordId: { userId, keywordId: id } }, create: { userId, keywordId: id }, update: {} });
    else await this.prisma.industryFavorite.deleteMany({ where: { userId, keywordId: id } });
    return { favorite: enabled };
  }
  async mapCategory(body: { path: string; level1: string; level2?: string; level3?: string }) {
    if (typeof body.path !== "string" || typeof body.level1 !== "string" || !body.level1.trim() || body.level1.length > 255 ||
      [body.level2, body.level3].some(v => v != null && (typeof v !== "string" || v.length > 255)) || (body.level3?.trim() && !body.level2?.trim())) throw new BadRequestException("请填写有效的一级、二级、三级类目。");
    if (!await this.prisma.industryCategory.findUnique({ where: { path: body.path } })) throw new NotFoundException("类目不存在。");
    return this.prisma.industryCategory.update({ where: { path: body.path }, data: { level1: body.level1.trim(), level2: body.level2?.trim() || null, level3: body.level3?.trim() || null, status: "MAPPED" } });
  }
}

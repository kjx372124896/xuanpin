import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Prisma, IndustryImportFile } from "@prisma/client";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PrismaService } from "../prisma/prisma.service";
import { IndustryRow, resolveIndustryCategory } from "./industry.helpers";
import { parseIndustryWorkbook } from "./industry.parser";

export interface IndustryInputFile { name: string; path: string }
@Injectable()
export class IndustryImportService implements OnModuleInit, OnModuleDestroy {
  private running = false;
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private logger = new Logger(IndustryImportService.name);
  constructor(private readonly prisma: PrismaService) {}
  onModuleInit() {
    this.timer = setInterval(() => this.kick(), 30_000); this.timer.unref(); this.kick();
  }
  onModuleDestroy() { this.stopped = true; if (this.timer) clearInterval(this.timer); }

  async preview(files: IndustryInputFile[], userId: string) {
    const batch = await this.prisma.industryImportBatch.create({ data: { userId } });
    const samples: unknown[] = [];
    const sampleKeys = new Set<string>();
    for (const file of files) {
      let hash = "", status = "PREVIEW", rows = 0, errors = 0, message: string | null = null;
      try {
        hash = createHash("sha256").update(await readFile(file.path)).digest("hex");
        const duplicate = await this.prisma.industryImportFile.findFirst({ where: { hash, status: "COMPLETED" }, select: { id: true } });
        if (duplicate) { status = "DUPLICATE"; message = "该文件已成功导入"; }
        else {
          const parsed = await parseIndustryWorkbook(file.path); rows = parsed.rows.length; errors = parsed.errors.length;
          if (errors) { status = "FAILED"; message = JSON.stringify(parsed.errors.slice(0, 20)); }
          else if (parsed.duplicates) message = `已合并 ${parsed.duplicates} 行相同记录`;
          for (const record of parsed.rows) {
            if (samples.length >= 20) break;
            const key = JSON.stringify([record.keyword, record.categoryPath]);
            if (sampleKeys.has(key)) continue;
            sampleKeys.add(key);
            samples.push({ ...record, ...resolveIndustryCategory(record.categoryPath) });
          }
        }
      } catch (e) { status = "FAILED"; errors = Math.max(1, errors); message = errorText(e); }
      await this.prisma.industryImportFile.create({ data: { batchId: batch.id, ...file, hash, status, rows, errors, message } });
    }
    return { ...await this.detail(batch.id), samples };
  }

  // CLI-only bulk registration; paths are never accepted by the HTTP controller.
  async enqueueLocal(files: IndustryInputFile[], userId: string) {
    const batch = await this.prisma.industryImportBatch.create({ data: { userId } });
    for (let i = 0; i < files.length; i += 500) {
      await this.prisma.industryImportFile.createMany({ data: files.slice(i, i + 500).map(f => ({ ...f, batchId: batch.id, hash: "" })) });
    }
    await this.confirm(batch.id); return batch.id;
  }
  async confirm(id: string) {
    const result = await this.prisma.industryImportBatch.updateMany({ where: { id, status: "PREVIEW" }, data: { status: "QUEUED" } });
    if (!result.count) throw new BadRequestException("批次不存在或已经提交。");
    this.kick(); return { id, status: "QUEUED" };
  }
  async retry(id: string) {
    const batch = await this.prisma.industryImportBatch.findUnique({ where: { id } });
    if (!batch || !["FAILED", "COMPLETED"].includes(batch.status)) throw new BadRequestException("仅可重试已结束批次。");
    await this.prisma.$transaction([
      this.prisma.industryImportFile.updateMany({ where: { batchId: id, status: "FAILED" }, data: { status: "PREVIEW", message: null, errors: 0, claimedAt: null } }),
      this.prisma.industryImportBatch.update({ where: { id }, data: { status: "QUEUED", completedAt: null } }),
    ]); this.kick(); return { id };
  }
  async list() {
    const batches = await this.prisma.industryImportBatch.findMany({ orderBy: { createdAt: "desc" }, take: 20 });
    return Promise.all(batches.map(async b => ({ ...b, ...await this.stats(b.id) })));
  }
  async stats(id: string) {
    const groups = await this.prisma.industryImportFile.groupBy({ by: ["status"], where: { batchId: id }, _count: true, _sum: { rows: true, errors: true } });
    const count = (status: string) => groups.find(g => g.status === status)?._count ?? 0;
    return { total: groups.reduce((s, g) => s + g._count, 0), completed: count("COMPLETED"), failed: count("FAILED"), duplicates: count("DUPLICATE"),
      pending: count("PREVIEW") + count("PROCESSING"), importedRows: groups.filter(g => g.status === "COMPLETED").reduce((s, g) => s + (g._sum.rows ?? 0), 0) };
  }
  async detail(id: string, errorsOnly = false) {
    const batch = await this.prisma.industryImportBatch.findUnique({ where: { id } });
    if (!batch) throw new NotFoundException("导入批次不存在。");
    const files = await this.prisma.industryImportFile.findMany({ where: { batchId: id, ...(errorsOnly ? { status: "FAILED" } : {}) },
      select: { id: true, name: true, status: true, rows: true, errors: true, message: true }, orderBy: { id: "asc" }, take: 200 });
    return { ...batch, ...await this.stats(id), files };
  }
  kick() {
    if (this.running || this.stopped) return;
    this.running = true;
    void this.drain().catch(e => this.logger.error(errorText(e))).finally(() => { this.running = false; });
  }
  async drain() {
    const batches = await this.prisma.industryImportBatch.findMany({ where: { status: { in: ["QUEUED", "PROCESSING"] } }, orderBy: { createdAt: "asc" }, select: { id: true } });
    for (const batch of batches) {
      if (this.stopped) break;
      await this.prisma.industryImportBatch.update({ where: { id: batch.id }, data: { status: "PROCESSING" } });
      const worker = async () => { while (!this.stopped) {
        const stale = new Date(Date.now() - 5 * 60_000);
        const [file] = await this.prisma.$queryRaw<IndustryImportFile[]>(Prisma.sql`UPDATE "IndustryImportFile" SET status='PROCESSING',"claimedAt"=now()
          WHERE id=(SELECT id FROM "IndustryImportFile" WHERE "batchId"=${batch.id} AND (status='PREVIEW' OR (status='PROCESSING' AND "claimedAt"<${stale})) ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`);
        if (!file) break;
        try {
          const hash = createHash("sha256").update(await readFile(file.path)).digest("hex");
          const duplicate = await this.prisma.industryImportFile.findFirst({ where: { hash, status: "COMPLETED" }, select: { id: true } });
          if (duplicate) {
            await this.prisma.industryImportFile.update({ where: { id: file.id }, data: { hash, status: "DUPLICATE", message: "该文件已成功导入" } }); continue;
          }
          if (file.hash && file.hash !== hash) throw new Error("文件内容在预览后发生变化，请重新上传。");
          const parsed = await parseIndustryWorkbook(file.path);
          if (parsed.errors.length) throw new Error(JSON.stringify(parsed.errors.slice(0, 20)));
          await this.writeFile(file.id, hash, parsed.rows);
        } catch (e) {
          await this.prisma.industryImportFile.update({ where: { id: file.id }, data: { status: "FAILED", errors: 1, message: errorText(e) } });
        }
      } };
      await Promise.all(Array.from({ length: 3 }, worker));
      const stats = await this.stats(batch.id);
      if (!stats.pending) await this.prisma.industryImportBatch.update({ where: { id: batch.id }, data: { status: stats.failed ? "FAILED" : "COMPLETED", completedAt: new Date() } });
    }
  }
  async writeFile(fileId: number, hash: string, rows: IndustryRow[]) {
    if (rows.some(r => r.date < "1900-01-01" || r.date > "2100-12-31")) throw new Error("新历日期须在1900年至2100年之间。");
    await this.prisma.$transaction(async tx => {
      const dates = [...new Set(rows.map(r => r.date))];
      const calendarDays = await tx.industryCalendarDay.count({ where: { date: { in: dates.map(d => new Date(d)) } } });
      if (calendarDays !== dates.length) throw new Error("日期超出农历日历支持范围，请使用1900年至2100年的新历日期。");
      const categories = [...new Set(rows.map(r => r.categoryPath))];
      await tx.industryCategory.createMany({ data: categories.map(path => ({ path, ...resolveIndustryCategory(path) })), skipDuplicates: true });
      const terms = [...new Map(rows.map(r => [JSON.stringify([r.keyword, r.categoryPath]), { keyword: r.keyword, categoryPath: r.categoryPath }])).values()];
      await tx.industryKeyword.createMany({ data: terms, skipDuplicates: true });
      const keywords = await tx.industryKeyword.findMany({ where: { OR: terms }, select: { id: true, keyword: true, categoryPath: true } });
      const ids = new Map(keywords.map(k => [JSON.stringify([k.keyword, k.categoryPath]), k.id]));
      // Serialize overlapping keyword files across API/CLI workers before conflict checks.
      await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(4418,x.id)::text FROM (SELECT id FROM "IndustryKeyword" WHERE id IN (${Prisma.join(keywords.map(k => k.id))}) ORDER BY id) x`);
      const records = rows.map(r => ({ ...r, keywordId: ids.get(JSON.stringify([r.keyword, r.categoryPath]))!, sourceFileId: fileId, sourceRow: r.row }));
      for (let i = 0; i < records.length; i += 1000) {
        const json = JSON.stringify(records.slice(i, i + 1000));
        const conflicts = await tx.$queryRaw<{ date: Date; keywordId: number }[]>(Prisma.sql`
          SELECT d.date, d."keywordId" FROM "IndustryDaily" d JOIN jsonb_to_recordset(${json}::jsonb)
          AS r("keywordId" int, date date, exposure float8, clicks float8, "clickRate" float8, "conversionRate" float8, competition float8, bid float8)
          ON d."keywordId"=r."keywordId" AND d.date=r.date
          WHERE ROW(d.exposure,d.clicks,d."clickRate",d."conversionRate",d.competition,d.bid) IS DISTINCT FROM
                ROW(r.exposure,r.clicks,r."clickRate",r."conversionRate",r.competition,r.bid) LIMIT 1`);
        if (conflicts.length) throw new Error(`已有历史数值冲突：关键词ID ${conflicts[0].keywordId}，${conflicts[0].date.toISOString().slice(0, 10)}。本文件未写入。`);
        await tx.$executeRaw(Prisma.sql`INSERT INTO "IndustryDaily" ("keywordId",date,exposure,clicks,"clickRate","conversionRate",competition,bid,"sourceFileId","sourceRow")
          SELECT "keywordId",date,exposure,clicks,"clickRate","conversionRate",competition,bid,"sourceFileId","sourceRow" FROM jsonb_to_recordset(${json}::jsonb)
          AS r("keywordId" int, date date, exposure float8, clicks float8, "clickRate" float8, "conversionRate" float8, competition float8, bid float8,"sourceFileId" int,"sourceRow" int)
          ON CONFLICT ("keywordId",date) DO NOTHING`);
      }
      await tx.$executeRaw(Prisma.sql`INSERT INTO "IndustryMonthly" ("keywordId",month,exposure,clicks,"clickRate","conversionRate",competition,bid,"exposureDays","clickDays","recordDays","firstDate","lastDate")
        SELECT "keywordId",date_trunc('month',date)::date,avg(exposure),avg(clicks),avg("clickRate"),avg("conversionRate"),avg(competition),avg(bid),count(exposure)::int,count(clicks)::int,count(*)::int,min(date),max(date)
        FROM "IndustryDaily" WHERE "keywordId" IN (${Prisma.join(keywords.map(k => k.id))}) GROUP BY "keywordId",date_trunc('month',date)
        ON CONFLICT ("keywordId",month) DO UPDATE SET exposure=excluded.exposure,clicks=excluded.clicks,"clickRate"=excluded."clickRate","conversionRate"=excluded."conversionRate",competition=excluded.competition,bid=excluded.bid,
          "exposureDays"=excluded."exposureDays","clickDays"=excluded."clickDays","recordDays"=excluded."recordDays","firstDate"=excluded."firstDate","lastDate"=excluded."lastDate"`);
      await tx.$executeRaw(Prisma.sql`INSERT INTO "IndustryLunarMonthly" ("keywordId",month,exposure,clicks,"clickRate","conversionRate",competition,bid,"exposureDays","clickDays","recordDays","firstDate","lastDate")
        SELECT d."keywordId",c."monthStart",avg(d.exposure),avg(d.clicks),avg(d."clickRate"),avg(d."conversionRate"),avg(d.competition),avg(d.bid),count(d.exposure)::int,count(d.clicks)::int,count(*)::int,min(d.date),max(d.date)
        FROM "IndustryDaily" d JOIN "IndustryCalendarDay" c ON c.date=d.date
        WHERE d."keywordId" IN (${Prisma.join(keywords.map(k => k.id))}) GROUP BY d."keywordId",c."monthStart"
        ON CONFLICT ("keywordId",month) DO UPDATE SET exposure=excluded.exposure,clicks=excluded.clicks,"clickRate"=excluded."clickRate","conversionRate"=excluded."conversionRate",competition=excluded.competition,bid=excluded.bid,
          "exposureDays"=excluded."exposureDays","clickDays"=excluded."clickDays","recordDays"=excluded."recordDays","firstDate"=excluded."firstDate","lastDate"=excluded."lastDate"`);
      await tx.industryImportFile.update({ where: { id: fileId }, data: { hash, rows: rows.length, status: "COMPLETED", errors: 0, message: null } });
    }, { maxWait: 30_000, timeout: 90_000 });
  }
}
function errorText(e: unknown) { return (e instanceof Error ? e.message : String(e)).slice(0, 8000); }

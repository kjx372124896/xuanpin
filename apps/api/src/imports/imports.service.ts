import { Injectable, NotFoundException, OnModuleInit, OnModuleDestroy, BadRequestException } from "@nestjs/common";
import { Prisma, ImportBatchStatus, ImportFileStatus, ImportKind } from "@prisma/client";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { PrismaService } from "../prisma/prisma.service";
import type { ImportParseResult, ParsedImportRow } from "./import-parser";
import type { SearchImportParseResult, ParsedSearchImportRow } from "./search-import-parser";
import { douyinBusinessKey, douyinHistoryUpsertQuery, douyinProductMetadataQuery, parseDouyinImportFileMeta, readDouyinPreviewRows, type DouyinRowWithFile } from "./douyin-import-utils";
import { buildCategoryRegistryRows } from "./category-registry";
import { deduplicateProductImportRows } from "./product-import-dedup";
import { calculateListingDate } from "../products/listing-date";
import { upsertHistories } from "./history-upsert";
import { productMetadataQuery } from "./product-metadata";
import { BoundedWorkQueue } from "../common/bounded-work-queue";
import { getPerformanceConfig } from "../common/performance-config";
import { parseWorkbookFile } from "./workbook-worker";
import { MAX_BATCH_ROWS } from "./workbook-limits";
import { normalizeImportFilename } from "./import-filename";
import { isSevenDayPeriod, parseCategoryName, NO_THIRD_LEVEL_CATEGORY } from "./metric-parser";

type UploadedFile = Express.Multer.File;
type RowWithFile = { row: ParsedImportRow; fileId: string; fileName: string };
type SearchRowWithFile = { row: ParsedSearchImportRow; fileId: string; fileName: string };
const PRODUCT_PREVIEW_VERSION = 2;
const PRODUCT_PREVIEW_SUFFIX = ".preview.json";

function sha256(buffer: Buffer) { return createHash("sha256").update(buffer).digest("hex"); }
function dayKey(date: Date) { return date.toISOString().slice(0, 10); }
function historyData(item: RowWithFile): Prisma.ProductHistoryCreateManyInput {
  const { row, fileId, fileName } = item;
  return {
    productId: row.productId, boardType: row.boardType, weekStart: row.weekStart, weekEnd: row.weekEnd, rawPeriod: row.rawPeriod,
    categoryName: row.categoryName, categoryLevel1: row.categoryLevel1,
    categoryLevel2: row.categoryLevel2, categoryLevel3: row.categoryLevel3,
    rank: row.rank, trend: row.trend,
    visitorRaw: row.visitor.raw, visitorMin: row.visitor.min, visitorMax: row.visitor.max, visitorMedian: row.visitor.median,
    buyerRaw: row.buyer.raw, buyerMin: row.buyer.min, buyerMax: row.buyer.max, buyerMedian: row.buyer.median,
    cartRaw: row.cart.raw, cartMin: row.cart.min, cartMax: row.cart.max, cartMedian: row.cart.median,
    productKeyword: row.productKeyword,
    exportTime: row.exportTime, sourceFileId: fileId, sourceFileName: row.sourceName || fileName,
    sourceRowNumber: row.sourceRowNumber,
  };
}

function searchBusinessKey(row: ParsedSearchImportRow) {
  return JSON.stringify([row.searchTerm, row.categoryName, row.searchTermType, row.boardType, row.dimension, dayKey(row.searchDate)]);
}

function searchHistoryData(item: SearchRowWithFile): Prisma.SearchTermHistoryCreateManyInput {
  const { row, fileId, fileName } = item;
  return {
    searchTerm: row.searchTerm,
    categoryName: row.categoryName,
    categoryLevel1: row.categoryLevel1,
    categoryLevel2: row.categoryLevel2,
    categoryLevel3: row.categoryLevel3,
    classificationName: row.classificationName,
    searchTermType: row.searchTermType,
    boardType: row.boardType,
    dimension: row.dimension,
    searchDate: row.searchDate,
    rank: row.rank,
    searchPeopleRaw: row.searchPeople.raw,
    searchPeopleMin: row.searchPeople.min,
    searchPeopleMax: row.searchPeople.max,
    searchPeopleMedian: row.searchPeople.median,
    clickRate: row.clickRate,
    paymentConversionRate: row.paymentConversionRate,
    exportTime: row.exportTime,
    sourceFileId: fileId,
    sourceFileName: fileName,
    sourceRowNumber: row.sourceRowNumber,
  };
}

function parseProductImportFileMeta(value: string | null) {
  try {
    const parsed = JSON.parse(value ?? "null");
    return {
      errors: Array.isArray(parsed) ? parsed : Array.isArray(parsed?.errors) ? parsed.errors : [],
      duplicateRows: Array.isArray(parsed) ? 0 : Number.isInteger(parsed?.duplicateRows) ? Math.max(0, parsed.duplicateRows) : 0,
    };
  } catch {
    return { errors: [], duplicateRows: 0 };
  }
}

export async function readProductPreviewRows(storagePath: string): Promise<ParsedImportRow[] | null> {
  const artifact = JSON.parse(await readFile(storagePath, "utf8")) as { version?: number; rows?: Array<Record<string, unknown>> };
  if (artifact.version === 1) return null;
  if (artifact.version !== PRODUCT_PREVIEW_VERSION || !Array.isArray(artifact.rows)) {
    throw new Error("商品榜单预览归并文件格式无效，请重新上传并预览。");
  }
  return artifact.rows.map((row) => {
    const weekStart = new Date(String(row.weekStart));
    const weekEnd = new Date(String(row.weekEnd));
    if (!isSevenDayPeriod(weekStart, weekEnd)) throw new Error("商品榜单预览包含非周周期，请重新上传并预览。");
    const category = typeof row.categoryLevel3 === "string" ? null : parseCategoryName(row.categoryName);
    return {
      ...row,
      ...(category ? {
        categoryLevel1: category.level1,
        categoryLevel2: category.level2,
        categoryLevel3: category.level3,
      } : {
        categoryLevel3: typeof row.categoryLevel3 === "string" ? row.categoryLevel3 : NO_THIRD_LEVEL_CATEGORY,
      }),
      weekStart,
      weekEnd,
      exportTime: row.exportTime ? new Date(String(row.exportTime)) : null,
    };
  }) as unknown as ParsedImportRow[];
}

@Injectable()
export class ImportsService implements OnModuleInit, OnModuleDestroy {
  private processing = new Set<string>();
  private readonly previewQueue = new BoundedWorkQueue(10, getPerformanceConfig().importPreviewConcurrency);
  private draining = false;
  private stopped = false;
  private timer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.prisma.importBatch.updateMany({ where: { status: "PROCESSING" }, data: { status: "QUEUED" } });
    await this.prisma.importFile.updateMany({ where: { status: { in: ["PROCESSING", "COMPLETED"] }, batch: { status: "QUEUED" } }, data: { status: "PREVIEW" } });
    this.schedule(0);
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(delay: number) {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.drain();
    }, delay);
    this.timer.unref();
  }

  private async drain() {
    if (this.stopped || this.draining) return;
    this.draining = true;
    try {
      while (!this.stopped) {
        const batch = await this.prisma.importBatch.findFirst({
          where: { status: "QUEUED" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true },
        });
        if (!batch) break;
        await this.processBatch(batch.id);
      }
    } catch (error) {
      console.error("导入任务调度失败：", error instanceof Error ? error.message : "未知错误");
    } finally {
      this.draining = false;
      this.schedule(2000);
    }
  }

  async createPreview(files: UploadedFile[], operatorId: string, importKind: ImportKind = ImportKind.PRODUCT_BOARD) {
    return this.previewQueue.run(async () => {
      const normalizedFiles = files.map((file) => ({ ...file, originalname: normalizeImportFilename(file.originalname) }));
      if (importKind === ImportKind.SEARCH_BOARD) return this.createSearchPreview(normalizedFiles, operatorId);
      if (importKind === ImportKind.DOUYIN_SHORT_VIDEO_BOARD) return this.createDouyinPreview(normalizedFiles, operatorId);
      return this.createProductPreview(normalizedFiles, operatorId);
    });
  }

  private async createSearchPreview(files: UploadedFile[], operatorId: string) {
    const batch = await this.prisma.importBatch.create({ data: { operatorId, importKind: ImportKind.SEARCH_BOARD, totalFiles: files.length } });
    const seenHashes = new Set<string>();
    const previewRows: Array<Record<string, unknown>> = [];
    const fileSummaries: Array<Record<string, unknown>> = [];
    let totalRows = 0;
    let errorRows = 0;

    for (const file of files) {
      const hash = sha256(await readFile(file.path));
      let parsed: SearchImportParseResult | null = null;
      let parseError: string | null = null;
      try {
        parsed = await parseWorkbookFile(file.path, "search");
        if (totalRows + parsed.rowCount > MAX_BATCH_ROWS) throw new Error("单批不能超过25万行，请分批上传。");
      } catch (error) {
        parsed = null;
        parseError = error instanceof Error ? error.message : "搜索榜单 Excel 文件解析失败。";
      }
      const previous = seenHashes.has(hash) || Boolean(await this.prisma.importFile.findFirst({
        where: { sha256: hash, status: "COMPLETED", batch: { importKind: ImportKind.SEARCH_BOARD } },
        select: { id: true },
      }));
      seenHashes.add(hash);
      const status: ImportFileStatus = parseError ? "FAILED" : previous ? "DUPLICATE" : "PREVIEW";
      const rowCount = parsed?.rowCount ?? 0;
      const rowErrors = parsed?.errors ?? [];
      totalRows += rowCount;
      errorRows += rowErrors.length;
      const record = await this.prisma.importFile.create({
        data: {
          batchId: batch.id,
          originalName: file.originalname,
          sha256: hash,
          fileSize: BigInt(file.size),
          sheetName: parsed?.sheetName,
          periodStart: parsed?.periodStart,
          periodEnd: parsed?.periodEnd,
          searchCategoryName: parsed?.searchCategoryName,
          searchTermType: parsed?.searchTermType,
          searchBoardType: parsed?.searchBoardType,
          dimension: parsed?.dimension,
          rowCount,
          errorCount: rowErrors.length,
          status,
          storagePath: file.path,
          errorsJson: JSON.stringify({ parseError, errors: rowErrors.slice(0, 200) }),
        },
      });
      if (parsed && !previous) {
        for (const row of parsed.rows.slice(0, Math.max(0, 20 - previewRows.length))) {
          previewRows.push({
            searchTerm: row.searchTerm,
            categoryName: row.categoryName,
            categoryLevel1: row.categoryLevel1,
            categoryLevel2: row.categoryLevel2,
            categoryLevel3: row.categoryLevel3,
            classificationName: row.classificationName,
            searchTermType: row.searchTermType,
            boardType: row.boardType,
            dimension: row.dimension,
            searchDate: dayKey(row.searchDate),
            rank: row.rank,
            searchPeople: row.searchPeople,
          });
        }
      }
      fileSummaries.push({
        id: record.id,
        originalName: record.originalName,
        status,
        sheetName: record.sheetName,
        periodStart: record.periodStart ? dayKey(record.periodStart) : null,
        periodEnd: record.periodEnd ? dayKey(record.periodEnd) : null,
        searchCategoryName: record.searchCategoryName,
        searchTermType: record.searchTermType,
        searchBoardType: record.searchBoardType,
        dimension: record.dimension,
        rowCount,
        validRows: previous ? 0 : parsed?.rows.length ?? 0,
        errorCount: rowErrors.length,
        parseError,
        errors: rowErrors.slice(0, 20),
      });
    }

    await this.prisma.importBatch.update({ where: { id: batch.id }, data: { totalRows, errorRows } });
    return {
      batchId: batch.id,
      importKind: ImportKind.SEARCH_BOARD,
      status: "PREVIEW",
      totalFiles: files.length,
      totalRows,
      validRows: fileSummaries.reduce((sum, item) => sum + (item.status === "PREVIEW" ? Number(item.validRows ?? 0) : 0), 0),
      errorRows,
      duplicateFiles: fileSummaries.filter((item) => item.status === "DUPLICATE").length,
      files: fileSummaries,
      previewRows,
    };
  }

  private async createDouyinPreview(files: UploadedFile[], operatorId: string) {
    const batch = await this.prisma.importBatch.create({
      data: { operatorId, importKind: ImportKind.DOUYIN_SHORT_VIDEO_BOARD, totalFiles: files.length },
    });
    const seenHashes = new Set<string>();
    const fileItems: Array<{
      id: string;
      originalName: string;
      originalPath: string;
      status: ImportFileStatus;
      parsed: import("./douyin-short-video-parser").DouyinImportParseResult | null;
      parseError: string | null;
      rowCount: number;
      rowErrors: Array<{ row: number; productId?: string; message: string }>;
    }> = [];
    const candidates: DouyinRowWithFile[] = [];
    const fileSummaries: Array<Record<string, unknown>> = [];
    let totalRows = 0;
    let errorRows = 0;

    for (const file of files) {
      const hash = sha256(await readFile(file.path));
      let parsed: import("./douyin-short-video-parser").DouyinImportParseResult | null = null;
      let parseError: string | null = null;
      try {
        parsed = await parseWorkbookFile(file.path, "douyin");
        if (totalRows + parsed.rowCount > MAX_BATCH_ROWS) throw new Error("单批不能超过25万行，请分批上传。");
      } catch (error) {
        parsed = null;
        parseError = error instanceof Error ? error.message : "抖音短视频榜 Excel 文件解析失败。";
      }
      const previous = seenHashes.has(hash) || Boolean(await this.prisma.importFile.findFirst({
        where: {
          sha256: hash,
          status: "COMPLETED",
          batch: { importKind: ImportKind.DOUYIN_SHORT_VIDEO_BOARD },
        },
        select: { id: true },
      }));
      seenHashes.add(hash);
      const status: ImportFileStatus = parseError ? "FAILED" : previous ? "DUPLICATE" : "PREVIEW";
      const rowCount = parsed?.rowCount ?? 0;
      const rowErrors = parsed?.errors ?? [];
      totalRows += rowCount;
      errorRows += rowErrors.length;
      const record = await this.prisma.importFile.create({
        data: {
          batchId: batch.id,
          originalName: file.originalname,
          sha256: hash,
          fileSize: BigInt(file.size),
          sheetName: parsed?.sheetName,
          weekStart: parsed?.weekStart,
          weekEnd: parsed?.weekEnd,
          categoryName: parsed?.categoryName,
          rowCount,
          errorCount: rowErrors.length,
          status,
          storagePath: file.path,
          errorsJson: JSON.stringify({ parseError, errors: rowErrors.slice(0, 200) }),
        },
      });
      if (parsed && !previous) {
        for (const row of parsed.rows) candidates.push({ row, fileId: record.id, fileName: file.originalname });
      }
      fileItems.push({
        id: record.id,
        originalName: file.originalname,
        originalPath: file.path,
        status,
        parsed,
        parseError,
        rowCount,
        rowErrors,
      });
    }

    const retained = new Map<string, DouyinRowWithFile>();
    const duplicateCountsByFile = new Map<string, number>();
    for (const item of candidates) {
      const key = douyinBusinessKey(item.row);
      const previous = retained.get(key);
      if (previous) duplicateCountsByFile.set(previous.fileId, (duplicateCountsByFile.get(previous.fileId) ?? 0) + 1);
      retained.set(key, item);
    }
    const rowsByFile = new Map<string, import("./douyin-short-video-parser").ParsedDouyinImportRow[]>();
    for (const item of retained.values()) {
      const rows = rowsByFile.get(item.fileId) ?? [];
      rows.push(item.row);
      rowsByFile.set(item.fileId, rows);
    }

    for (const item of fileItems) {
      const duplicateRows = duplicateCountsByFile.get(item.id) ?? 0;
      const retainedRows = item.status === "PREVIEW" ? rowsByFile.get(item.id) ?? [] : [];
      if (item.status === "PREVIEW") {
        const previewPath = `${item.originalPath}.douyin.preview.json`;
        await writeFile(previewPath, JSON.stringify({ version: 1, rows: retainedRows }), "utf8");
        await this.prisma.importFile.update({
          where: { id: item.id },
          data: {
            storagePath: previewPath,
            errorsJson: JSON.stringify({ parseError: item.parseError, errors: item.rowErrors.slice(0, 200), duplicateRows }),
          },
        });
      }
      fileSummaries.push({
        id: item.id,
        originalName: item.originalName,
        status: item.status,
        sheetName: item.parsed?.sheetName ?? null,
        weekStart: item.parsed?.weekStart ? dayKey(item.parsed.weekStart) : null,
        weekEnd: item.parsed?.weekEnd ? dayKey(item.parsed.weekEnd) : null,
        categoryName: item.parsed?.categoryName ?? null,
        scopeCount: item.parsed?.scopeCount ?? 0,
        rowCount: item.rowCount,
        validRows: retainedRows.length,
        duplicateRows,
        errorCount: item.rowErrors.length,
        parseError: item.parseError,
        errors: item.rowErrors.slice(0, 20),
      });
    }

    const previewRows = [...retained.values()].slice(0, 20).map(({ row }) => ({
      scopeKey: row.scopeKey,
      productId: row.productId,
      productName: row.productName,
      categoryName: row.categoryName,
      weekStart: dayKey(row.weekStart),
      weekEnd: dayKey(row.weekEnd),
      rank: row.rank,
      productPriceBand: row.productPriceBand,
      dealAmount: row.dealAmount,
      clickPeople: row.clickPeople,
      orderCount: row.orderCount,
    }));
    const duplicateRows = [...duplicateCountsByFile.values()].reduce((sum, value) => sum + value, 0);
    await this.prisma.importBatch.update({
      where: { id: batch.id },
      data: { totalRows, errorRows, duplicateRows },
    });
    return {
      batchId: batch.id,
      importKind: ImportKind.DOUYIN_SHORT_VIDEO_BOARD,
      status: "PREVIEW",
      totalFiles: files.length,
      totalRows,
      validRows: fileSummaries.reduce((sum, item) => sum + (item.status === "PREVIEW" ? Number(item.validRows ?? 0) : 0), 0),
      duplicateRows,
      errorRows,
      duplicateFiles: fileSummaries.filter((item) => item.status === "DUPLICATE").length,
      files: fileSummaries,
      previewRows,
    };
  }

  private async createProductPreview(files: UploadedFile[], operatorId: string) {
    const batch = await this.prisma.importBatch.create({ data: { operatorId, totalFiles: files.length } });
    const seenHashes = new Set<string>();
    const fileItems: Array<{
      id: string;
      originalName: string;
      originalPath: string;
      status: ImportFileStatus;
      parsed: ImportParseResult | null;
      parseError: string | null;
      rowCount: number;
      rowErrors: Array<{ row: number; productId?: string; message: string }>;
    }> = [];
    const fileSummaries: Array<Record<string, unknown>> = [];
    const candidates: RowWithFile[] = [];
    let totalRows = 0;
    let errorRows = 0;

    for (const file of files) {
      const hash = sha256(await readFile(file.path));
      let parsed: ImportParseResult | null = null;
      let parseError: string | null = null;
      try {
        parsed = await parseWorkbookFile(file.path, "product");
        if (totalRows + parsed.rowCount > MAX_BATCH_ROWS) throw new Error("单批不能超过25万行，请分批上传。");
      } catch (error) {
        parsed = null;
        parseError = error instanceof Error ? error.message : "Excel 文件解析失败。";
      }
      const previous = seenHashes.has(hash) || Boolean(await this.prisma.importFile.findFirst({ where: { sha256: hash, status: "COMPLETED" }, select: { id: true } }));
      seenHashes.add(hash);
      const status: ImportFileStatus = parsed?.rows.length ? (previous ? "DUPLICATE" : "PREVIEW") : "FAILED";
      const rowCount = parsed?.rowCount ?? 0;
      const rowErrors = parsed?.errors ?? [];
      totalRows += rowCount;
      errorRows += rowErrors.length;
      const record = await this.prisma.importFile.create({
        data: {
          batchId: batch.id, originalName: file.originalname, sha256: hash, fileSize: BigInt(file.size),
          boardType: parsed?.boardType ?? null,
          sheetName: parsed?.sheetName, weekStart: parsed?.weekStart, weekEnd: parsed?.weekEnd,
          categoryName: parsed?.categoryName, rowCount, errorCount: rowErrors.length, status,
          storagePath: file.path, sourceName: parsed?.sourceNames.join("；") || null,
          errorsJson: JSON.stringify({ parseError, errors: rowErrors.slice(0, 200) }),
        },
      });
      if (parsed && status === "PREVIEW") {
        for (const row of parsed.rows) candidates.push({ row, fileId: record.id, fileName: file.originalname });
      }
      fileItems.push({
        id: record.id, originalName: file.originalname, originalPath: file.path, status,
        parsed, parseError, rowCount, rowErrors,
      });
    }

    const deduplicated = deduplicateProductImportRows(candidates);
    const rowsByFile = new Map<string, ParsedImportRow[]>();
    for (const item of deduplicated.rows) {
      const rows = rowsByFile.get(item.fileId) ?? [];
      rows.push(item.row);
      rowsByFile.set(item.fileId, rows);
    }

    for (const item of fileItems) {
      const duplicateRows = deduplicated.duplicateCountsByFile.get(item.id) ?? 0;
      const retainedRows = item.status === "PREVIEW" ? rowsByFile.get(item.id) ?? [] : [];
      if (item.status === "PREVIEW") {
        const previewPath = `${item.originalPath}${PRODUCT_PREVIEW_SUFFIX}`;
        await writeFile(previewPath, JSON.stringify({ version: PRODUCT_PREVIEW_VERSION, rows: retainedRows }), "utf8");
        await this.prisma.importFile.update({
          where: { id: item.id },
          data: {
            storagePath: previewPath,
            errorsJson: JSON.stringify({ parseError: item.parseError, errors: item.rowErrors.slice(0, 200), duplicateRows }),
          },
        });
      }
      fileSummaries.push({
        id: item.id, originalName: item.originalName, status: item.status, sheetName: item.parsed?.sheetName ?? null,
        boardType: item.parsed?.boardType ?? null,
        weekStart: item.parsed?.weekStart ? dayKey(item.parsed.weekStart) : null,
        weekEnd: item.parsed?.weekEnd ? dayKey(item.parsed.weekEnd) : null,
        categoryName: item.parsed?.categoryName ?? null, rowCount: item.rowCount, validRows: retainedRows.length,
        duplicateRows, errorCount: item.rowErrors.length, parseError: item.parseError, errors: item.rowErrors.slice(0, 20),
      });
    }

    const previewRows = deduplicated.rows.slice(0, 20).map(({ row }) => ({
      boardType: row.boardType,
      productId: row.productId, productName: row.productName, categoryName: row.categoryName,
      categoryLevel1: row.categoryLevel1, categoryLevel2: row.categoryLevel2, categoryLevel3: row.categoryLevel3,
      weekStart: dayKey(row.weekStart), weekEnd: dayKey(row.weekEnd), rank: row.rank, visitor: row.visitor, buyer: row.buyer,
    }));
    await this.prisma.importBatch.update({
      where: { id: batch.id },
      data: { totalRows, errorRows, duplicateRows: deduplicated.duplicateRows },
    });
    return {
      batchId: batch.id, status: "PREVIEW", totalFiles: files.length, totalRows,
      validRows: fileSummaries.reduce((sum, item) => sum + (item.status === "PREVIEW" ? Number(item.validRows ?? 0) : 0), 0),
      duplicateRows: deduplicated.duplicateRows,
      errorRows, duplicateFiles: fileSummaries.filter((item) => item.status === "DUPLICATE").length,
      files: fileSummaries, previewRows,
    };
  }

  async confirm(batchId: string) {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new NotFoundException("导入批次不存在。");
    if (batch.status !== "PREVIEW") throw new BadRequestException("该批次已经提交或处理，不能重复确认。");
    const validFiles = await this.prisma.importFile.count({ where: { batchId, status: "PREVIEW" } });
    if (!validFiles) throw new BadRequestException("批次中没有可导入的有效文件。");
    const claimed = await this.prisma.importBatch.updateMany({ where: { id: batchId, status: "PREVIEW" }, data: { status: "QUEUED" } });
    if (!claimed.count) throw new BadRequestException("该批次已经提交或处理，不能重复确认。");
    this.schedule(0);
    return { batchId, status: "QUEUED", message: "导入任务已加入队列。" };
  }

  async listBatches(importKind?: ImportKind) {
    const batches = await this.prisma.importBatch.findMany({
      where: importKind ? { importKind } : undefined,
      take: 50, orderBy: { createdAt: "desc" },
      include: { files: { select: { id: true, originalName: true, boardType: true, weekStart: true, weekEnd: true, periodStart: true, periodEnd: true, categoryName: true, searchCategoryName: true, searchTermType: true, searchBoardType: true, dimension: true, rowCount: true, importedCount: true, errorCount: true, status: true } } },
    });
    return batches.map((batch) => ({
      ...batch,
      files: batch.files.map((file) => ({ ...file, originalName: normalizeImportFilename(file.originalName) })),
    }));
  }

  async getBatch(batchId: string) {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId }, include: { files: true } });
    if (!batch) throw new NotFoundException("导入批次不存在。");
    return { ...batch, files: batch.files.map((file) => ({ ...file, originalName: normalizeImportFilename(file.originalName), fileSize: file.fileSize.toString() })) };
  }

  private async processSearchBatch(batch: Prisma.ImportBatchGetPayload<{ include: { files: true } }>) {
    await this.prisma.importBatch.update({ where: { id: batch.id }, data: { status: "PROCESSING", startedAt: new Date() } });

    const allRows: SearchRowWithFile[] = [];
    const fileErrors = new Map<string, Array<{ row: number; searchTerm?: string; message: string }>>();
    const fileValidCounts = new Map<string, number>();
    let errorRows = 0;
    let duplicateRows = 0;

    for (const file of batch.files) {
      if (file.status === "DUPLICATE") {
        duplicateRows += file.rowCount;
        continue;
      }
      if (file.status !== "PREVIEW") continue;
      await this.prisma.importFile.update({ where: { id: file.id }, data: { status: "PROCESSING" } });
      const parsed = await parseWorkbookFile(file.storagePath, "search");
      fileErrors.set(file.id, parsed.errors);
      errorRows += parsed.errors.length;
      fileValidCounts.set(file.id, parsed.rows.length);
      if (allRows.length + parsed.rows.length > MAX_BATCH_ROWS) throw new Error("单批不能超过25万行，请分批上传。");
      for (const row of parsed.rows) allRows.push({ row, fileId: file.id, fileName: normalizeImportFilename(file.originalName) });
    }

    if (allRows.length) {
      await this.prisma.category.createMany({
        data: buildCategoryRegistryRows(allRows.map(({ row }) => row)),
        skipDuplicates: true,
      });
    }

    const retained = new Map<string, SearchRowWithFile>();
    for (const item of allRows) {
      const key = searchBusinessKey(item.row);
      const current = retained.get(key);
      if (!current) retained.set(key, item);
      else {
        duplicateRows += 1;
        if (item.row.exportTime && (!current.row.exportTime || item.row.exportTime > current.row.exportTime)) retained.set(key, item);
      }
    }
    const written = await upsertHistories(this.prisma, "search", [...retained.values()].map(searchHistoryData));
    const createdHistories = written.created;
    const updatedHistories = written.updated;
    const fileImportedCounts = written.fileCounts;
    duplicateRows += written.duplicates;

    for (const file of batch.files) {
      if (file.status !== "PREVIEW") continue;
      const errors = fileErrors.get(file.id) ?? [];
      const validCount = fileValidCounts.get(file.id) ?? 0;
      await this.prisma.importFile.update({
        where: { id: file.id },
        data: {
          status: validCount ? "COMPLETED" : "FAILED",
          importedCount: fileImportedCounts.get(file.id) ?? 0,
          errorCount: errors.length,
          errorsJson: JSON.stringify({ parseError: null, errors: errors.slice(0, 200) }),
        },
      });
    }

    const importedRows = createdHistories + updatedHistories;
    await this.prisma.importBatch.update({
      where: { id: batch.id },
      data: {
        status: importedRows || duplicateRows ? "COMPLETED" : "FAILED",
        importedRows,
        duplicateRows,
        errorRows,
        newProducts: 0,
        createdHistories,
        updatedHistories,
        errorSummary: errorRows ? "有 " + errorRows + " 行搜索词数据未通过校验，详情请查看各文件错误明细。" : null,
        completedAt: new Date(),
      },
    });
  }

  private async processDouyinBatch(batch: Prisma.ImportBatchGetPayload<{ include: { files: true } }>) {
    await this.prisma.importBatch.update({ where: { id: batch.id }, data: { status: "PROCESSING", startedAt: new Date() } });
    const allRows: DouyinRowWithFile[] = [];
    const fileErrors = new Map<string, Array<{ row: number; productId?: string; message: string }>>();
    const fileValidCounts = new Map<string, number>();
    const fileErrorCounts = new Map<string, number>();
    const fileDuplicateCounts = new Map<string, number>();
    let errorRows = 0;
    let duplicateRows = 0;

    for (const file of batch.files) {
      if (file.status === "DUPLICATE") {
        duplicateRows += file.rowCount;
        continue;
      }
      if (file.status !== "PREVIEW") continue;
      await this.prisma.importFile.update({ where: { id: file.id }, data: { status: "PROCESSING" } });
      const rows = await readDouyinPreviewRows(file.storagePath);
      if (allRows.length + rows.length > MAX_BATCH_ROWS) throw new Error("单批不能超过25万行，请分批上传。");
      const meta = parseDouyinImportFileMeta(file.errorsJson);
      fileErrors.set(file.id, meta.errors);
      fileErrorCounts.set(file.id, file.errorCount);
      fileDuplicateCounts.set(file.id, meta.duplicateRows);
      errorRows += file.errorCount;
      duplicateRows += meta.duplicateRows;
      fileValidCounts.set(file.id, rows.length);
      for (const row of rows) allRows.push({ row, fileId: file.id, fileName: normalizeImportFilename(file.originalName) });
    }

    const retained = new Map<string, DouyinRowWithFile>();
    for (const item of allRows) {
      const key = douyinBusinessKey(item.row);
      const previous = retained.get(key);
      if (previous) {
        duplicateRows += 1;
        fileDuplicateCounts.set(previous.fileId, (fileDuplicateCounts.get(previous.fileId) ?? 0) + 1);
      }
      retained.set(key, item);
    }
    const rowsToWrite = [...retained.values()];
    fileValidCounts.clear();
    for (const item of rowsToWrite) fileValidCounts.set(item.fileId, (fileValidCounts.get(item.fileId) ?? 0) + 1);

    let newProducts = 0;
    let createdHistories = 0;
    let updatedHistories = 0;
    const fileImportedCounts = new Map<string, number>();

    if (rowsToWrite.length) {
      const productById = new Map<string, import("./douyin-short-video-parser").ParsedDouyinImportRow>();
      for (const item of rowsToWrite) {
        const current = productById.get(item.row.productId);
        if (!current || item.row.weekStart > current.weekStart ||
          (item.row.weekStart.getTime() === current.weekStart.getTime() && item.row.categoryPath.length >= current.categoryPath.length)) {
          productById.set(item.row.productId, item.row);
        }
      }
      const productIds = [...productById.keys()];
      const productRows = [...productById.values()];
      for (let index = 0; index < productRows.length; index += 1000) {
        const result = await this.prisma.douyinProduct.createMany({
          data: productRows.slice(index, index + 1000).map((row) => ({
            productId: row.productId,
            productName: row.productName,
            productUrl: row.productUrl,
            shopId: row.shopId,
            shopName: row.shopName,
            imageUrl: row.imageUrl,
          })),
          skipDuplicates: true,
        });
        newProducts += result.count;
      }
      await this.prisma.$executeRaw(douyinProductMetadataQuery(productRows));

      const categoryPaths = new Map<string, { name: string; fullPath: string; depth: number; parentPath: string | null; pathKey: string }>();
      for (const { row } of rowsToWrite) {
        const parts: string[] = [];
        for (const name of row.categoryPath) {
          parts.push(name);
          const fullPath = parts.join(" / ");
          categoryPaths.set(fullPath, {
            name,
            fullPath,
            depth: parts.length,
            parentPath: parts.length > 1 ? parts.slice(0, -1).join(" / ") : null,
            pathKey: createHash("sha256").update(fullPath, "utf8").digest("hex"),
          });
        }
      }
      const categoryIdByPath = new Map<string, string>();
      const orderedCategories = [...categoryPaths.values()].sort((a, b) => a.depth - b.depth || a.fullPath.localeCompare(b.fullPath));
      for (const category of orderedCategories) {
        const parentId = category.parentPath ? categoryIdByPath.get(category.parentPath) ?? null : null;
        const saved = await this.prisma.douyinCategory.upsert({
          where: { pathKey: category.pathKey },
          create: { name: category.name, fullPath: category.fullPath, pathKey: category.pathKey, depth: category.depth, parentId },
          update: { name: category.name, fullPath: category.fullPath, depth: category.depth, parentId },
          select: { id: true },
        });
        categoryIdByPath.set(category.fullPath, saved.id);
      }

      const scopeByKey = new Map<string, string>();
      for (const { row } of rowsToWrite) {
        if (scopeByKey.has(row.scopeKey)) continue;
        const categoryId = categoryIdByPath.get(row.categoryName);
        if (!categoryId) throw new Error(`无法建立抖音类目节点：${row.categoryName}`);
        const scope = await this.prisma.douyinBoardScope.upsert({
          where: { scopeKey: row.scopeKey },
          create: {
            scopeKey: row.scopeKey,
            boardType: "SHORT_VIDEO",
            categoryPath: row.categoryName,
            categoryId,
            brandType: row.brandType,
            priceBandFilter: row.priceBandFilter,
            productNameFilter: row.productNameFilter,
          },
          update: {
            categoryPath: row.categoryName,
            categoryId,
            brandType: row.brandType,
            priceBandFilter: row.priceBandFilter,
            productNameFilter: row.productNameFilter,
          },
          select: { id: true },
        });
        scopeByKey.set(row.scopeKey, scope.id);
      }

      const historyRows = rowsToWrite.map((item) => {
        const scopeId = scopeByKey.get(item.row.scopeKey);
        const categoryId = categoryIdByPath.get(item.row.categoryName);
        if (!scopeId || !categoryId) throw new Error("抖音榜单范围或类目映射缺失。");
        return { ...item, scopeId, categoryId };
      });
      for (let index = 0; index < historyRows.length; index += 500) {
        const chunk = historyRows.slice(index, index + 500);
        const written = await this.prisma.$queryRaw<Array<{ fileId: string | null; inserted: boolean }>>(
          douyinHistoryUpsertQuery(chunk),
        );
        createdHistories += written.filter((row) => row.inserted).length;
        updatedHistories += written.filter((row) => !row.inserted).length;
        for (const row of written) {
          if (row.fileId) fileImportedCounts.set(row.fileId, (fileImportedCounts.get(row.fileId) ?? 0) + 1);
        }
      }

      const importedProductsSql = Prisma.sql`imported_products AS (
        SELECT jsonb_array_elements_text(${JSON.stringify(productIds)}::jsonb) AS "商品ID"
      )`;
      await this.prisma.$executeRaw(Prisma.sql`
        WITH ${importedProductsSql},
        counts AS (
          SELECT h."商品ID", COUNT(DISTINCT h."周开始日期")::int AS week_count
          FROM "抖音商品上榜历史表" h
          WHERE h."商品ID" IN (SELECT "商品ID" FROM imported_products)
          GROUP BY h."商品ID"
        ),
        latest AS (
          SELECT DISTINCT ON (h."商品ID")
            h."商品ID", h."榜单范围ID", h."类目ID", h."周开始日期", h."周结束日期",
            h."排名", h."排名变化", h."商品价格带",
            h."成交金额原值", h."成交金额下限", h."成交金额上限", h."成交金额中值",
            h."商品点击人数原值", h."商品点击人数下限", h."商品点击人数上限", h."商品点击人数中值",
            h."成交订单数原值", h."成交订单数下限", h."成交订单数上限", h."成交订单数中值"
          FROM "抖音商品上榜历史表" h
          INNER JOIN "抖音类目表" c ON c."类目ID" = h."类目ID"
          WHERE h."商品ID" IN (SELECT "商品ID" FROM imported_products)
          ORDER BY h."商品ID", h."周开始日期" DESC, c."层级" DESC, h."导入时间" DESC, h."榜单范围ID" ASC
        )
        INSERT INTO "抖音商品榜单统计表" (
          "商品ID", "最近榜单范围ID", "最近类目ID", "最近上榜日期", "最近上榜结束日期",
          "最近排名", "最近排名变化", "最近商品价格带",
          "最近成交金额原值", "最近成交金额下限", "最近成交金额上限", "最近成交金额中值",
          "最近商品点击人数原值", "最近商品点击人数下限", "最近商品点击人数上限", "最近商品点击人数中值",
          "最近成交订单数原值", "最近成交订单数下限", "最近成交订单数上限", "最近成交订单数中值",
          "历史上榜周数", "更新时间"
        )
        SELECT
          l."商品ID", l."榜单范围ID", l."类目ID", l."周开始日期", l."周结束日期",
          l."排名", l."排名变化", l."商品价格带",
          l."成交金额原值", l."成交金额下限", l."成交金额上限", l."成交金额中值",
          l."商品点击人数原值", l."商品点击人数下限", l."商品点击人数上限", l."商品点击人数中值",
          l."成交订单数原值", l."成交订单数下限", l."成交订单数上限", l."成交订单数中值",
          c.week_count, now()
        FROM latest l JOIN counts c ON c."商品ID" = l."商品ID"
        ON CONFLICT ("商品ID") DO UPDATE SET
          "最近榜单范围ID" = EXCLUDED."最近榜单范围ID",
          "最近类目ID" = EXCLUDED."最近类目ID",
          "最近上榜日期" = EXCLUDED."最近上榜日期",
          "最近上榜结束日期" = EXCLUDED."最近上榜结束日期",
          "最近排名" = EXCLUDED."最近排名",
          "最近排名变化" = EXCLUDED."最近排名变化",
          "最近商品价格带" = EXCLUDED."最近商品价格带",
          "最近成交金额原值" = EXCLUDED."最近成交金额原值",
          "最近成交金额下限" = EXCLUDED."最近成交金额下限",
          "最近成交金额上限" = EXCLUDED."最近成交金额上限",
          "最近成交金额中值" = EXCLUDED."最近成交金额中值",
          "最近商品点击人数原值" = EXCLUDED."最近商品点击人数原值",
          "最近商品点击人数下限" = EXCLUDED."最近商品点击人数下限",
          "最近商品点击人数上限" = EXCLUDED."最近商品点击人数上限",
          "最近商品点击人数中值" = EXCLUDED."最近商品点击人数中值",
          "最近成交订单数原值" = EXCLUDED."最近成交订单数原值",
          "最近成交订单数下限" = EXCLUDED."最近成交订单数下限",
          "最近成交订单数上限" = EXCLUDED."最近成交订单数上限",
          "最近成交订单数中值" = EXCLUDED."最近成交订单数中值",
          "历史上榜周数" = EXCLUDED."历史上榜周数",
          "更新时间" = now()
      `);
    }

    for (const file of batch.files) {
      if (file.status !== "PREVIEW") continue;
      const errors = fileErrors.get(file.id) ?? [];
      const validCount = fileValidCounts.get(file.id) ?? 0;
      const duplicateCount = fileDuplicateCounts.get(file.id) ?? 0;
      await this.prisma.importFile.update({
        where: { id: file.id },
        data: {
          status: validCount || duplicateCount ? "COMPLETED" : "FAILED",
          importedCount: fileImportedCounts.get(file.id) ?? 0,
          errorCount: fileErrorCounts.get(file.id) ?? errors.length,
          errorsJson: JSON.stringify({ parseError: null, errors: errors.slice(0, 200), duplicateRows: duplicateCount }),
        },
      });
    }

    const importedRows = createdHistories + updatedHistories;
    await this.prisma.importBatch.update({
      where: { id: batch.id },
      data: {
        status: importedRows || duplicateRows ? "COMPLETED" : "FAILED",
        importedRows,
        duplicateRows,
        errorRows,
        newProducts,
        createdHistories,
        updatedHistories,
        errorSummary: errorRows ? `有 ${errorRows} 行抖音短视频榜数据未通过校验，详情请查看各文件错误明细。` : null,
        completedAt: new Date(),
      },
    });
  }

  private async processBatch(batchId: string) {
    if (this.processing.has(batchId)) return;
    this.processing.add(batchId);
    try {
      const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId }, include: { files: true } });
      if (!batch || batch.status !== "QUEUED") return;
      if (batch.importKind === ImportKind.SEARCH_BOARD) {
        await this.processSearchBatch(batch);
        return;
      }
      if (batch.importKind === ImportKind.DOUYIN_SHORT_VIDEO_BOARD) {
        await this.processDouyinBatch(batch);
        return;
      }
      await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: "PROCESSING", startedAt: new Date() } });

      let allRows: RowWithFile[] = [];
      const fileErrors = new Map<string, Array<{ row: number; productId?: string; message: string }>>();
      const fileParseErrors = new Map<string, string>();
      const fileValidCounts = new Map<string, number>();
      const fileErrorCounts = new Map<string, number>();
      const fileDuplicateCounts = new Map<string, number>();
      let errorRows = 0;
      let duplicateRows = 0;

      for (const file of batch.files) {
        if (file.status === "DUPLICATE") { duplicateRows += file.rowCount; continue; }
        if (file.status === "FAILED") { errorRows += file.errorCount; continue; }
        if (file.status !== "PREVIEW") continue;
        await this.prisma.importFile.update({ where: { id: file.id }, data: { status: "PROCESSING" } });
        const fileName = normalizeImportFilename(file.originalName);
        const hasPreview = file.storagePath.endsWith(PRODUCT_PREVIEW_SUFFIX);
        let rows: ParsedImportRow[];
        let errors: Array<{ row: number; productId?: string; message: string }>;
        let storedDuplicateRows = 0;
        let fileErrorCount = file.errorCount;
        const meta = parseProductImportFileMeta(file.errorsJson);
        try {
          const savedRows = hasPreview ? await readProductPreviewRows(file.storagePath) : null;
          if (savedRows !== null) {
            rows = savedRows;
            errors = meta.errors;
            storedDuplicateRows = meta.duplicateRows;
          } else {
            // 旧版预览未保存维度，需读取原 Excel 重新校验并参与批次去重。
            const sourcePath = hasPreview ? file.storagePath.slice(0, -PRODUCT_PREVIEW_SUFFIX.length) : file.storagePath;
            const parsed = await parseWorkbookFile(sourcePath, "product");
            rows = parsed.rows;
            errors = parsed.errors;
            fileErrorCount = errors.length;
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Excel 解析失败。";
          fileParseErrors.set(file.id, `「${fileName}」校验失败，请重新上传并预览。${reason}`);
          rows = [];
          errors = meta.errors;
        }
        fileErrors.set(file.id, errors);
        fileErrorCounts.set(file.id, fileErrorCount);
        fileDuplicateCounts.set(file.id, storedDuplicateRows);
        errorRows += fileErrorCount;
        duplicateRows += storedDuplicateRows;
        if (allRows.length + rows.length > MAX_BATCH_ROWS) throw new Error("单批不能超过25万行，请分批上传。");
        for (const row of rows) allRows.push({ row, fileId: file.id, fileName });
      }

      // 新版预览已归并；从原 Excel 重新读取的旧批次仍需整批去重。
      const batchDeduplication = deduplicateProductImportRows(allRows);
      allRows = batchDeduplication.rows;
      duplicateRows += batchDeduplication.duplicateRows;
      for (const [fileId, count] of batchDeduplication.duplicateCountsByFile) {
        fileDuplicateCounts.set(fileId, (fileDuplicateCounts.get(fileId) ?? 0) + count);
      }
      fileValidCounts.clear();
      for (const item of allRows) fileValidCounts.set(item.fileId, (fileValidCounts.get(item.fileId) ?? 0) + 1);

      const productIds = [...new Set(allRows.map((item) => item.row.productId))];
      const metadataByProduct = new Map<string, ParsedImportRow>();
      for (const item of allRows) {
        const current = metadataByProduct.get(item.row.productId);
        if (!current || item.row.weekStart > current.weekStart ||
          (item.row.weekStart.getTime() === current.weekStart.getTime() && (item.row.exportTime?.getTime() ?? 0) > (current.exportTime?.getTime() ?? 0))) {
          metadataByProduct.set(item.row.productId, item.row);
        }
      }

      let newProducts = 0;
      let createdHistories = 0;
      let updatedHistories = 0;
      const fileImportedCounts = new Map<string, number>();
      if (allRows.length) {
        const listingDateByProduct = new Map(
          [...metadataByProduct.values()].map((row) => [row.productId, calculateListingDate(row.productId)] as const),
        );
        const products = [...metadataByProduct.values()].map((row) => ({
          productId: row.productId, productName: row.productName, productUrl: row.productUrl,
          shopName: row.shopName, shopType: row.shopType, imageUrl: row.imageUrl,
          listingDate: listingDateByProduct.get(row.productId)
            ? new Date(`${listingDateByProduct.get(row.productId)}T00:00:00.000Z`)
            : null,
        }));
        for (let i = 0; i < products.length; i += 1000) {
          const result = await this.prisma.product.createMany({ data: products.slice(i, i + 1000), skipDuplicates: true });
          newProducts += result.count;
        }

        const metadataJson = JSON.stringify([...metadataByProduct.values()].map((row) => ({
          "商品ID": row.productId, "商品名称": row.productName, "商品链接": row.productUrl,
          "店铺名称": row.shopName, "店铺类型": row.shopType, "商品图片链接": row.imageUrl,
          "上架日期": listingDateByProduct.get(row.productId),
          "周开始日期": dayKey(row.weekStart), "导出时间": row.exportTime,
        })));
        await this.prisma.$executeRaw(productMetadataQuery(metadataJson));

        const categoryData = buildCategoryRegistryRows(allRows.map(({ row }) => row));
        await this.prisma.category.createMany({ data: categoryData, skipDuplicates: true });

        const written = await upsertHistories(this.prisma, "product", allRows.map(historyData));
        createdHistories = written.created;
        updatedHistories = written.updated;
        duplicateRows += written.duplicates;
        for (const [fileId, count] of written.fileCounts) fileImportedCounts.set(fileId, count);

        const affectedBoardTypes = [...new Set(allRows.map((item) => item.row.boardType))];
        const affectedBoardTypesSql = Prisma.join(affectedBoardTypes.map((value) => Prisma.sql`${value}::"榜单类型"`));
        // Keep one ID parameter per statement, including queries that reuse the
        // imported product set in several CTEs. Large batches exceed bind limits
        // when each ID is interpolated separately.
        const importedProductsSql = Prisma.sql`imported_products AS (
          SELECT jsonb_array_elements_text(${JSON.stringify(productIds)}::jsonb) AS "商品ID"
        )`;
        await this.prisma.$transaction([
          this.prisma.$executeRaw(Prisma.sql`
            WITH ${importedProductsSql}
            DELETE FROM "商品周期连续上榜统计表"
            WHERE "商品ID" IN (SELECT "商品ID" FROM imported_products)
              AND "榜单类型" IN (${affectedBoardTypesSql})
          `),
          this.prisma.$executeRaw(Prisma.sql`
            WITH ${importedProductsSql}, distinct_weeks AS (
              SELECT DISTINCT h."商品ID", h."榜单类型", h."周开始日期"
              FROM "商品上榜历史表" h
              WHERE h."商品ID" IN (SELECT "商品ID" FROM imported_products)
                AND h."榜单类型" IN (${affectedBoardTypesSql})
            ),
            islands AS (
              SELECT
                "商品ID", "榜单类型", "周开始日期",
                "周开始日期" - (ROW_NUMBER() OVER (
                  PARTITION BY "商品ID", "榜单类型" ORDER BY "周开始日期"
                )::integer * 7) AS island_key
              FROM distinct_weeks
            ),
            streaks AS (
              SELECT
                "商品ID", "榜单类型", "周开始日期",
                ROW_NUMBER() OVER (
                  PARTITION BY "商品ID", "榜单类型", island_key ORDER BY "周开始日期"
                )::integer AS consecutive_week_count
              FROM islands
            )
            INSERT INTO "商品周期连续上榜统计表" (
              "商品ID", "榜单类型", "周开始日期", "连续上榜周数", "更新时间"
            )
            SELECT "商品ID", "榜单类型", "周开始日期", consecutive_week_count, now()
            FROM streaks
          `),
        ]);

        await this.prisma.$executeRaw(Prisma.sql`
          WITH ${importedProductsSql}, latest AS (
            SELECT DISTINCT ON (h."商品ID", h."榜单类型") h."商品ID", h."榜单类型", h."周开始日期", h."周结束日期", h."类目名称", h."行业排名",
              h."一级类目", h."二级类目", h."三级类目",
              h."访客数原值", h."访客数下限", h."访客数上限", h."访客数中值",
              h."支付买家数原值", h."支付买家数下限", h."支付买家数上限", h."支付买家数中值"
            FROM "商品上榜历史表" h WHERE h."商品ID" IN (SELECT "商品ID" FROM imported_products)
            ORDER BY h."商品ID", h."榜单类型", h."周开始日期" DESC,
              CASE WHEN h."二级类目" = '无二级类目' THEN 1 ELSE 0 END ASC,
              CASE WHEN h."三级类目" = '无三级类目' THEN 1 ELSE 0 END ASC,
              h."导出时间" DESC NULLS LAST, h."导入时间" DESC, h."类目名称" ASC
          ),
          counts AS (
            SELECT h."商品ID", h."榜单类型", MIN(h."周开始日期") AS first_week, COUNT(*)::int AS record_count,
              COUNT(DISTINCT h."周开始日期")::int AS week_count
            FROM "商品上榜历史表" h WHERE h."商品ID" IN (SELECT "商品ID" FROM imported_products) GROUP BY h."商品ID", h."榜单类型"
          ),
          week_rows AS (
            SELECT DISTINCT h."商品ID", h."榜单类型", h."周开始日期",
              ROW_NUMBER() OVER (PARTITION BY h."商品ID", h."榜单类型" ORDER BY h."周开始日期" DESC) AS rn,
              MAX(h."周开始日期") OVER (PARTITION BY h."商品ID", h."榜单类型") AS latest_week
            FROM "商品上榜历史表" h WHERE h."商品ID" IN (SELECT "商品ID" FROM imported_products)
          ),
          streak AS (
            SELECT "商品ID", "榜单类型", COUNT(*) FILTER (
              WHERE "周开始日期" = latest_week - ((rn - 1) * INTERVAL '7 days')
            )::int AS streak_count
            FROM week_rows GROUP BY "商品ID", "榜单类型"
          )
          INSERT INTO "商品榜单统计表" (
            "商品ID", "榜单类型", "最新类目名称", "最新一级类目", "最新二级类目", "最新三级类目",
            "首次上榜日期", "最近上榜日期", "最近上榜结束日期", "最近行业排名",
            "历史上榜周数", "历史记录条数", "连续上榜周数",
            "最新访客数原值", "最新访客数下限", "最新访客数上限", "最新访客数中值",
            "最新支付买家数原值", "最新支付买家数下限", "最新支付买家数上限", "最新支付买家数中值", "更新时间"
          )
          SELECT
            l."商品ID", l."榜单类型", l."类目名称", l."一级类目", l."二级类目", l."三级类目",
            c.first_week, l."周开始日期", l."周结束日期", l."行业排名",
            c.week_count, c.record_count, COALESCE(s.streak_count, 0),
            l."访客数原值", l."访客数下限", l."访客数上限", l."访客数中值",
            l."支付买家数原值", l."支付买家数下限", l."支付买家数上限", l."支付买家数中值", now()
          FROM latest l
          JOIN counts c ON c."商品ID" = l."商品ID" AND c."榜单类型" = l."榜单类型"
          LEFT JOIN streak s ON s."商品ID" = l."商品ID" AND s."榜单类型" = l."榜单类型"
          ON CONFLICT ("商品ID", "榜单类型") DO UPDATE SET
            "最新类目名称" = EXCLUDED."最新类目名称",
            "最新一级类目" = EXCLUDED."最新一级类目",
            "最新二级类目" = EXCLUDED."最新二级类目",
            "最新三级类目" = EXCLUDED."最新三级类目",
            "首次上榜日期" = EXCLUDED."首次上榜日期",
            "最近上榜日期" = EXCLUDED."最近上榜日期",
            "最近上榜结束日期" = EXCLUDED."最近上榜结束日期",
            "最近行业排名" = EXCLUDED."最近行业排名",
            "历史上榜周数" = EXCLUDED."历史上榜周数",
            "历史记录条数" = EXCLUDED."历史记录条数",
            "连续上榜周数" = EXCLUDED."连续上榜周数",
            "最新访客数原值" = EXCLUDED."最新访客数原值",
            "最新访客数下限" = EXCLUDED."最新访客数下限",
            "最新访客数上限" = EXCLUDED."最新访客数上限",
            "最新访客数中值" = EXCLUDED."最新访客数中值",
            "最新支付买家数原值" = EXCLUDED."最新支付买家数原值",
            "最新支付买家数下限" = EXCLUDED."最新支付买家数下限",
            "最新支付买家数上限" = EXCLUDED."最新支付买家数上限",
            "最新支付买家数中值" = EXCLUDED."最新支付买家数中值",
            "更新时间" = now()
        `);

        await this.prisma.$executeRaw(Prisma.sql`
          WITH ${importedProductsSql}, latest AS (
            SELECT DISTINCT ON (h."商品ID")
              h."商品ID", h."类目名称", h."一级类目", h."二级类目", h."三级类目"
            FROM "商品上榜历史表" h
            WHERE h."商品ID" IN (SELECT "商品ID" FROM imported_products)
            ORDER BY h."商品ID", h."周开始日期" DESC,
              CASE WHEN h."二级类目" = '无二级类目' THEN 1 ELSE 0 END ASC,
              CASE WHEN h."三级类目" = '无三级类目' THEN 1 ELSE 0 END ASC,
              h."导出时间" DESC NULLS LAST, h."导入时间" DESC, h."类目名称" ASC
          )
          UPDATE "商品主表" AS product
          SET "最新类目名称" = latest."类目名称",
              "最新一级类目" = latest."一级类目",
              "最新二级类目" = latest."二级类目",
              "最新三级类目" = latest."三级类目",
              "更新时间" = now()
          FROM latest
          WHERE product."商品ID" = latest."商品ID"
        `);
      }

      for (const file of batch.files) {
        if (file.status !== "PREVIEW") continue;
        const errors = fileErrors.get(file.id) ?? [];
        const validCount = fileValidCounts.get(file.id) ?? 0;
        const duplicateCount = fileDuplicateCounts.get(file.id) ?? 0;
        await this.prisma.importFile.update({ where: { id: file.id }, data: {
          status: validCount || duplicateCount ? "COMPLETED" : "FAILED",
          importedCount: fileImportedCounts.get(file.id) ?? 0,
          errorCount: fileErrorCounts.get(file.id) ?? errors.length,
          errorsJson: JSON.stringify({ parseError: fileParseErrors.get(file.id) ?? null, errors: errors.slice(0, 200), duplicateRows: duplicateCount }),
        } });
      }

      const importedRows = createdHistories + updatedHistories;
      const fileErrorSummary = fileParseErrors.values().next().value;
      await this.prisma.importBatch.update({ where: { id: batchId }, data: {
        status: importedRows || duplicateRows ? "COMPLETED" : "FAILED",
        importedRows, duplicateRows, errorRows, newProducts, createdHistories, updatedHistories,
        errorSummary: fileErrorSummary ?? (errorRows ? `有 ${errorRows} 行数据未通过校验，详情请查看各文件错误明细。` : null),
        completedAt: new Date(),
      } });
    } catch (error) {
      const message = error instanceof Error ? error.message : "导入处理失败。";
      await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: ImportBatchStatus.FAILED, errorSummary: message, completedAt: new Date() } }).catch(() => undefined);
      await this.prisma.importFile.updateMany({ where: { batchId, status: ImportFileStatus.PROCESSING }, data: { status: ImportFileStatus.FAILED } }).catch(() => undefined);
    } finally {
      this.processing.delete(batchId);
    }
  }
}

import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Prisma } from "@prisma/client";
import type { ParsedDouyinImportRow } from "./douyin-short-video-parser";

export type DouyinRowWithFile = {
  row: ParsedDouyinImportRow;
  fileId: string;
  fileName: string;
};

export async function readDouyinPreviewRows(storagePath: string): Promise<ParsedDouyinImportRow[]> {
  const artifact = JSON.parse(await readFile(storagePath, "utf8")) as { version?: number; rows?: Array<Record<string, unknown>> };
  if (artifact.version !== 1 || !Array.isArray(artifact.rows)) {
    throw new Error("抖音短视频榜预览归并文件格式无效，请重新上传并预览。");
  }
  return artifact.rows.map((row) => ({
    ...row,
    weekStart: new Date(String(row.weekStart)),
    weekEnd: new Date(String(row.weekEnd)),
  })) as unknown as ParsedDouyinImportRow[];
}

export function parseDouyinImportFileMeta(value: string | null) {
  try {
    const parsed = JSON.parse(value ?? "null");
    return {
      errors: Array.isArray(parsed?.errors) ? parsed.errors : [],
      duplicateRows: Number.isInteger(parsed?.duplicateRows) ? Math.max(0, parsed.duplicateRows) : 0,
    };
  } catch {
    return { errors: [], duplicateRows: 0 };
  }
}

export function douyinBusinessKey(row: ParsedDouyinImportRow) {
  return JSON.stringify([row.scopeKey, row.productId, row.weekStart.toISOString().slice(0, 10)]);
}

export function douyinProductMetadataQuery(rows: ReadonlyArray<ParsedDouyinImportRow>) {
  const values = rows.map((row) => ({
    productId: row.productId, productName: row.productName, productUrl: row.productUrl,
    imageUrl: row.imageUrl, shopId: row.shopId, shopName: row.shopName,
    weekStart: row.weekStart.toISOString().slice(0, 10), depth: row.categoryPath.length,
  }));
  return Prisma.sql`
    UPDATE "抖音商品主表" AS p
    SET "商品名称" = v."productName", "商品链接" = v."productUrl",
        "商品图片" = v."imageUrl", "店铺ID" = v."shopId", "店铺名称" = v."shopName", "更新时间" = now()
    FROM jsonb_to_recordset(${JSON.stringify(values)}::jsonb) AS v(
      "productId" text, "productName" text, "productUrl" text, "imageUrl" text,
      "shopId" text, "shopName" text, "weekStart" date, depth integer
    )
    WHERE p."商品ID" = v."productId" AND NOT EXISTS (
      SELECT 1 FROM "抖音商品上榜历史表" h
      JOIN "抖音类目表" c ON c."类目ID" = h."类目ID"
      WHERE h."商品ID" = p."商品ID" AND (
        h."周开始日期" > v."weekStart"
        OR (h."周开始日期" = v."weekStart" AND c."层级" > v.depth)
      )
    )
  `;
}

export type DouyinHistoryWrite = { fileId: string | null; inserted: boolean };

export function douyinHistoryUpsertQuery(rows: ReadonlyArray<{
  row: ParsedDouyinImportRow;
  scopeId: string;
  categoryId: string;
  fileId: string;
  fileName: string;
}>): Prisma.Sql {
  const columns: Array<readonly [string, string, string]> = [
    ["id", "历史记录ID", "text"], ["productId", "商品ID", "text"], ["scopeId", "榜单范围ID", "text"],
    ["categoryId", "类目ID", "text"], ["weekStart", "周开始日期", "date"], ["weekEnd", "周结束日期", "date"],
    ["rank", "排名", "integer"], ["rankChange", "排名变化", "text"], ["productPriceBand", "商品价格带", "text"],
    ["dealAmountRaw", "成交金额原值", "text"], ["dealAmountMin", "成交金额下限", "numeric"],
    ["dealAmountMax", "成交金额上限", "numeric"], ["dealAmountMedian", "成交金额中值", "numeric"],
    ["clickPeopleRaw", "商品点击人数原值", "text"], ["clickPeopleMin", "商品点击人数下限", "numeric"],
    ["clickPeopleMax", "商品点击人数上限", "numeric"], ["clickPeopleMedian", "商品点击人数中值", "numeric"],
    ["orderCountRaw", "成交订单数原值", "text"], ["orderCountMin", "成交订单数下限", "numeric"],
    ["orderCountMax", "成交订单数上限", "numeric"], ["orderCountMedian", "成交订单数中值", "numeric"],
    ["sourceFileId", "来源文件ID", "text"], ["sourceFileName", "来源文件名", "text"],
    ["sourceRowNumber", "来源行号", "integer"], ["importedAt", "导入时间", "timestamp"],
  ];
  const quoted = (name: string) => Prisma.raw(`"${name}"`);
  const values = rows.map(({ row, scopeId, categoryId, fileId, fileName }) => ({
    id: randomBytes(12).toString("hex"), productId: row.productId, scopeId, categoryId,
    weekStart: row.weekStart.toISOString().slice(0, 10), weekEnd: row.weekEnd.toISOString().slice(0, 10),
    rank: row.rank, rankChange: row.rankChange, productPriceBand: row.productPriceBand,
    dealAmountRaw: row.dealAmount.raw, dealAmountMin: row.dealAmount.min,
    dealAmountMax: row.dealAmount.max, dealAmountMedian: row.dealAmount.median,
    clickPeopleRaw: row.clickPeople.raw, clickPeopleMin: row.clickPeople.min,
    clickPeopleMax: row.clickPeople.max, clickPeopleMedian: row.clickPeople.median,
    orderCountRaw: row.orderCount.raw, orderCountMin: row.orderCount.min,
    orderCountMax: row.orderCount.max, orderCountMedian: row.orderCount.median,
    sourceFileId: fileId, sourceFileName: fileName, sourceRowNumber: row.sourceRowNumber, importedAt: new Date(),
  })).map((value) => Object.fromEntries(columns.map(([field, column]) => [column, value[field as keyof typeof value]])));
  const unique = ["榜单范围ID", "商品ID", "周开始日期"];
  const updates = columns.filter(([, column]) => !unique.includes(column) && column !== "历史记录ID");
  return Prisma.sql`
    INSERT INTO "抖音商品上榜历史表" AS existing (${Prisma.join(columns.map(([, column]) => quoted(column)))})
    SELECT ${Prisma.join(columns.map(([, column]) => Prisma.sql`v.${quoted(column)}`))}
    FROM jsonb_to_recordset(${JSON.stringify(values)}::jsonb) AS v(
      ${Prisma.join(columns.map(([, column, type]) => Prisma.sql`${quoted(column)} ${Prisma.raw(type)}`))}
    )
    ON CONFLICT (${Prisma.join(unique.map(quoted))}) DO UPDATE SET
      ${Prisma.join(updates.map(([, column]) => Prisma.sql`${quoted(column)} = EXCLUDED.${quoted(column)}`))}
    RETURNING "来源文件ID" AS "fileId", (xmax = 0) AS inserted
  `;
}

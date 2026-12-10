import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { parseAiMetricsMarkdown } from "../products/ai-metrics-parser";
import { calculateListingDate } from "../products/listing-date";

export function shanghaiDate(now: Date): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

@Injectable()
export class CompetitorsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: { page?: string; pageSize?: string; keyword?: string }) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 50);
    if (!Number.isInteger(page) || page < 1 || ![50, 100].includes(pageSize)) {
      throw new BadRequestException("分页参数不正确。");
    }
    const keyword = String(query.keyword ?? "").trim();
    if (keyword.length > 80) throw new BadRequestException("搜索内容过长。");
    const where = keyword ? { productId: { contains: keyword } } : {};
    const [total, items] = await Promise.all([
      this.prisma.competitorProduct.count({ where }),
      this.prisma.competitorProduct.findMany({
        where,
        orderBy: [{ addedDate: "desc" }, { createdAt: "desc" }, { productId: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      items: items.map((item) => ({ ...item, listingDate: calculateListingDate(item.productId) })),
      total, page, pageSize, totalPages: Math.ceil(total / pageSize),
    };
  }

  async addMany(input: unknown) {
    if (!Array.isArray(input) || !input.length || input.length > 2000 || input.some((id) => typeof id !== "string")) {
      throw new BadRequestException("请每行录入一个商品ID，单次最多2000个。");
    }
    const rawIds = input.map((id: string) => id.trim());
    if (rawIds.some((id) => !/^\d{6,20}$/.test(id))) {
      throw new BadRequestException("商品ID必须为6至20位数字，请检查输入。");
    }
    const ids = [...new Set(rawIds)];
    const duplicateInputIds = [...new Set(rawIds.filter((id, index) => rawIds.indexOf(id) !== index))];
    const existing = await this.prisma.competitorProduct.findMany({ where: { productId: { in: ids } }, select: { productId: true } });
    const existingIds = existing.map((item) => item.productId);
    const existingSet = new Set(existingIds);
    const newIds = ids.filter((id) => !existingSet.has(id));
    const addedDate = shanghaiDate(new Date());
    const result = newIds.length
      ? await this.prisma.competitorProduct.createMany({
        data: newIds.map((productId) => ({ productId, addedDate })),
        skipDuplicates: true,
      })
      : { count: 0 };
    return { createdCount: result.count, existingIds, duplicateInputIds };
  }

  async importAiMetrics(productIds: string[], markdown: string) {
    const parsed = parseAiMetricsMarkdown(markdown, productIds);
    if (parsed.errors.length) {
      throw new BadRequestException({ message: "AI管家返回的表格格式不符合要求，未写入本批数据。", errors: parsed.errors });
    }
    if (!parsed.rows.length) throw new BadRequestException("AI管家返回的表格中没有匹配到本批商品。");

    const existing = await this.prisma.competitorProduct.findMany({
      where: { productId: { in: parsed.rows.map((row) => row.productId) } },
      select: { productId: true },
    });
    const existingIds = new Set(existing.map((item) => item.productId));
    const rowsToSave = parsed.rows.filter((row) => existingIds.has(row.productId));
    const dataDate = shanghaiDate(new Date());
    if (rowsToSave.length) {
      await this.prisma.$transaction(rowsToSave.map((row) => this.prisma.competitorProduct.update({
        where: { productId: row.productId },
        data: {
          dataDate,
          aiPreviousSales: row.previousSales,
          aiSales: row.sales,
          aiClickRate: row.clickRate,
          aiConversionRate: row.conversionRate,
          aiAddToCartRate: row.addToCartRate,
          aiAddToCartCost: row.addToCartCost,
          aiRoi: row.roi,
          aiUnitPrice: row.unitPrice,
          aiSpend: row.spend,
          aiCpc: row.cpc,
        },
      })));
    }
    return {
      requestedCount: productIds.length,
      parsedCount: parsed.rows.length,
      savedCount: rowsToSave.length,
      savedProductIds: rowsToSave.map((row) => row.productId),
      missingAiProductIds: parsed.missingProductIds,
      missingDatabaseProductIds: parsed.rows.filter((row) => !existingIds.has(row.productId)).map((row) => row.productId),
    };
  }
}

import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

type DouyinListQuery = {
  page?: number;
  pageSize?: number;
  cursor?: string;
  keyword?: string;
  categoryPaths?: string[];
  periodStarts?: string[];
  orderCountMin?: number;
  orderCountMax?: number;
  favoritesOnly?: boolean;
  blockedOnly?: boolean;
  memberKeyword?: string;
  userId: string;
};

type DouyinTrendRow = {
  productId: string;
  weekStart: Date;
  weekEnd: Date;
  raw: string | null;
  min: Prisma.Decimal | null;
  max: Prisma.Decimal | null;
  median: Prisma.Decimal | null;
};

function metric(raw: string | null, min: Prisma.Decimal | null, max: Prisma.Decimal | null, median: Prisma.Decimal | null) {
  return {
    raw,
    min: min === null ? null : Number(min),
    max: max === null ? null : Number(max),
    median: median === null ? null : Number(median),
  };
}

function normalizeDates(values?: string[]) {
  return [...new Set(values ?? [])].filter((value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }).map((value) => new Date(`${value}T00:00:00.000Z`));
}

@Injectable()
export class DouyinProductsService {
  constructor(private readonly prisma: PrismaService) {}

  async filterKeywords(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId }, select: { douyinProductFilterKeywords: true },
    });
    if (!user) throw new NotFoundException("没有找到当前账号。");
    return { keywords: user.douyinProductFilterKeywords };
  }

  async saveFilterKeywords(userId: string, input: unknown) {
    if (!Array.isArray(input) || input.some((value) => typeof value !== "string")) {
      throw new BadRequestException("过滤关键词必须为文本列表。");
    }
    const keywords: string[] = [];
    const seen = new Set<string>();
    for (const value of input as string[]) {
      const keyword = value.trim();
      if (!keyword) continue;
      if (keyword.length > 100) throw new BadRequestException("每个过滤关键词最多100个字符。");
      const key = keyword.toLowerCase();
      if (!seen.has(key)) keywords.push(keyword);
      seen.add(key);
    }
    await this.prisma.user.update({ where: { id: userId }, data: { douyinProductFilterKeywords: keywords } });
    return { keywords };
  }

  private async keywordVisibilityWhere(userId: string, blockedOnly = false): Promise<Prisma.DouyinProductWhereInput> {
    const { keywords } = await this.filterKeywords(userId);
    if (!keywords.length) return blockedOnly ? { productId: { in: [] } } : {};
    const matches: Prisma.DouyinProductWhereInput = {
      OR: keywords.map((keyword) => ({
        productName: { contains: keyword.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" },
      })),
    };
    return blockedOnly ? matches : { NOT: matches };
  }

  private buildWhere(query: DouyinListQuery, teamMode = false): Prisma.DouyinProductWhereInput {
    const conditions: Prisma.DouyinProductWhereInput[] = [];
    const keyword = query.keyword?.trim();
    if (keyword) {
      conditions.push({
        OR: [
          { productId: { contains: keyword } },
          { productName: { contains: keyword, mode: "insensitive" } },
          { shopId: { contains: keyword } },
          { shopName: { contains: keyword, mode: "insensitive" } },
        ],
      });
    }

    const categoryPaths = [...new Set((query.categoryPaths ?? []).map((value) => value.trim()).filter(Boolean))];
    if (categoryPaths.length) {
      conditions.push({
        stats: {
          is: {
            latestCategory: {
              is: {
                OR: categoryPaths.flatMap((fullPath) => [
                  { fullPath },
                  { fullPath: { startsWith: `${fullPath} /` } },
                ]),
              },
            },
          },
        },
      });
    }

    const periods = normalizeDates(query.periodStarts);
    if (periods.length) conditions.push({ histories: { some: { weekStart: { in: periods } } } });

    if (query.orderCountMin !== undefined || query.orderCountMax !== undefined) {
      conditions.push({
        stats: {
          is: {
            latestOrderCountMedian: {
              ...(query.orderCountMin !== undefined ? { gte: query.orderCountMin } : {}),
              ...(query.orderCountMax !== undefined ? { lte: query.orderCountMax } : {}),
            },
          },
        },
      });
    }

    if (teamMode) {
      const memberKeyword = query.memberKeyword?.trim();
      conditions.push({
        favorites: {
          some: memberKeyword ? {
            user: {
              OR: [
                { name: { contains: memberKeyword, mode: "insensitive" } },
                { username: { contains: memberKeyword, mode: "insensitive" } },
                { department: { contains: memberKeyword, mode: "insensitive" } },
              ],
            },
          } : {},
        },
      });
    } else if (query.favoritesOnly) {
      conditions.push({ favorites: { some: { userId: query.userId } } });
    }

    return conditions.length ? { AND: conditions } : {};
  }

  private async findRecentTrendHistory(productIds: string[]): Promise<DouyinTrendRow[]> {
    if (!productIds.length) return [];
    return this.prisma.$queryRaw<DouyinTrendRow[]>(Prisma.sql`
      WITH ranked_scopes AS (
        SELECT
          h."商品ID" AS "productId",
          h."周开始日期" AS "weekStart",
          h."周结束日期" AS "weekEnd",
          h."成交金额原值" AS "raw",
          h."成交金额下限" AS "min",
          h."成交金额上限" AS "max",
          h."成交金额中值" AS "median",
          c."层级" AS "categoryDepth",
          ROW_NUMBER() OVER (
            PARTITION BY h."商品ID", h."周开始日期"
            ORDER BY c."层级" DESC, h."导入时间" DESC, h."榜单范围ID" ASC
          ) AS "scopeRank"
        FROM "抖音商品上榜历史表" h
        INNER JOIN "抖音类目表" c ON c."类目ID" = h."类目ID"
        WHERE h."商品ID" IN (${Prisma.join(productIds)})
      ), ranked_weeks AS (
        SELECT
          "productId", "weekStart", "weekEnd", "raw", "min", "max", "median",
          ROW_NUMBER() OVER (PARTITION BY "productId" ORDER BY "weekStart" DESC) AS "weekRank"
        FROM ranked_scopes
        WHERE "scopeRank" = 1
      )
      SELECT "productId", "weekStart", "weekEnd", "raw", "min", "max", "median"
      FROM ranked_weeks
      WHERE "weekRank" <= 12
      ORDER BY "productId" ASC, "weekStart" ASC
    `);
  }

  async list(query: DouyinListQuery) {
    return this.listInternal(query, false);
  }

  async teamFavorites(query: DouyinListQuery) {
    return this.listInternal(query, true);
  }

  private async listInternal(query: DouyinListQuery, teamMode: boolean) {
    const requestedPage = Number(query.page ?? 1);
    const page = Number.isFinite(requestedPage) ? Math.max(1, Math.floor(requestedPage)) : 1;
    const requestedPageSize = Number(query.pageSize ?? 50);
    const pageSize = Number.isFinite(requestedPageSize) ? Math.min(100, Math.max(10, Math.floor(requestedPageSize))) : 50;
    if (page > 1 && !query.cursor) throw new BadRequestException("翻页游标缺失，请刷新抖音商品列表后继续翻页。");

    const visibilityWhere = await this.keywordVisibilityWhere(query.userId, query.blockedOnly);
    const where: Prisma.DouyinProductWhereInput = { AND: [this.buildWhere(query, teamMode), visibilityWhere] };
    const [total, fetched] = await Promise.all([
      this.prisma.douyinProduct.count({ where }),
      this.prisma.douyinProduct.findMany({
        where,
        orderBy: [
          { stats: { latestWeekStart: "desc" } },
          { stats: { latestRank: "asc" } },
          { productId: "asc" },
        ],
        ...(query.cursor ? { cursor: { productId: query.cursor }, skip: 1 } : {}),
        take: pageSize + 1,
        include: {
          stats: { include: { latestCategory: true } },
          favorites: teamMode
            ? { include: { user: { select: { id: true, name: true, username: true, department: true } } } }
            : { where: { userId: query.userId }, select: { userId: true, createdAt: true } },
        },
      }),
    ]);
    const hasNextPage = fetched.length > pageSize;
    const products = hasNextPage ? fetched.slice(0, pageSize) : fetched;
    const productIds = products.map((item) => item.productId);
    const trendRows = await this.findRecentTrendHistory(productIds);
    const trendByProduct = new Map<string, Array<{
      weekStart: string;
      weekEnd: string;
      raw: string | null;
      min: number | null;
      max: number | null;
      median: number | null;
    }>>();
    for (const row of trendRows) {
      const points = trendByProduct.get(row.productId) ?? [];
      points.push({
        weekStart: row.weekStart.toISOString(),
        weekEnd: row.weekEnd.toISOString(),
        raw: row.raw,
        min: row.min === null ? null : Number(row.min),
        max: row.max === null ? null : Number(row.max),
        median: row.median === null ? null : Number(row.median),
      });
      trendByProduct.set(row.productId, points);
    }

    return {
      items: products.map((item) => {
        const stats = item.stats;
        const favorites = item.favorites as Array<any>;
        return {
          productId: item.productId,
          productName: item.productName,
          productUrl: item.productUrl,
          imageUrl: item.imageUrl,
          shopId: item.shopId,
          shopName: item.shopName,
          latestCategoryPath: stats?.latestCategory?.fullPath ?? null,
          latestWeekStart: stats?.latestWeekStart?.toISOString() ?? null,
          latestWeekEnd: stats?.latestWeekEnd?.toISOString() ?? null,
          latestRank: stats?.latestRank ?? null,
          latestRankChange: stats?.latestRankChange ?? null,
          productPriceBand: stats?.latestPriceBand ?? null,
          dealAmount: metric(stats?.latestDealAmountRaw ?? null, stats?.latestDealAmountMin ?? null, stats?.latestDealAmountMax ?? null, stats?.latestDealAmountMedian ?? null),
          clickPeople: metric(stats?.latestClickPeopleRaw ?? null, stats?.latestClickPeopleMin ?? null, stats?.latestClickPeopleMax ?? null, stats?.latestClickPeopleMedian ?? null),
          orderCount: metric(stats?.latestOrderCountRaw ?? null, stats?.latestOrderCountMin ?? null, stats?.latestOrderCountMax ?? null, stats?.latestOrderCountMedian ?? null),
          historyWeekCount: stats?.historyWeekCount ?? 0,
          isFavorited: favorites.some((favorite) => favorite.userId === query.userId),
          favoriteCount: teamMode ? favorites.length : undefined,
          favoriteUsers: teamMode ? favorites.map((favorite) => ({
            userId: favorite.user.id,
            name: favorite.user.name,
            username: favorite.user.username,
            department: favorite.user.department,
            favoritedAt: favorite.createdAt.toISOString(),
          })) : undefined,
          dealAmountTrend: trendByProduct.get(item.productId) ?? [],
        };
      }),
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
      hasNextPage,
      nextCursor: hasNextPage ? products[products.length - 1]?.productId ?? null : null,
    };
  }

  async categories() {
    const rows = await this.prisma.douyinCategory.findMany({
      orderBy: [{ depth: "asc" }, { name: "asc" }],
      select: { id: true, name: true, fullPath: true, depth: true, parentId: true },
    });
    const nodes = new Map<string, { id: string; name: string; fullPath: string; depth: number; value: string; title: string; children: any[] }>();
    for (const row of rows) nodes.set(row.id, {
      id: row.id,
      name: row.name,
      fullPath: row.fullPath,
      depth: row.depth,
      value: row.fullPath,
      title: row.name,
      children: [],
    });
    const roots: Array<{ id: string; name: string; fullPath: string; depth: number; value: string; title: string; children: any[] }> = [];
    for (const row of rows) {
      const node = nodes.get(row.id)!;
      if (row.parentId && nodes.has(row.parentId)) nodes.get(row.parentId)!.children.push(node);
      else roots.push(node);
    }
    return { items: roots };
  }

  async periods() {
    const rows = await this.prisma.$queryRaw<Array<{ weekStart: Date }>>(Prisma.sql`
      SELECT DISTINCT "周开始日期" AS "weekStart" FROM "抖音商品上榜历史表"
      ORDER BY "weekStart" DESC LIMIT 104
    `);
    return { periods: rows.map((row) => row.weekStart.toISOString().slice(0, 10)) };
  }

  async favoriteAssignees() {
    return this.prisma.user.findMany({
      where: { accountStatus: "ACTIVE", employmentStatus: "ACTIVE" },
      select: { id: true, name: true, username: true, department: true },
      orderBy: [{ name: "asc" }, { username: "asc" }],
    });
  }

  async assignFavorite(productId: string, input: unknown) {
    if (!Array.isArray(input) || !input.length || input.length > 1000 ||
      input.some((id) => typeof id !== "string" || !id.trim() || id.length > 100)) {
      throw new BadRequestException("请选择1至1000名有效人员。");
    }
    const userIds = [...new Set(input.map((id: string) => id.trim()))];
    const assignment = await this.prisma.$transaction(async (tx) => {
      const product = await tx.douyinProduct.findUnique({ where: { productId }, select: { productId: true } });
      if (!product) throw new NotFoundException("没有找到这件抖音商品。");
      const users = await tx.user.findMany({
        where: { id: { in: userIds }, accountStatus: "ACTIVE", employmentStatus: "ACTIVE" },
        select: { id: true },
      });
      if (users.length !== userIds.length) throw new BadRequestException("部分人员不存在、已停用或不在职，请刷新人员列表后重试。");
      const result = await tx.douyinProductFavorite.createMany({
        data: userIds.map((userId) => ({ userId, productId })),
        skipDuplicates: true,
      });
      return { productId, userIds, assignedCount: userIds.length, createdCount: result.count };
    });
    return assignment;
  }

  async favorite(userId: string, productId: string) {
    const product = await this.prisma.douyinProduct.findUnique({ where: { productId }, select: { productId: true } });
    if (!product) throw new NotFoundException("没有找到这件抖音商品。");
    await this.prisma.douyinProductFavorite.upsert({
      where: { userId_productId: { userId, productId } },
      create: { userId, productId },
      update: {},
    });
    return { productId, isFavorited: true };
  }

  async unfavorite(userId: string, productId: string) {
    await this.prisma.douyinProductFavorite.deleteMany({ where: { userId, productId } });
    return { productId, isFavorited: false };
  }
}

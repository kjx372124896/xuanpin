import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from "@nestjs/common";
import { Roles } from "../auth/auth.decorators";
import type { AuthenticatedRequest } from "../auth/request-user";
import { DouyinProductsService } from "./douyin-products.service";

function numeric(value: unknown) {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function stringList(value: unknown): string[] | undefined {
  if (typeof value === "string") {
    if (value.trim().startsWith("[")) {
      try {
        const parsed = JSON.parse(value);
        if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) throw new Error();
        return parsed.map((item: string) => item.trim()).filter(Boolean);
      } catch {
        throw new BadRequestException("多选筛选参数格式无效。");
      }
    }
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  return undefined;
}

function booleanValue(value: unknown) {
  return value === true || value === "true";
}

@Controller("douyin-products")
export class DouyinProductsController {
  constructor(private readonly service: DouyinProductsService) {}

  @Get()
  list(@Query() query: any, @Req() request: AuthenticatedRequest) {
    const orderCountMin = numeric(query.orderCountMin);
    const orderCountMax = numeric(query.orderCountMax);
    if (orderCountMin !== undefined && orderCountMax !== undefined && orderCountMin > orderCountMax) {
      throw new BadRequestException("成交订单数最小值不能大于最大值。");
    }
    return this.service.list({
      page: numeric(query.page),
      pageSize: numeric(query.pageSize),
      cursor: typeof query.cursor === "string" ? query.cursor : undefined,
      keyword: typeof query.keyword === "string" ? query.keyword : undefined,
      categoryPaths: stringList(query.categoryPaths),
      periodStarts: stringList(query.periodStarts),
      orderCountMin,
      orderCountMax,
      favoritesOnly: booleanValue(query.favoritesOnly),
      blockedOnly: booleanValue(query.blockedOnly),
      userId: request.user.id,
    });
  }

  @Roles("ADMIN", "SUPER_ADMIN")
  @Get("team-favorites")
  teamFavorites(@Query() query: any, @Req() request: AuthenticatedRequest) {
    const orderCountMin = numeric(query.orderCountMin);
    const orderCountMax = numeric(query.orderCountMax);
    if (orderCountMin !== undefined && orderCountMax !== undefined && orderCountMin > orderCountMax) {
      throw new BadRequestException("成交订单数最小值不能大于最大值。");
    }
    return this.service.teamFavorites({
      page: numeric(query.page),
      pageSize: numeric(query.pageSize),
      cursor: typeof query.cursor === "string" ? query.cursor : undefined,
      keyword: typeof query.keyword === "string" ? query.keyword : undefined,
      categoryPaths: stringList(query.categoryPaths),
      periodStarts: stringList(query.periodStarts),
      orderCountMin,
      orderCountMax,
      memberKeyword: typeof query.memberKeyword === "string" ? query.memberKeyword : undefined,
      blockedOnly: booleanValue(query.blockedOnly),
      userId: request.user.id,
    });
  }

  @Get("filter-keywords")
  filterKeywords(@Req() request: AuthenticatedRequest) {
    return this.service.filterKeywords(request.user.id);
  }

  @Put("filter-keywords")
  saveFilterKeywords(@Body() body: { keywords?: unknown } | undefined, @Req() request: AuthenticatedRequest) {
    return this.service.saveFilterKeywords(request.user.id, body?.keywords);
  }

  @Get("categories")
  categories() {
    return this.service.categories();
  }

  @Get("periods")
  periods() {
    return this.service.periods();
  }

  @Roles("ADMIN", "SUPER_ADMIN")
  @Get("favorite-assignees")
  favoriteAssignees() {
    return this.service.favoriteAssignees();
  }

  @Post(":productId/favorite")
  favorite(@Param("productId") productId: string, @Req() request: AuthenticatedRequest) {
    return this.service.favorite(request.user.id, productId);
  }

  @Delete(":productId/favorite")
  unfavorite(@Param("productId") productId: string, @Req() request: AuthenticatedRequest) {
    return this.service.unfavorite(request.user.id, productId);
  }

  @Roles("ADMIN", "SUPER_ADMIN")
  @Post(":productId/favorite-assignments")
  assignFavorite(@Param("productId") productId: string, @Body() body: { userIds?: unknown } | undefined) {
    return this.service.assignFavorite(productId, body?.userIds);
  }
}

import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { lastTwelveCompletedWeeks } from "./categories.service";

export type DouyinCategoryOverviewNode = {
  id: string; name: string; fullPath: string; depth: number; parentId: string | null;
  responsibleUserId: string | null; ownerUserId: string | null; ownerName: string | null; inherited: boolean;
  weekCounts: Array<{ weekStart: string; count: number }>;
  children: DouyinCategoryOverviewNode[];
};

@Injectable()
export class DouyinCategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async overview() {
    const periods = lastTwelveCompletedWeeks();
    const [rows, employees, counts] = await Promise.all([
      this.prisma.douyinCategory.findMany({
        include: { responsibleUser: { select: { id: true, name: true } } },
        orderBy: [{ depth: "asc" }, { fullPath: "asc" }],
      }),
      this.prisma.user.findMany({
        where: { role: "EMPLOYEE", employmentStatus: "ACTIVE", accountStatus: "ACTIVE" },
        select: { id: true, name: true, department: true }, orderBy: { name: "asc" },
      }),
      this.prisma.douyinProductHistory.groupBy({
        by: ["categoryId", "weekStart"],
        where: { weekStart: { in: periods.map((period) => period.weekStart) } },
        _count: { _all: true },
      }),
    ]);
    const countByCategoryWeek = new Map(counts.map((row) => [
      `${row.categoryId}:${row.weekStart.toISOString().slice(0, 10)}`, row._count._all,
    ]));
    const nodes = new Map<string, DouyinCategoryOverviewNode>();
    const roots: DouyinCategoryOverviewNode[] = [];
    for (const row of rows) {
      const parent = row.parentId ? nodes.get(row.parentId) : undefined;
      const ownerUserId = row.responsibleUserId ?? parent?.ownerUserId ?? null;
      const node: DouyinCategoryOverviewNode = {
        id: row.id, name: row.name, fullPath: row.fullPath, depth: row.depth, parentId: row.parentId,
        responsibleUserId: row.responsibleUserId, ownerUserId,
        ownerName: row.responsibleUser?.name ?? parent?.ownerName ?? null,
        inherited: !row.responsibleUserId && Boolean(ownerUserId),
        weekCounts: periods.map((period) => ({
          weekStart: period.key, count: countByCategoryWeek.get(`${row.id}:${period.key}`) ?? 0,
        })),
        children: [],
      };
      nodes.set(row.id, node);
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    return {
      periods: periods.map((period) => ({ weekStart: period.key, weekEnd: period.weekEnd.toISOString().slice(0, 10) })),
      categories: roots, employees,
    };
  }

  private async assertActiveEmployee(userId?: string | null) {
    if (!userId) return;
    const user = await this.prisma.user.findFirst({
      where: { id: userId, role: "EMPLOYEE", employmentStatus: "ACTIVE", accountStatus: "ACTIVE" }, select: { id: true },
    });
    if (!user) throw new BadRequestException("负责人必须是账号正常且在职的普通员工。");
  }

  async create(input: { name: string; parentId?: string | null; responsibleUserId?: string | null }) {
    const name = input.name.trim();
    if (!name || name.length > 255 || /[/／]/u.test(name)) throw new BadRequestException("请输入不含斜杠且不超过255个字符的单级类目名称。");
    const parent = input.parentId ? await this.prisma.douyinCategory.findUnique({ where: { id: input.parentId } }) : null;
    if (input.parentId && !parent) throw new NotFoundException("上级抖音类目不存在。");
    await this.assertActiveEmployee(input.responsibleUserId);
    const fullPath = parent ? `${parent.fullPath} / ${name}` : name;
    const pathKey = createHash("sha256").update(fullPath, "utf8").digest("hex");
    try {
      return await this.prisma.douyinCategory.create({ data: {
        name, fullPath, pathKey, depth: (parent?.depth ?? 0) + 1, parentId: parent?.id ?? null,
        responsibleUserId: input.responsibleUserId ?? null,
      } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new BadRequestException("这个抖音类目已经存在。");
      throw error;
    }
  }

  async updateResponsible(id: string, responsibleUserId: string | null) {
    if (!await this.prisma.douyinCategory.findUnique({ where: { id }, select: { id: true } })) throw new NotFoundException("抖音类目不存在。");
    await this.assertActiveEmployee(responsibleUserId);
    await this.prisma.douyinCategory.update({ where: { id }, data: { responsibleUserId } });
    return { success: true };
  }
}

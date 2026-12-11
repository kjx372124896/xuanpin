import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req, StreamableFile, UploadedFiles, UseInterceptors } from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import { diskStorage } from "multer";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { CanImport, Roles } from "../auth/auth.decorators";
import { AuthenticatedRequest } from "../auth/request-user";
import { getUploadRoot } from "../common/paths";
import { normalizeImportFilename } from "../imports/import-filename";
import { IndustryImportService } from "./industry-import.service";
import { IndustryQuery, IndustryTrendsService } from "./industry-trends.service";

@Controller("industry-trends")
export class IndustryTrendsController {
  constructor(private readonly service: IndustryTrendsService, private readonly imports: IndustryImportService) {}
  @Get("options") options() { return this.service.options(); }
  @Get("keywords") keywords(@Query() query: IndustryQuery, @Req() req: AuthenticatedRequest) { return this.service.keywords(query, req.user.id); }
  @Get("keywords/export") async exportKeywords(@Query() query: IndustryQuery, @Req() req: AuthenticatedRequest) {
    const buffer = await this.service.exportKeywords(query, req.user.id);
    const filename = `行业趋势_${query.lunarMonth ? "农历" : "新历"}_${query.lunarMonth || query.month || "全部"}.xlsx`;
    return new StreamableFile(buffer, {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      disposition: `attachment; filename="industry-trends.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    });
  }
  @Get("opportunities") opportunities(@Query() query: IndustryQuery, @Req() req: AuthenticatedRequest) { return this.service.opportunities(query, req.user.id); }
  @Get("keywords/:id") detail(@Param("id", ParseIntPipe) id: number, @Query() q: IndustryQuery) { return this.service.detail(id, q); }
  @Post("keywords/:id/favorite") favorite(@Param("id", ParseIntPipe) id: number, @Body() body: { enabled: boolean }, @Req() req: AuthenticatedRequest) {
    if (typeof body?.enabled !== "boolean") throw new BadRequestException("收藏状态无效。");
    return this.service.favorite(id, req.user.id, body.enabled);
  }
  @Roles("ADMIN", "SUPER_ADMIN")
  @Post("categories/map") map(@Body() body: { path: string; level1: string; level2?: string; level3?: string }) { return this.service.mapCategory(body); }
  @CanImport()
  @Post("imports/preview")
  @UseInterceptors(FilesInterceptor("files", 200, {
    storage: diskStorage({ destination: (_req, _file, cb) => cb(null, getUploadRoot()), filename: (_req, _file, cb) => cb(null, `industry-${randomUUID()}.xlsx`) }),
    limits: { files: 200, fileSize: 10 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      if (path.extname(file.originalname).toLowerCase() !== ".xlsx" || file.originalname.startsWith("~$")) return cb(new BadRequestException("请选择 .xlsx 数据文件。"), false);
      cb(null, true);
    },
  }))
  preview(@UploadedFiles() files: Express.Multer.File[], @Req() req: AuthenticatedRequest) {
    if (!files?.length) throw new BadRequestException("请选择文件。");
    return this.imports.preview(files.map(f => ({ path: f.path, name: normalizeImportFilename(f.originalname) })), req.user.id);
  }
  @CanImport() @Get("imports") list() { return this.imports.list(); }
  @CanImport() @Get("imports/:id") batch(@Param("id") id: string, @Query("errorsOnly") errorsOnly?: string) { return this.imports.detail(id, errorsOnly === "true"); }
  @CanImport() @Post("imports/:id/confirm") confirm(@Param("id") id: string) { return this.imports.confirm(id); }
  @CanImport() @Post("imports/:id/retry") retry(@Param("id") id: string) { return this.imports.retry(id); }
}

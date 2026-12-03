import { Body, Controller, Get, Param, Patch, Post } from "@nestjs/common";
import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import { Roles } from "../auth/auth.decorators";
import { DouyinCategoriesService } from "./douyin-categories.service";

class CreateDouyinCategoryDto {
  @IsString() @MinLength(1) @MaxLength(255) name!: string;
  @IsOptional() @IsString() parentId?: string | null;
  @IsOptional() @IsString() responsibleUserId?: string | null;
}
class UpdateDouyinResponsibleDto {
  @IsOptional() @IsString() responsibleUserId?: string | null;
}

@Controller("categories/douyin")
export class DouyinCategoriesController {
  constructor(private readonly service: DouyinCategoriesService) {}

  @Get("overview") overview() { return this.service.overview(); }

  @Roles("ADMIN", "SUPER_ADMIN")
  @Post() create(@Body() dto: CreateDouyinCategoryDto) { return this.service.create(dto); }

  @Roles("ADMIN", "SUPER_ADMIN")
  @Patch(":id/responsible") updateResponsible(@Param("id") id: string, @Body() dto: UpdateDouyinResponsibleDto) {
    return this.service.updateResponsible(id, dto.responsibleUserId ?? null);
  }
}

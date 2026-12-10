import { Body, Controller, Get, Post, Query } from "@nestjs/common";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from "class-validator";
import { Roles } from "../auth/auth.decorators";
import { CompetitorsService } from "./competitors.service";

class AddCompetitorsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @IsString({ each: true }) productIds!: string[];
}

@Controller("competitors")
export class CompetitorsController {
  constructor(private readonly competitors: CompetitorsService) {}

  @Get() @Roles("ADMIN", "SUPER_ADMIN") list(@Query() query: { page?: string; pageSize?: string; keyword?: string }) {
    return this.competitors.list(query);
  }

  @Post() @Roles("ADMIN", "SUPER_ADMIN") addMany(@Body() body: AddCompetitorsDto) {
    return this.competitors.addMany(body.productIds);
  }
}

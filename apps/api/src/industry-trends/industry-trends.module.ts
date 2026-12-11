import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module";
import { IndustryTrendsController } from "./industry-trends.controller";
import { IndustryTrendsService } from "./industry-trends.service";
import { IndustryImportService } from "./industry-import.service";
@Module({ imports: [PrismaModule], controllers: [IndustryTrendsController], providers: [IndustryTrendsService, IndustryImportService] })
export class IndustryTrendsModule {}

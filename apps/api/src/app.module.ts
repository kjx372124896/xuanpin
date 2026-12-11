import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AdminModule } from "./admin/admin.module";
import { AuthGuard } from "./auth/auth.guard";
import { AuthModule } from "./auth/auth.module";
import { ImportsModule } from "./imports/imports.module";
import { HealthController } from "./health.controller";
import { PrismaModule } from "./prisma/prisma.module";
import { ProductsModule } from "./products/products.module";
import { DmpModule } from "./dmp/dmp.module";
import { CategoriesModule } from "./categories/categories.module";
import { SearchTrendsModule } from "./search-trends/search-trends.module";
import { DouyinProductsModule } from "./douyin-products/douyin-products.module";
import { CompetitorsModule } from "./competitors/competitors.module";
import { IndustryTrendsModule } from "./industry-trends/industry-trends.module";

@Module({
  imports: [PrismaModule, AuthModule, AdminModule, ProductsModule, CompetitorsModule, ImportsModule, DmpModule, CategoriesModule, SearchTrendsModule, DouyinProductsModule, IndustryTrendsModule],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useExisting: AuthGuard }],
})
export class AppModule {}

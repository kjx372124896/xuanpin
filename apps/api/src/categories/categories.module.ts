import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module";
import { CategoriesController } from "./categories.controller";
import { CategoriesService } from "./categories.service";
import { DouyinCategoriesController } from "./douyin-categories.controller";
import { DouyinCategoriesService } from "./douyin-categories.service";

@Module({
  imports: [PrismaModule],
  controllers: [CategoriesController, DouyinCategoriesController],
  providers: [CategoriesService, DouyinCategoriesService],
})
export class CategoriesModule {}

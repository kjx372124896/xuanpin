import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module";
import { DouyinProductsController } from "./douyin-products.controller";
import { DouyinProductsService } from "./douyin-products.service";

@Module({
  imports: [PrismaModule],
  controllers: [DouyinProductsController],
  providers: [DouyinProductsService],
})
export class DouyinProductsModule {}

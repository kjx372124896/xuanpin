ALTER TYPE "导入类型" ADD VALUE 'DOUYIN_SHORT_VIDEO_BOARD';

CREATE TABLE "抖音商品主表" (
  "商品ID" VARCHAR(80) NOT NULL,
  "商品名称" TEXT NOT NULL,
  "商品链接" TEXT,
  "店铺ID" VARCHAR(80),
  "店铺名称" VARCHAR(255),
  "商品图片" TEXT,
  "创建时间" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "更新时间" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "抖音商品主表_pkey" PRIMARY KEY ("商品ID")
);

CREATE TABLE "抖音类目表" (
  "类目ID" VARCHAR(30) NOT NULL,
  "类目名称" VARCHAR(255) NOT NULL,
  "完整类目路径" TEXT NOT NULL,
  "路径哈希" CHAR(64) NOT NULL,
  "层级" INTEGER NOT NULL,
  "父类目ID" VARCHAR(30),
  "创建时间" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "抖音类目表_pkey" PRIMARY KEY ("类目ID")
);

CREATE TABLE "抖音榜单范围表" (
  "榜单范围ID" VARCHAR(30) NOT NULL,
  "范围唯一键" CHAR(64) NOT NULL,
  "榜单类型" VARCHAR(40) NOT NULL DEFAULT 'SHORT_VIDEO',
  "类目路径" TEXT NOT NULL,
  "末级类目ID" VARCHAR(30) NOT NULL,
  "品牌类型" VARCHAR(120) NOT NULL DEFAULT '不限',
  "价格带筛选" VARCHAR(120) NOT NULL DEFAULT '不限',
  "商品名筛选" TEXT NOT NULL DEFAULT '',
  "创建时间" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "抖音榜单范围表_pkey" PRIMARY KEY ("榜单范围ID")
);

CREATE TABLE "抖音商品上榜历史表" (
  "历史记录ID" VARCHAR(30) NOT NULL,
  "商品ID" VARCHAR(80) NOT NULL,
  "榜单范围ID" VARCHAR(30) NOT NULL,
  "类目ID" VARCHAR(30) NOT NULL,
  "周开始日期" DATE NOT NULL,
  "周结束日期" DATE NOT NULL,
  "排名" INTEGER,
  "排名变化" VARCHAR(80),
  "商品价格带" VARCHAR(120),
  "成交金额原值" VARCHAR(120),
  "成交金额下限" DECIMAL(20,2),
  "成交金额上限" DECIMAL(20,2),
  "成交金额中值" DECIMAL(20,2),
  "商品点击人数原值" VARCHAR(120),
  "商品点击人数下限" DECIMAL(20,2),
  "商品点击人数上限" DECIMAL(20,2),
  "商品点击人数中值" DECIMAL(20,2),
  "成交订单数原值" VARCHAR(120),
  "成交订单数下限" DECIMAL(20,2),
  "成交订单数上限" DECIMAL(20,2),
  "成交订单数中值" DECIMAL(20,2),
  "来源文件ID" VARCHAR(30),
  "来源文件名" TEXT,
  "来源行号" INTEGER,
  "导入时间" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "抖音商品上榜历史表_pkey" PRIMARY KEY ("历史记录ID")
);

CREATE TABLE "抖音商品榜单统计表" (
  "商品ID" VARCHAR(80) NOT NULL,
  "最近榜单范围ID" VARCHAR(30),
  "最近类目ID" VARCHAR(30),
  "最近上榜日期" DATE,
  "最近上榜结束日期" DATE,
  "最近排名" INTEGER,
  "最近排名变化" VARCHAR(80),
  "最近商品价格带" VARCHAR(120),
  "最近成交金额原值" VARCHAR(120),
  "最近成交金额下限" DECIMAL(20,2),
  "最近成交金额上限" DECIMAL(20,2),
  "最近成交金额中值" DECIMAL(20,2),
  "最近商品点击人数原值" VARCHAR(120),
  "最近商品点击人数下限" DECIMAL(20,2),
  "最近商品点击人数上限" DECIMAL(20,2),
  "最近商品点击人数中值" DECIMAL(20,2),
  "最近成交订单数原值" VARCHAR(120),
  "最近成交订单数下限" DECIMAL(20,2),
  "最近成交订单数上限" DECIMAL(20,2),
  "最近成交订单数中值" DECIMAL(20,2),
  "历史上榜周数" INTEGER NOT NULL DEFAULT 0,
  "更新时间" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "抖音商品榜单统计表_pkey" PRIMARY KEY ("商品ID")
);

CREATE TABLE "抖音商品收藏表" (
  "用户ID" VARCHAR(30) NOT NULL,
  "商品ID" VARCHAR(80) NOT NULL,
  "收藏时间" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "抖音商品收藏表_pkey" PRIMARY KEY ("用户ID", "商品ID")
);

CREATE UNIQUE INDEX "抖音类目表_路径哈希_key" ON "抖音类目表"("路径哈希");
CREATE INDEX "抖音类目表_父类目ID_类目名称_idx" ON "抖音类目表"("父类目ID", "类目名称");
CREATE INDEX "抖音类目表_层级_idx" ON "抖音类目表"("层级");
CREATE UNIQUE INDEX "抖音榜单范围表_范围唯一键_key" ON "抖音榜单范围表"("范围唯一键");
CREATE INDEX "抖音榜单范围表_末级类目ID_品牌类型_价格带筛选_idx" ON "抖音榜单范围表"("末级类目ID", "品牌类型", "价格带筛选");
CREATE UNIQUE INDEX "抖音短视频榜历史_业务唯一键" ON "抖音商品上榜历史表"("榜单范围ID", "商品ID", "周开始日期");
CREATE INDEX "抖音商品上榜历史表_商品ID_周开始日期_idx" ON "抖音商品上榜历史表"("商品ID", "周开始日期");
CREATE INDEX "抖音商品上榜历史表_榜单范围ID_周开始日期_排名_idx" ON "抖音商品上榜历史表"("榜单范围ID", "周开始日期", "排名");
CREATE INDEX "抖音商品上榜历史表_类目ID_周开始日期_idx" ON "抖音商品上榜历史表"("类目ID", "周开始日期");
CREATE INDEX "抖音商品榜单统计表_最近上榜日期_idx" ON "抖音商品榜单统计表"("最近上榜日期");
CREATE INDEX "抖音商品榜单统计表_最近类目ID_最近上榜日期_idx" ON "抖音商品榜单统计表"("最近类目ID", "最近上榜日期");
CREATE INDEX "抖音商品榜单统计表_最近成交订单数中值_idx" ON "抖音商品榜单统计表"("最近成交订单数中值");
CREATE INDEX "抖音商品收藏表_商品ID_idx" ON "抖音商品收藏表"("商品ID");
CREATE INDEX "抖音商品主表_商品名称_idx" ON "抖音商品主表"("商品名称");
CREATE INDEX "抖音商品主表_店铺ID_idx" ON "抖音商品主表"("店铺ID");
CREATE INDEX "抖音商品主表_店铺名称_idx" ON "抖音商品主表"("店铺名称");

ALTER TABLE "抖音类目表" ADD CONSTRAINT "抖音类目表_父类目ID_fkey"
  FOREIGN KEY ("父类目ID") REFERENCES "抖音类目表"("类目ID") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "抖音榜单范围表" ADD CONSTRAINT "抖音榜单范围表_末级类目ID_fkey"
  FOREIGN KEY ("末级类目ID") REFERENCES "抖音类目表"("类目ID") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "抖音商品上榜历史表" ADD CONSTRAINT "抖音商品上榜历史表_商品ID_fkey"
  FOREIGN KEY ("商品ID") REFERENCES "抖音商品主表"("商品ID") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "抖音商品上榜历史表" ADD CONSTRAINT "抖音商品上榜历史表_榜单范围ID_fkey"
  FOREIGN KEY ("榜单范围ID") REFERENCES "抖音榜单范围表"("榜单范围ID") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "抖音商品上榜历史表" ADD CONSTRAINT "抖音商品上榜历史表_类目ID_fkey"
  FOREIGN KEY ("类目ID") REFERENCES "抖音类目表"("类目ID") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "抖音商品上榜历史表" ADD CONSTRAINT "抖音商品上榜历史表_来源文件ID_fkey"
  FOREIGN KEY ("来源文件ID") REFERENCES "导入文件表"("文件记录ID") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "抖音商品榜单统计表" ADD CONSTRAINT "抖音商品榜单统计表_商品ID_fkey"
  FOREIGN KEY ("商品ID") REFERENCES "抖音商品主表"("商品ID") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "抖音商品榜单统计表" ADD CONSTRAINT "抖音商品榜单统计表_最近榜单范围ID_fkey"
  FOREIGN KEY ("最近榜单范围ID") REFERENCES "抖音榜单范围表"("榜单范围ID") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "抖音商品榜单统计表" ADD CONSTRAINT "抖音商品榜单统计表_最近类目ID_fkey"
  FOREIGN KEY ("最近类目ID") REFERENCES "抖音类目表"("类目ID") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "抖音商品收藏表" ADD CONSTRAINT "抖音商品收藏表_用户ID_fkey"
  FOREIGN KEY ("用户ID") REFERENCES "系统用户表"("用户ID") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "抖音商品收藏表" ADD CONSTRAINT "抖音商品收藏表_商品ID_fkey"
  FOREIGN KEY ("商品ID") REFERENCES "抖音商品主表"("商品ID") ON DELETE CASCADE ON UPDATE CASCADE;

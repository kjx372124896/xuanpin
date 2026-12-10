CREATE TABLE "竞品查询表" (
    "商品ID" VARCHAR(80) NOT NULL,
    "加入日期" VARCHAR(10) NOT NULL,
    "数据日期" VARCHAR(10),
    "上期销售额" TEXT,
    "销售额" TEXT,
    "点击率" TEXT,
    "转化率" TEXT,
    "加购率" TEXT,
    "加购成本" TEXT,
    "投产比" TEXT,
    "件单价" TEXT,
    "花费" TEXT,
    "CPC" TEXT,
    "创建时间" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "更新时间" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "竞品查询表_pkey" PRIMARY KEY ("商品ID")
);

CREATE INDEX "竞品查询表_创建时间_idx" ON "竞品查询表"("创建时间");

ALTER TABLE "达摩盘采集任务表" ADD COLUMN "数据目标" VARCHAR(20) NOT NULL DEFAULT 'PRODUCT';

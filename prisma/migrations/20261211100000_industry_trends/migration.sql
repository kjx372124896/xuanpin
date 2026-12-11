-- CreateTable
CREATE TABLE "IndustryCategory" (
    "path" VARCHAR(500) NOT NULL,
    "level1" VARCHAR(255),
    "level2" VARCHAR(255),
    "level3" VARCHAR(255),
    "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "IndustryCategory_pkey" PRIMARY KEY ("path")
);

-- CreateTable
CREATE TABLE "IndustryKeyword" (
    "id" SERIAL NOT NULL,
    "keyword" VARCHAR(500) NOT NULL,
    "categoryPath" VARCHAR(500) NOT NULL,

    CONSTRAINT "IndustryKeyword_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IndustryDaily" (
    "keywordId" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "exposure" DOUBLE PRECISION,
    "clicks" DOUBLE PRECISION,
    "clickRate" DOUBLE PRECISION,
    "conversionRate" DOUBLE PRECISION,
    "competition" DOUBLE PRECISION,
    "bid" DOUBLE PRECISION,

    CONSTRAINT "IndustryDaily_pkey" PRIMARY KEY ("keywordId","date")
);

-- CreateTable
CREATE TABLE "IndustryMonthly" (
    "keywordId" INTEGER NOT NULL,
    "month" DATE NOT NULL,
    "exposure" DOUBLE PRECISION,
    "clicks" DOUBLE PRECISION,
    "clickRate" DOUBLE PRECISION,
    "conversionRate" DOUBLE PRECISION,
    "competition" DOUBLE PRECISION,
    "bid" DOUBLE PRECISION,
    "exposureDays" INTEGER NOT NULL,
    "clickDays" INTEGER NOT NULL,
    "recordDays" INTEGER NOT NULL,
    "firstDate" DATE NOT NULL,
    "lastDate" DATE NOT NULL,

    CONSTRAINT "IndustryMonthly_pkey" PRIMARY KEY ("keywordId","month")
);

-- CreateTable
CREATE TABLE "IndustryFavorite" (
    "userId" VARCHAR(30) NOT NULL,
    "keywordId" INTEGER NOT NULL,

    CONSTRAINT "IndustryFavorite_pkey" PRIMARY KEY ("userId","keywordId")
);

-- CreateTable
CREATE TABLE "IndustryImportBatch" (
    "id" VARCHAR(30) NOT NULL,
    "userId" VARCHAR(30) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PREVIEW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "IndustryImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IndustryImportFile" (
    "id" SERIAL NOT NULL,
    "batchId" VARCHAR(30) NOT NULL,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "hash" VARCHAR(64) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'PREVIEW',
    "rows" INTEGER NOT NULL DEFAULT 0,
    "errors" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT,

    CONSTRAINT "IndustryImportFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IndustryCategory_level1_level2_level3_idx" ON "IndustryCategory"("level1", "level2", "level3");

-- CreateIndex
CREATE INDEX "IndustryKeyword_categoryPath_idx" ON "IndustryKeyword"("categoryPath");

-- CreateIndex
CREATE UNIQUE INDEX "IndustryKeyword_keyword_categoryPath_key" ON "IndustryKeyword"("keyword", "categoryPath");

-- CreateIndex
CREATE INDEX "IndustryDaily_date_idx" ON "IndustryDaily"("date");

-- CreateIndex
CREATE INDEX "IndustryMonthly_month_idx" ON "IndustryMonthly"("month");

-- CreateIndex
CREATE INDEX "IndustryImportFile_batchId_status_idx" ON "IndustryImportFile"("batchId", "status");

-- CreateIndex
CREATE INDEX "IndustryImportFile_hash_status_idx" ON "IndustryImportFile"("hash", "status");

-- AddForeignKey
ALTER TABLE "IndustryKeyword" ADD CONSTRAINT "IndustryKeyword_categoryPath_fkey" FOREIGN KEY ("categoryPath") REFERENCES "IndustryCategory"("path") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IndustryDaily" ADD CONSTRAINT "IndustryDaily_keywordId_fkey" FOREIGN KEY ("keywordId") REFERENCES "IndustryKeyword"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IndustryMonthly" ADD CONSTRAINT "IndustryMonthly_keywordId_fkey" FOREIGN KEY ("keywordId") REFERENCES "IndustryKeyword"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IndustryFavorite" ADD CONSTRAINT "IndustryFavorite_keywordId_fkey" FOREIGN KEY ("keywordId") REFERENCES "IndustryKeyword"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IndustryImportFile" ADD CONSTRAINT "IndustryImportFile_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "IndustryImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

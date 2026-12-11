ALTER TABLE "IndustryDaily" ADD COLUMN "sourceFileId" INTEGER, ADD COLUMN "sourceRow" INTEGER;
ALTER TABLE "IndustryImportFile" ADD COLUMN "claimedAt" TIMESTAMP(3);

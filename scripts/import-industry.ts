import "reflect-metadata";
import { config } from "../apps/api/node_modules/dotenv";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { PrismaService } from "../apps/api/src/prisma/prisma.service";
import { IndustryImportService } from "../apps/api/src/industry-trends/industry-import.service";

async function main() {
  config({ path: path.resolve(".env"), quiet: true });
  const args = process.argv.slice(2).filter(a => a !== "--");
  const root = args[0];
  if (!root) throw new Error("用法：pnpm industry:import -- <Excel目录> [--resume=批次ID]");
  const database = new URL(process.env.DATABASE_URL!);
  if (!["localhost", "127.0.0.1"].includes(database.hostname)) throw new Error("此命令默认仅允许本地数据库。服务器请通过网页上传。");
  const prisma = new PrismaService(), service = new IndustryImportService(prisma);
  await prisma.$connect();
  try {
    const user = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN", accountStatus: "ACTIVE" }, select: { id: true } });
    if (!user) throw new Error("请先初始化管理员。");
    const files: { name: string; path: string }[] = [];
    async function walk(folder: string) {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const file = path.join(folder, entry.name);
        if (entry.isDirectory()) await walk(file);
        else if (entry.isFile() && /\.xlsx$/i.test(entry.name) && !entry.name.startsWith("~$")) files.push({ name: path.relative(root, file), path: path.resolve(file) });
      }
    }
    const resume = args.find(a => a.startsWith("--resume="))?.slice(9);
    if (!resume) { await walk(path.resolve(root)); if (!files.length) throw new Error("目录内没有 Excel 文件。"); }
    const id = resume || await service.enqueueLocal(files, user.id);
    if (resume) {
      const batch = await prisma.industryImportBatch.findUniqueOrThrow({ where: { id } });
      if (batch.status === "FAILED") await service.retry(id);
      else if (batch.status === "PREVIEW") await service.confirm(id);
      else if (args.includes("--retry-failed")) await prisma.industryImportFile.updateMany({ where: { batchId: id, status: "FAILED" }, data: { status: "PREVIEW", errors: 0, message: null, claimedAt: null } });
    }
    console.log(JSON.stringify({ batchId: id, files: files.length })); service.onModuleInit();
    let last = "";
    while (true) {
      const batch = await service.detail(id), signature = JSON.stringify([batch.completed, batch.failed, batch.duplicates]);
      if (signature !== last) { console.log(JSON.stringify({ batchId: id, status: batch.status, total: batch.total, completed: batch.completed, failed: batch.failed, duplicates: batch.duplicates, importedRows: batch.importedRows })); last = signature; }
      if (["COMPLETED", "FAILED"].includes(batch.status)) { if (batch.failed) { console.error(JSON.stringify((await service.detail(id, true)).files)); process.exitCode = 1; } break; }
      await setTimeout(5000); service.kick();
    }
  } finally { service.onModuleDestroy(); await prisma.$disconnect(); }
}
void main().catch(e => { console.error(e.message); process.exitCode = 1; });

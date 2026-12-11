const { config } = require('../apps/api/node_modules/dotenv');
const { PrismaClient } = require('@prisma/client');
const { spawnSync } = require('node:child_process');
config({ path: '.env', quiet: true });
async function main() {
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Tests require a local database');
  const prisma = new PrismaClient();
  try {
    const exists = await prisma.$queryRawUnsafe("SELECT 1 FROM pg_database WHERE datname='selection_test'");
    if (!exists.length) await prisma.$executeRawUnsafe('CREATE DATABASE selection_test');
  } finally { await prisma.$disconnect(); }
  url.pathname = '/selection_test';
  const env = { ...process.env, DATABASE_URL: url.href, SELECTION_TEST_DATABASE_URL: url.href };
  for (const command of [
    'pnpm exec prisma migrate deploy --schema prisma/schema.prisma',
    'pnpm --filter @selection/api exec tsx --test src/industry-trends/industry.test.ts',
    'pnpm --filter @selection/web exec tsx --test src/pages/industry-chart.test.ts',
  ]) { const result = spawnSync(command, { env, stdio: 'inherit', shell: true }); if (result.status !== 0) { process.exitCode = result.status || 1; return; } }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });

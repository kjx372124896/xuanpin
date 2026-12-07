import assert from "node:assert/strict";
import test from "node:test";
import { getPerformanceConfig, getRuntimeDatabaseUrl } from "./performance-config";

test("旧部署保留小服务器档位，本地档位放宽查询和解析并发", () => {
  const small = getPerformanceConfig({});
  const local = getPerformanceConfig({ PERFORMANCE_PROFILE: "local-server" });
  assert.equal(small.listQueryConcurrency, 2);
  assert.equal(small.postgresConnectionLimit, 5);
  assert.equal(small.excelWorkerConcurrency, 1);
  assert.equal(local.listQueryConcurrency, 8);
  assert.equal(local.searchQueryConcurrency, 4);
  assert.equal(local.postgresConnectionLimit, 20);
  assert.equal(local.importPreviewConcurrency, 2);
  assert.equal(local.excelWorkerConcurrency, 2);
  assert.equal(local.excelWorkerMemoryMb, 1024);
  assert.equal(local.excelWorkerTimeoutMs, 120_000);
  const high = getPerformanceConfig({ PERFORMANCE_PROFILE: "local-server-high" });
  assert.equal(high.listQueryConcurrency, 16);
  assert.equal(high.searchQueryConcurrency, 8);
  assert.equal(high.postgresConnectionLimit, 48);
  assert.equal(high.importPreviewConcurrency, 4);
  assert.equal(high.excelWorkerConcurrency, 4);
  assert.equal(high.excelWorkerMemoryMb, 2048);
  assert.equal(high.excelWorkerTimeoutMs, 180_000);
});

test("单项设置覆盖性能档位，空配置使用默认值，错误配置立即报错", () => {
  const config = getPerformanceConfig({ PERFORMANCE_PROFILE: "local-server", LIST_QUERY_CONCURRENCY: "12", EXCEL_WORKER_CONCURRENCY: " " });
  assert.equal(config.listQueryConcurrency, 12);
  assert.equal(config.excelWorkerConcurrency, 2);
  for (const value of ["0", "-1", "1.5", "NaN", "Infinity", "65"]) {
    assert.throws(() => getPerformanceConfig({ LIST_QUERY_CONCURRENCY: value }), /LIST_QUERY_CONCURRENCY/);
  }
  assert.throws(() => getPerformanceConfig({ PERFORMANCE_PROFILE: "unknown" }), /PERFORMANCE_PROFILE/);
});

test("本地档位覆盖旧URL的5连接限制，显式配置优先，连接凭证和其他参数保留", () => {
  const DATABASE_URL = "postgresql://user:p%40ss@127.0.0.1:5432/selection?schema=public&sslmode=require&connection_limit=5&pool_timeout=15";
  const local = new URL(getRuntimeDatabaseUrl({ DATABASE_URL, PERFORMANCE_PROFILE: "local-server" })!);
  assert.equal(local.searchParams.get("connection_limit"), "20");
  assert.equal(local.searchParams.get("pool_timeout"), "15");
  assert.equal(local.username, "user");
  assert.equal(local.password, "p%40ss");
  assert.equal(local.searchParams.get("sslmode"), "require");
  const high = new URL(getRuntimeDatabaseUrl({ DATABASE_URL, PERFORMANCE_PROFILE: "local-server-high" })!);
  assert.equal(high.searchParams.get("connection_limit"), "48");
  assert.equal(high.searchParams.get("pool_timeout"), "15");
  const explicit = new URL(getRuntimeDatabaseUrl({ DATABASE_URL, PERFORMANCE_PROFILE: "local-server-high", POSTGRES_CONNECTION_LIMIT: "24", POSTGRES_POOL_TIMEOUT: "20" })!);
  assert.equal(explicit.searchParams.get("connection_limit"), "24");
  assert.equal(explicit.searchParams.get("pool_timeout"), "20");
  const legacy = new URL(getRuntimeDatabaseUrl({ DATABASE_URL })!);
  assert.equal(legacy.searchParams.get("connection_limit"), "5");
  assert.equal(getRuntimeDatabaseUrl({}), undefined);
});

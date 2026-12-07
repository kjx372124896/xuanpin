type Environment = Record<string, string | undefined>;

function integer(env: Environment, key: string, fallback: number, max: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${key} 必须是 1 到 ${max} 之间的整数。`);
  }
  return value;
}

// Read after dotenv has loaded, rather than when modules are imported.
export function getPerformanceConfig(env: Environment = process.env) {
  const profile = env.PERFORMANCE_PROFILE?.trim() || "small-server";
  if (profile !== "small-server" && profile !== "local-server" && profile !== "local-server-high") {
    throw new Error("PERFORMANCE_PROFILE 只能是 small-server、local-server 或 local-server-high。");
  }
  const local = profile !== "small-server";
  const high = profile === "local-server-high";
  return {
    profile,
    listQueryConcurrency: integer(env, "LIST_QUERY_CONCURRENCY", high ? 16 : local ? 8 : 2, 64),
    searchQueryConcurrency: integer(env, "SEARCH_QUERY_CONCURRENCY", high ? 8 : local ? 4 : 2, 32),
    searchQueryWorkMemMb: integer(env, "SEARCH_QUERY_WORK_MEM_MB", high ? 64 : local ? 32 : 4, 256),
    listQueryMaxQueued: integer(env, "LIST_QUERY_MAX_QUEUED", high ? 120 : local ? 80 : 40, 1000),
    postgresConnectionLimit: integer(env, "POSTGRES_CONNECTION_LIMIT", high ? 48 : local ? 20 : 5, 100),
    postgresPoolTimeout: integer(env, "POSTGRES_POOL_TIMEOUT", 10, 300),
    importPreviewConcurrency: integer(env, "IMPORT_PREVIEW_CONCURRENCY", high ? 4 : local ? 2 : 1, 4),
    excelWorkerConcurrency: integer(env, "EXCEL_WORKER_CONCURRENCY", high ? 4 : local ? 2 : 1, 4),
    excelWorkerMemoryMb: integer(env, "EXCEL_WORKER_MEMORY_MB", high ? 2048 : local ? 1024 : 512, 4096),
    excelWorkerTimeoutMs: integer(env, "EXCEL_WORKER_TIMEOUT_MS", high ? 180_000 : local ? 120_000 : 60_000, 600_000),
  };
}

export function getRuntimeDatabaseUrl(env: Environment = process.env): string | undefined {
  if (!env.DATABASE_URL) return undefined;
  const config = getPerformanceConfig(env);
  const url = new URL(env.DATABASE_URL);
  // An explicitly selected profile replaces the old deployment-generated pool=5.
  // Without a profile, preserve existing URL settings for older installations.
  if (env.POSTGRES_CONNECTION_LIMIT?.trim() || env.PERFORMANCE_PROFILE?.trim() || !url.searchParams.has("connection_limit")) {
    url.searchParams.set("connection_limit", String(config.postgresConnectionLimit));
  }
  if (env.POSTGRES_POOL_TIMEOUT?.trim() || !url.searchParams.has("pool_timeout")) {
    url.searchParams.set("pool_timeout", String(config.postgresPoolTimeout));
  }
  return url.toString();
}

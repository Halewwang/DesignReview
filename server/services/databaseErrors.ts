const transientDatabaseCodes = new Set([
  "CONNECTION_CLOSED",
  "CONNECTION_DESTROYED",
  "CONNECT_TIMEOUT",
  "ETIMEDOUT",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "EPIPE",
  "25P03",
  "55P03",
  "57014",
  "53300",
  "57P01",
  "57P02",
  "57P03"
]);

export function isTransientDatabaseError(error: unknown) {
  const candidate = error as { code?: unknown; message?: unknown } | undefined;
  const code = typeof candidate?.code === "string" ? candidate.code.toUpperCase() : "";
  if (transientDatabaseCodes.has(code) || code.startsWith("08")) return true;
  const message = typeof candidate?.message === "string" ? candidate.message : "";
  return /\bCONNECTION_(?:CLOSED|DESTROYED)\b|\bCONNECT_TIMEOUT\b|\bETIMEDOUT\b|\bECONN(?:RESET|REFUSED)\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bEPIPE\b|terminating connection due to|connection terminated|database connection timeout|数据库连接超时/i.test(message);
}

function isDatabaseError(error: unknown) {
  const candidate = error as { code?: unknown; message?: unknown; name?: unknown; severity?: unknown; query?: unknown; parameters?: unknown } | undefined;
  const code = typeof candidate?.code === "string" ? candidate.code.toUpperCase() : "";
  const message = typeof candidate?.message === "string" ? candidate.message : "";
  return candidate?.name === "PostgresError" ||
    typeof candidate?.severity === "string" ||
    typeof candidate?.query === "string" ||
    Array.isArray(candidate?.parameters) ||
    /^[0-9A-Z]{5}$/.test(code) ||
    /postgres(?:ql)?:\/\/|\.pooler\.supabase\.com(?::\d+)?/i.test(message);
}

export function clientDatabaseErrorMessage(error: unknown) {
  if (isTransientDatabaseError(error)) return "数据库暂时不可用，请稍后重试";
  return isDatabaseError(error) ? "数据库请求失败，请稍后重试" : undefined;
}

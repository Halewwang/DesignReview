import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clientDatabaseErrorMessage, isTransientDatabaseError } from "../server/services/databaseErrors";
import { asFinalReviewError, finalReviewErrorBody } from "../server/services/finalReviewShare";

describe("Postgres connection resilience", () => {
  it("ships the upstream guard for a queued write after the socket closes", () => {
    const connectionSource = fs.readFileSync(
      path.resolve(process.cwd(), "node_modules/postgres/src/connection.js"),
      "utf8"
    );

    expect(connectionSource).toContain("const x = socket ? socket.write(chunk, fn) : false");
    expect(connectionSource).not.toContain("const x = socket.write(chunk, fn)");
  });

  it("classifies closed connections and idle transaction termination as transient", () => {
    expect(isTransientDatabaseError(Object.assign(new Error("write CONNECTION_CLOSED host:6543"), { code: "CONNECTION_CLOSED" }))).toBe(true);
    expect(isTransientDatabaseError(Object.assign(new Error("terminating connection due to idle-in-transaction timeout"), { code: "25P03" }))).toBe(true);
    expect(isTransientDatabaseError(new Error("任务名称不能为空"))).toBe(false);
  });

  it.each(["ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "57014", "55P03"])(
    "classifies %s as a temporary database failure",
    (code) => {
      const error = Object.assign(new Error("database request failed"), { code });
      expect(isTransientDatabaseError(error)).toBe(true);
      expect(clientDatabaseErrorMessage(error)).toBe("数据库暂时不可用，请稍后重试");
    }
  );

  it("never exposes database hosts or driver details to clients", () => {
    const message = clientDatabaseErrorMessage(new Error("write CONNECTION_CLOSED aws-1-ap-southeast-1.pooler.supabase.com:6543"));

    expect(message).toBe("数据库暂时不可用，请稍后重试");
    expect(message).not.toContain("supabase.com");
    expect(message).not.toContain("CONNECTION_CLOSED");
  });

  it("also hides unknown Postgres errors that contain a connection string", () => {
    const message = clientDatabaseErrorMessage(new Error("write postgresql://user:secret@database.example:6543/reviews"));

    expect(message).toBe("数据库请求失败，请稍后重试");
    expect(message).not.toContain("secret");
    expect(message).not.toContain("database.example");
  });

  it("returns a safe temporary-unavailable response for public final review database failures", () => {
    const error = asFinalReviewError(Object.assign(new Error("connect ETIMEDOUT database.example:6543"), { code: "ETIMEDOUT" }));

    expect(error.status).toBe(503);
    expect(finalReviewErrorBody(error)).toEqual({ error: "终审服务暂时不可用，请稍后重试", state: "unavailable" });
  });
});

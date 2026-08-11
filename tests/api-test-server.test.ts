import { describe, expect, it } from "vitest";
import { app } from "../server/index";
import { startTestApiServer } from "./helpers/testApiServer";

describe("API test server lifecycle", () => {
  it("reuses one explicit listener for a request burst and closes it deterministically", async () => {
    const testApi = await startTestApiServer(app);
    const address = testApi.server.address();
    expect(address && typeof address === "object" ? address.port : undefined).toEqual(expect.any(Number));

    try {
      const responses = await Promise.all(
        Array.from({ length: 100 }, () => testApi.request.get("/api/health"))
      );
      expect(responses.every((response) => response.status === 200)).toBe(true);
      expect(testApi.server.address()).toEqual(address);
    } finally {
      await testApi.close();
    }

    expect(testApi.server.listening).toBe(false);
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../server/index";
import { startTestApiServer } from "./helpers/testApiServer";

type ProviderConfig = {
  providerName: string;
  apiKey?: string;
  baseURL?: string;
  model: string;
  configured: boolean;
  keyPreview?: string;
  source: "env" | "runtime" | "preset";
};

const configuredProvider = (configured: boolean): ProviderConfig => ({
  providerName: "Test provider",
  apiKey: configured ? "private-provider-key" : undefined,
  baseURL: "https://private-provider.invalid/v1",
  model: "private-model",
  configured,
  keyPreview: configured ? "priv...-key" : undefined,
  source: "runtime"
});

let testApi: Awaited<ReturnType<typeof startTestApiServer>>;
let tempDir: string;
let aiConfigPath: string;

const adminHeaders = {
  "x-access-code": "emke.de",
  "x-actor-name": encodeURIComponent("Admin"),
  "x-actor-role": encodeURIComponent("管理员")
};

beforeAll(async () => {
  testApi = await startTestApiServer(app);
});

afterAll(async () => {
  await testApi.close();
});

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "emke-health-cache-"));
  aiConfigPath = path.join(tempDir, "ai-provider.json");
  process.env.AI_CONFIG_PATH = aiConfigPath;
  process.env.REVIEWS_DB_PATH = path.join(tempDir, "reviews.json");
  process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH = "1";
  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  delete process.env.VERCEL;
  delete process.env.AI_PROVIDER_API_KEY;
  delete process.env.OPENAI_API_KEY;
  fs.writeFileSync(aiConfigPath, JSON.stringify({ providerName: "Test provider", model: "initial-model" }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.AI_CONFIG_PATH;
  delete process.env.REVIEWS_DB_PATH;
  delete process.env.REVIEW_ALLOW_LEGACY_HEADER_AUTH;
});

describe("health provider facts cache", () => {
  it("returns only the public health allowlist and reuses provider facts for thirty seconds", async () => {
    const { resetHealthProviderFactsCacheForTest } = await import("../server/services/healthSnapshot");
    resetHealthProviderFactsCacheForTest();
    fs.writeFileSync(aiConfigPath, JSON.stringify({
      providerName: "Private provider",
      model: "private-model",
      baseURL: "https://private-provider.invalid/v1",
      apiKey: "private-provider-key"
    }));

    const first = await testApi.request.get("/api/health");
    fs.writeFileSync(aiConfigPath, "{malformed-json");
    const second = await testApi.request.get("/api/health");

    const allowedKeys = [
      "aiKeyConfigured",
      "durableStorage",
      "maxUploadDataUrlCharacters",
      "maxUploadImages",
      "ok",
      "providerFactsCacheAgeMs",
      "providerFactsCacheTtlMs",
      "sessionReady",
      "storageMode"
    ];
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(Object.keys(first.body).sort()).toEqual(allowedKeys);
    expect(Object.keys(second.body).sort()).toEqual(allowedKeys);
    expect(first.body).toMatchObject({
      aiKeyConfigured: true,
      providerFactsCacheTtlMs: 30_000,
      providerFactsCacheAgeMs: expect.any(Number),
      maxUploadImages: 9
    });
    expect(second.body.aiKeyConfigured).toBe(true);
    expect(JSON.stringify(first.body)).not.toContain("private-provider");
    expect(JSON.stringify(first.body)).not.toContain("private-model");
  });

  it("coalesces concurrent cold loads into one provider read", async () => {
    const { createHealthProviderFactsCache } = await import("../server/services/healthSnapshot");
    const cache = createHealthProviderFactsCache();
    let release: (value: ProviderConfig) => void = () => {};
    const pending = new Promise<ProviderConfig>((resolve) => { release = resolve; });
    const loader = vi.fn(() => pending);

    const reads = [cache.read(loader), cache.read(loader), cache.read(loader)];
    await Promise.resolve();
    expect(loader).toHaveBeenCalledTimes(1);
    release(configuredProvider(true));

    await expect(Promise.all(reads)).resolves.toEqual([
      expect.objectContaining({ aiKeyConfigured: true }),
      expect.objectContaining({ aiKeyConfigured: true }),
      expect.objectContaining({ aiKeyConfigured: true })
    ]);
  });

  it("refreshes exactly at the TTL boundary", async () => {
    let currentTime = 1_000;
    const { createHealthProviderFactsCache } = await import("../server/services/healthSnapshot");
    const cache = createHealthProviderFactsCache({ now: () => currentTime });
    const loader = vi.fn()
      .mockResolvedValueOnce(configuredProvider(false))
      .mockResolvedValueOnce(configuredProvider(true));

    expect((await cache.read(loader)).aiKeyConfigured).toBe(false);
    currentTime += 29_999;
    expect((await cache.read(loader)).aiKeyConfigured).toBe(false);
    expect(loader).toHaveBeenCalledTimes(1);
    currentTime += 1;
    expect((await cache.read(loader)).aiKeyConfigured).toBe(true);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("keeps an expired concurrent refresh single-flight", async () => {
    let currentTime = 1_000;
    const { createHealthProviderFactsCache } = await import("../server/services/healthSnapshot");
    const cache = createHealthProviderFactsCache({ now: () => currentTime });
    await cache.read(async () => configuredProvider(false));
    currentTime += 30_000;
    let release: (value: ProviderConfig) => void = () => {};
    const pending = new Promise<ProviderConfig>((resolve) => { release = resolve; });
    const refresh = vi.fn(() => pending);

    const reads = [cache.read(refresh), cache.read(refresh), cache.read(refresh)];
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
    release(configuredProvider(true));

    await expect(Promise.all(reads)).resolves.toEqual([
      expect.objectContaining({ aiKeyConfigured: true }),
      expect.objectContaining({ aiKeyConfigured: true }),
      expect.objectContaining({ aiKeyConfigured: true })
    ]);
  });

  it("retries immediately after a failed provider load", async () => {
    const { createHealthProviderFactsCache } = await import("../server/services/healthSnapshot");
    const cache = createHealthProviderFactsCache();
    const loader = vi.fn()
      .mockRejectedValueOnce(new Error("temporary provider-store failure"))
      .mockResolvedValueOnce(configuredProvider(true));

    await expect(cache.read(loader)).rejects.toThrow("temporary provider-store failure");
    await expect(cache.read(loader)).resolves.toMatchObject({ aiKeyConfigured: true });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("does not let an older slow load overwrite a newer published generation", async () => {
    let currentTime = 10_000;
    const { createHealthProviderFactsCache } = await import("../server/services/healthSnapshot");
    const cache = createHealthProviderFactsCache({ now: () => currentTime });
    let release: (value: ProviderConfig) => void = () => {};
    const pending = new Promise<ProviderConfig>((resolve) => { release = resolve; });
    const slowRead = cache.read(() => pending);

    currentTime += 5;
    cache.publish(configuredProvider(false));
    currentTime += 5;
    release(configuredProvider(true));

    await expect(slowRead).resolves.toMatchObject({ aiKeyConfigured: false });
    await expect(cache.read(() => Promise.reject(new Error("must not reload")))).resolves.toMatchObject({ aiKeyConfigured: false });
  });

  it("publishes only after a successful save operation", async () => {
    const { createHealthProviderFactsCache, saveAndPublishHealthProviderFacts } = await import("../server/services/healthSnapshot");
    const cache = createHealthProviderFactsCache();
    cache.publish(configuredProvider(false));

    const saved = await saveAndPublishHealthProviderFacts(
      async () => configuredProvider(true),
      cache
    );
    expect(saved.configured).toBe(true);
    await expect(cache.read(() => Promise.reject(new Error("must not reload")))).resolves.toMatchObject({ aiKeyConfigured: true });

    await expect(saveAndPublishHealthProviderFacts(
      async () => { throw new Error("write failed"); },
      cache
    )).rejects.toThrow("write failed");
    await expect(cache.read(() => Promise.reject(new Error("must not reload")))).resolves.toMatchObject({ aiKeyConfigured: true });
  });
});

describe("provider configuration route read budgets", () => {
  it("reads provider configuration once for each settings request", async () => {
    const originalRead = fs.readFileSync.bind(fs);
    let providerReads = 0;
    vi.spyOn(fs, "readFileSync").mockImplementation(((filePath: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(filePath) === aiConfigPath) providerReads += 1;
      return originalRead(filePath, ...(args as [any]));
    }) as typeof fs.readFileSync);

    const response = await testApi.request.get("/api/settings").set(adminHeaders);

    expect(response.status).toBe(200);
    expect(response.body.aiModel).toBe("initial-model");
    expect(providerReads).toBe(1);
  });

  it("saves without a confirmation reread and publishes the saved provider facts", async () => {
    const { resetHealthProviderFactsCacheForTest } = await import("../server/services/healthSnapshot");
    resetHealthProviderFactsCacheForTest();
    const originalRead = fs.readFileSync.bind(fs);
    let providerReads = 0;
    vi.spyOn(fs, "readFileSync").mockImplementation(((filePath: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(filePath) === aiConfigPath) providerReads += 1;
      return originalRead(filePath, ...(args as [any]));
    }) as typeof fs.readFileSync);

    const saved = await testApi.request
      .post("/api/settings/ai-config")
      .set(adminHeaders)
      .send({ providerName: "Saved provider", baseURL: "https://saved.invalid/v1", model: "saved-model", apiKey: "saved-private-key" });
    fs.writeFileSync(aiConfigPath, "{malformed-json");
    const health = await testApi.request.get("/api/health");

    expect(saved.status).toBe(200);
    expect(providerReads).toBe(1);
    expect(health.status).toBe(200);
    expect(health.body.aiKeyConfigured).toBe(true);
    expect(providerReads).toBe(1);
  });

  it("keeps the published health facts unchanged when the real settings save fails", async () => {
    const { resetHealthProviderFactsCacheForTest } = await import("../server/services/healthSnapshot");
    resetHealthProviderFactsCacheForTest();
    const initialHealth = await testApi.request.get("/api/health");
    expect(initialHealth.body.aiKeyConfigured).toBe(false);
    const originalWrite = fs.writeFileSync.bind(fs);
    vi.spyOn(fs, "writeFileSync").mockImplementation(((filePath: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(filePath) === aiConfigPath) throw new Error("simulated provider settings write failure");
      return originalWrite(filePath, ...(args as [any]));
    }) as typeof fs.writeFileSync);

    const failedSave = await testApi.request
      .post("/api/settings/ai-config")
      .set(adminHeaders)
      .send({ providerName: "Unsaved provider", baseURL: "https://unsaved.invalid/v1", model: "unsaved-model", apiKey: "unsaved-private-key" });
    const healthAfterFailure = await testApi.request.get("/api/health");

    expect(failedSave.status).toBe(500);
    expect(healthAfterFailure.status).toBe(200);
    expect(healthAfterFailure.body.aiKeyConfigured).toBe(false);
  });

  it("keeps health facts cached while AI execution reads the latest authoritative provider configuration", async () => {
    const { resetHealthProviderFactsCacheForTest } = await import("../server/services/healthSnapshot");
    const { runAiReview } = await import("../server/services/aiReview");
    resetHealthProviderFactsCacheForTest();
    const initialHealth = await testApi.request.get("/api/health");
    expect(initialHealth.body.aiKeyConfigured).toBe(false);
    fs.writeFileSync(aiConfigPath, JSON.stringify({
      providerName: "Authoritative provider",
      baseURL: "https://authoritative-provider.invalid/v1",
      model: "authoritative-model",
      apiKey: "authoritative-private-key"
    }));
    let requestedUrl = "";
    let requestedBody: Record<string, unknown> = {};
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      requestedUrl = String(input);
      requestedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({
        id: "chatcmpl-health-cache",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1_000),
        model: "authoritative-model",
        choices: [{
          index: 0,
          message: {
            role: "assistant",
            content: JSON.stringify({
              total_score: 86,
              conclusion: "Authoritative provider review",
              veto_issues: [],
              dimension_scores: {
                brand_consistency: { score: 22, max_score: 25, comment: "Brand" },
                layout_standard: { score: 22, max_score: 25, comment: "Layout" },
                ecommerce_expression: { score: 22, max_score: 25, comment: "Commerce" },
                delivery_standard: { score: 12, max_score: 15, comment: "Delivery" },
                design_system_discipline: { score: 8, max_score: 10, comment: "System" }
              },
              issues: []
            })
          },
          finish_reason: "stop"
        }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }));

    const review = await runAiReview({
      task: {
        id: "health-cache-authority",
        title: "Health cache authority",
        contentType: "官网 Banner",
        description: "",
        source: "upload",
        status: "ai_reviewing",
        priority: "普通",
        submitterName: "Hale",
        submitterRole: "设计师",
        createdAt: "2026-08-13T00:00:00.000Z",
        updatedAt: "2026-08-13T00:00:00.000Z",
        submissionRound: 1
      },
      frames: [],
      sections: [],
      previousIssues: []
    });
    const cachedHealth = await testApi.request.get("/api/health");

    expect(review.conclusion).toBe("Authoritative provider review");
    expect(requestedUrl).toBe("https://authoritative-provider.invalid/v1/chat/completions");
    expect(requestedBody.model).toBe("authoritative-model");
    expect(cachedHealth.body.aiKeyConfigured).toBe(false);
  });
});

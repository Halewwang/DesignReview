export const HEALTH_PROVIDER_FACTS_TTL_MS = 30_000;

export type HealthProviderFactsSource = {
  configured: boolean;
};

export type HealthProviderFactsSnapshot = {
  aiKeyConfigured: boolean;
  providerFactsCacheAgeMs: number;
  providerFactsCacheTtlMs: typeof HEALTH_PROVIDER_FACTS_TTL_MS;
};

type CachedProviderFacts = {
  aiKeyConfigured: boolean;
  publishedAtMs: number;
  generation: number;
};

export type HealthProviderFactsCache = {
  read(load: () => Promise<HealthProviderFactsSource>): Promise<HealthProviderFactsSnapshot>;
  publish(provider: HealthProviderFactsSource): HealthProviderFactsSnapshot;
  reset(): void;
};

export function createHealthProviderFactsCache(options: { now?: () => number } = {}): HealthProviderFactsCache {
  const currentTime = options.now ?? Date.now;
  let generation = 0;
  let cached: CachedProviderFacts | undefined;
  let inFlight: Promise<CachedProviderFacts> | undefined;

  const snapshot = (entry: CachedProviderFacts): HealthProviderFactsSnapshot => ({
    aiKeyConfigured: entry.aiKeyConfigured,
    providerFactsCacheAgeMs: Math.max(0, currentTime() - entry.publishedAtMs),
    providerFactsCacheTtlMs: HEALTH_PROVIDER_FACTS_TTL_MS
  });

  const publish = (provider: HealthProviderFactsSource) => {
    cached = {
      aiKeyConfigured: provider.configured === true,
      publishedAtMs: currentTime(),
      generation: ++generation
    };
    return snapshot(cached);
  };

  return {
    async read(load) {
      const ageMs = cached ? Math.max(0, currentTime() - cached.publishedAtMs) : Number.POSITIVE_INFINITY;
      if (cached && ageMs < HEALTH_PROVIDER_FACTS_TTL_MS) return snapshot(cached);

      if (!inFlight) {
        const loadGeneration = generation;
        let flight: Promise<CachedProviderFacts>;
        flight = Promise.resolve()
          .then(load)
          .then((provider) => {
            if (generation !== loadGeneration && cached) return cached;
            const loaded = {
              aiKeyConfigured: provider.configured === true,
              publishedAtMs: currentTime(),
              generation: ++generation
            };
            cached = loaded;
            return loaded;
          })
          .finally(() => {
            if (inFlight === flight) inFlight = undefined;
          });
        inFlight = flight;
      }

      return snapshot(await inFlight);
    },
    publish,
    reset() {
      generation += 1;
      cached = undefined;
      inFlight = undefined;
    }
  };
}

const providerFactsCache = createHealthProviderFactsCache();

export function readHealthProviderFacts(load: () => Promise<HealthProviderFactsSource>) {
  return providerFactsCache.read(load);
}

export function publishHealthProviderFacts(provider: HealthProviderFactsSource) {
  return providerFactsCache.publish(provider);
}

export async function saveAndPublishHealthProviderFacts<T extends HealthProviderFactsSource>(
  save: () => Promise<T>,
  cache: Pick<HealthProviderFactsCache, "publish"> = providerFactsCache
) {
  const saved = await save();
  cache.publish(saved);
  return saved;
}

export function resetHealthProviderFactsCacheForTest() {
  providerFactsCache.reset();
}

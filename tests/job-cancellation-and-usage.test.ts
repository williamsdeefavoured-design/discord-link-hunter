import { describe, expect, it, vi } from 'vitest';
import { InMemoryRepository, JobQueueManager } from '@discord-link-hunter/db';
import {
  MockSearchAdapter,
  QueryPlanner,
  SearchOrchestrator,
  SerperAdapter,
  TavilyAdapter,
  type SearchProvider,
} from '@discord-link-hunter/research';

const params = { topics: ['stocks' as const], languages: ['en' as const], depth: 1, limit: 2 };

describe('Job Cancellation, Request Gates & Provider Management', () => {
  it.each([false, true])(
    'stops an in-flight provider and keeps cancellation terminal (other worker %s)',
    async (remote) => {
      const repo = new InMemoryRepository();
      const queue = new JobQueueManager(repo);
      const job = await queue.createJob(params, undefined, 'mock');
      let enter!: () => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      let aborted = 0;
      const search = vi.spyOn(MockSearchAdapter.prototype, 'search').mockImplementation(async (_, options) => {
        enter();
        return new Promise((_, reject) =>
          options!.signal!.addEventListener(
            'abort',
            () => {
              aborted++;
              reject(new Error('cancelled'));
            },
            { once: true }
          )
        );
      });
      try {
        const run = queue.processJob(job.id);
        await entered;
        expect(await (remote ? repo.cancelActive(job.id) : queue.cancelJob(job.id))).toBe(true);
        expect((await run).status).toBe('cancelled');
        expect(aborted).toBe(search.mock.calls.length);
        expect(await repo.checkpoint(job.id, job.progress)).toBe(false);
        expect(await repo.finishJob({ ...job, status: 'completed' })).toBe(false);
        expect((await queue.processJob(job.id)).status).toBe('cancelled');
        expect(await repo.getJobResults(job.id)).toEqual([]);
      } finally {
        search.mockRestore();
      }
    }
  );

  it('caps simultaneous reservations across providers and rolls usage over at UTC midnight', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T23:59:59Z'));
      const repo = new InMemoryRepository();
      const reservations = await Promise.all(
        Array.from({ length: 9 }, (_, i) => repo.reserveRequest(i % 2 ? 'serper' : 'tavily', 1, 3))
      );
      expect(reservations.filter(Boolean)).toHaveLength(3);
      vi.setSystemTime(new Date('2026-01-02T00:00:00Z'));
      expect((await repo.getProviderStats()).tavily.requests).toBe(0);
      expect(await repo.reserveRequest('serper', 1, 3)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('records status and query, stops a rate-limited provider and keeps fallback within budget', async () => {
    const deferProvider = vi.fn(async () => {});
    const recordFailure = vi.fn(async () => {});
    const primary: SearchProvider = {
      name: 'serper',
      isAvailable: () => true,
      getDailyRequestCount: () => 0,
      search: vi.fn(async (query) => ({
        provider: 'serper' as const,
        query,
        durationMs: 0,
        items: [],
        statusCode: 429,
        retryAfterSeconds: 60,
        error: 'rate limited',
      })),
    };
    const secondary: SearchProvider = {
      ...primary,
      name: 'tavily',
      search: vi.fn(async (query) => ({ provider: 'tavily' as const, query, durationMs: 0, items: [], statusCode: 200 })),
    };
    const output = await new SearchOrchestrator({
      primaryProvider: primary,
      secondaryProvider: secondary,
      maxConcurrent: 1,
      queryPlanner: new QueryPlanner(2),
      maxQueries: 2,
      deferProvider,
      recordFailure,
    }).executeJob(params);
    expect(primary.search).toHaveBeenCalledTimes(1);
    expect(secondary.search).toHaveBeenCalledTimes(2);
    expect(deferProvider).toHaveBeenCalledWith('serper', expect.any(Date));
    expect(recordFailure).toHaveBeenCalledWith('serper');
    expect(output.progress).toMatchObject({
      queriesAttempted: 2,
      queriesSuccessful: 2,
      queriesFailed: 0,
      providerRequests: 3,
      providerErrors: [{ provider: 'serper', statusCode: 429, query: expect.any(String) }],
    });
    expect(output.results).toHaveLength(0);
  });

  it('prevents provider dispatch when reserveRequest denies or signals cooldown', async () => {
    const searchFn = vi.fn();
    const provider: SearchProvider = {
      name: 'serper',
      isAvailable: () => true,
      getDailyRequestCount: () => 0,
      search: searchFn,
    };
    const output = await new SearchOrchestrator({
      primaryProvider: provider,
      queryPlanner: new QueryPlanner(2),
      maxQueries: 2,
      reserveRequest: async () => 'cooldown',
    }).executeJob(params);

    expect(searchFn).not.toHaveBeenCalled();
    expect(output.progress.stopReason).toBe('Providers unavailable, rate-limited or out of quota');
    expect(output.progress.providerErrors[0]?.error).toContain('cooldown');
  });

  it('propagates AbortSignal to SerperAdapter and TavilyAdapter fetch calls', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn((_url: any, init: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    });

    const serper = new SerperAdapter('key', 10, fetchMock as any);
    const tavily = new TavilyAdapter('key', 10, fetchMock as any);

    const p1 = serper.search('forex', { signal: controller.signal });
    const p2 = tavily.search('forex', { signal: controller.signal });
    controller.abort();

    await expect(p1).rejects.toThrow();
    await expect(p2).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

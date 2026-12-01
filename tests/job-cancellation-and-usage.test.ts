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
import { buildServer } from '../apps/api/src/server.js';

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

  it('checks the shared cap at live submission and still allows a dry-run preview', async () => {
    const repo = new InMemoryRepository();
    await repo.recordProviderUsage('serper', 50, 50);
    const app = buildServer(repo, { bypassAuth: true });
    try {
      const submit = (dryRun: boolean) =>
        app.inject({ method: 'POST', url: '/api/jobs', payload: { ...params, mode: 'live', dryRun } });
      expect((await submit(false)).statusCode).toBe(429);
      const preview = await submit(true);
      expect(preview.statusCode).toBe(202);
      expect((await new JobQueueManager(repo).processJob(preview.json().jobId)).status).toBe('dry_run_plan');
      expect(
        (await app.inject({ method: 'POST', url: '/api/jobs/' + preview.json().jobId + '/execute', payload: { confirm: true } }))
          .statusCode
      ).toBe(429);
    } finally {
      await app.close();
    }
  }, 15_000);

  it('recovers from a transient onProgress failure so subsequent progress updates and completion still succeed', async () => {
    const provider: SearchProvider = {
      name: 'serper',
      isAvailable: () => true,
      getDailyRequestCount: () => 0,
      async search(query) {
        return {
          provider: 'serper',
          query,
          durationMs: 1,
          statusCode: 200,
          items: [
            {
              title: 'Stocks Club',
              snippet: 'https://discord.gg/recover-invite',
              url: 'https://reddit.com/r/stocks/comments/1',
            },
          ],
        };
      },
    };

    let progressCalls = 0;
    const recordedStages: string[] = [];
    const output = await new SearchOrchestrator({
      primaryProvider: provider,
      queryPlanner: new QueryPlanner(1),
      maxConcurrent: 1,
      verifyInviteFn: async (code) => ({
        code,
        canonicalUrl: `https://discord.gg/${code}`,
        status: 'valid',
        lastVerifiedAt: new Date().toISOString(),
        community: {
          id: 'guild-recover',
          name: 'Stocks English Guild',
          description: 'English stocks trading community.',
          approximateMemberCount: 1500,
        },
      }),
    }).executeJob(
      { ...params, targetPlatforms: ['reddit'] },
      async (progress) => {
        progressCalls++;
        if (progressCalls === 1) {
          throw new Error('transient checkpoint write error');
        }
        recordedStages.push(progress.stage || 'unknown');
      }
    );

    expect(progressCalls).toBeGreaterThan(2);
    expect(recordedStages.length).toBeGreaterThan(1);
    expect(recordedStages[recordedStages.length - 1]).toBe('saving');
    expect(output.results.map((r) => r.invite.code)).toEqual(['recover-invite']);
    expect(output.progress.qualifiedCommunities).toBe(1);
  });

  it('still aborts immediately when onProgress fails because AbortSignal was cancelled', async () => {
    const controller = new AbortController();
    const provider: SearchProvider = {
      name: 'serper',
      isAvailable: () => true,
      getDailyRequestCount: () => 0,
      async search(query) {
        return { provider: 'serper', query, durationMs: 1, statusCode: 200, items: [] };
      },
    };

    let calls = 0;
    await expect(
      new SearchOrchestrator({
        primaryProvider: provider,
        queryPlanner: new QueryPlanner(1),
        maxConcurrent: 1,
      }).executeJob(
        params,
        async () => {
          calls++;
          controller.abort();
          controller.signal.throwIfAborted();
        },
        controller.signal
      )
    ).rejects.toThrow();

    expect(calls).toBe(1);
  });
});

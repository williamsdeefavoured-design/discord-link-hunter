import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetConfigCache } from '../packages/config/src/index.js';
import { InMemoryRepository, JobQueueManager } from '@discord-link-hunter/db';
import { MockSearchAdapter } from '@discord-link-hunter/research';
import { buildServer } from '../apps/api/src/server.js';
import { handleInteraction } from '../apps/bot/src/commands.js';
import { DEFAULT_MEMBER_RANGE } from '@discord-link-hunter/core';

describe('includeBroaderResults precedence & default policy across Queue, API, and Bot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetConfigCache();
  });

  const baseParams = {
    topics: ['xauusd' as const],
    languages: ['ar' as const],
    country: 'SA',
    minMembers: 0,
    maxMembers: 20_000,
    depth: 1,
    limit: 5,
  };

  function stubMockFixtureSearch() {
    return vi.spyOn(MockSearchAdapter.prototype, 'search').mockImplementation(async (query) => ({
      provider: 'mock',
      query,
      durationMs: 1,
      statusCode: 200,
      items: [
        {
          title: 'Trading Discussion',
          snippet: 'Join https://discord.gg/broader-fixture for trading discussion',
          url: 'https://reddit.com/r/trading/comments/fixture1',
        },
      ],
    }));
  }

  it('keeps explicit includeBroaderResults: false strict even when SEARCH_PREFERENCE_MODE=broad', async () => {
    vi.stubEnv('SEARCH_PREFERENCE_MODE', 'broad');
    resetConfigCache();
    stubMockFixtureSearch();

    const repo = new InMemoryRepository();
    const queue = new JobQueueManager(repo);
    const job = await queue.createJob({ ...baseParams, includeBroaderResults: false }, 'web-user', 'mock');
    const finished = await queue.processJob(job.id);

    expect(finished.status).toBe('completed');
    expect(finished.results).toEqual([]);
    expect(finished.progress.broaderResults).toEqual([]);
    expect((finished.excludedResults || []).length).toBeGreaterThan(0);
  });

  it('enables broaderResults when includeBroaderResults: true even under default strict policy', async () => {
    vi.stubEnv('SEARCH_PREFERENCE_MODE', 'strict');
    resetConfigCache();
    stubMockFixtureSearch();

    const repo = new InMemoryRepository();
    const queue = new JobQueueManager(repo);
    const job = await queue.createJob({ ...baseParams, includeBroaderResults: true }, 'web-user', 'mock');
    const finished = await queue.processJob(job.id);

    expect(finished.status).toBe('completed');
    expect(finished.results).toEqual([]);
    expect(finished.progress.broaderResults?.map((r) => r.invite.code)).toEqual(['broader-fixture']);
  });

  it('defaults omitted includeBroaderResults to strict and honors SEARCH_PREFERENCE_MODE=broad when omitted', async () => {
    stubMockFixtureSearch();

    // 1) Default policy (SEARCH_PREFERENCE_MODE unset -> 'strict')
    delete process.env.SEARCH_PREFERENCE_MODE;
    resetConfigCache();
    const strictRepo = new InMemoryRepository();
    const strictQueue = new JobQueueManager(strictRepo);
    const strictJob = await strictQueue.createJob({ ...baseParams }, 'api-user', 'mock');
    const strictFinished = await strictQueue.processJob(strictJob.id);
    expect(strictFinished.progress.broaderResults).toEqual([]);

    // 2) Legacy compatibility env override (SEARCH_PREFERENCE_MODE=broad) applies only when omitted
    vi.stubEnv('SEARCH_PREFERENCE_MODE', 'broad');
    resetConfigCache();
    const broadRepo = new InMemoryRepository();
    const broadQueue = new JobQueueManager(broadRepo);
    const broadJob = await broadQueue.createJob({ ...baseParams }, 'api-user', 'mock');
    const broadFinished = await broadQueue.processJob(broadJob.id);
    expect(broadFinished.progress.broaderResults?.map((r) => r.invite.code)).toEqual(['broader-fixture']);
  });

  it('persists Discover web submissions with explicit false/true includeBroaderResults', async () => {
    vi.stubEnv('SEARCH_PREFERENCE_MODE', 'broad');
    resetConfigCache();
    const repo = new InMemoryRepository();
    const app = buildServer(repo, { bypassAuth: true });
    try {
      const strictRes = await app.inject({
        method: 'POST',
        url: '/api/jobs',
        payload: {
          topics: ['forex'],
          languages: ['en'],
          minMembers: 800,
          maxMembers: 5000,
          includeBroaderResults: false,
          depth: 1,
          limit: 5,
          mode: 'mock',
        },
      });
      expect(strictRes.statusCode).toBe(202);
      const savedStrict = await repo.getJob(strictRes.json().jobId);
      expect(savedStrict?.params.includeBroaderResults).toBe(false);

      const broadRes = await app.inject({
        method: 'POST',
        url: '/api/jobs',
        payload: {
          topics: ['forex'],
          languages: ['en'],
          includeBroaderResults: true,
          depth: 1,
          limit: 5,
          mode: 'mock',
        },
      });
      expect(broadRes.statusCode).toBe(202);
      const savedBroad = await repo.getJob(broadRes.json().jobId);
      expect(savedBroad?.params.includeBroaderResults).toBe(true);
    } finally {
      await app.close();
    }
  }, 15_000);

  it('keeps Bot /hunt omitting includeBroaderResults so it follows the default strict policy', async () => {
    delete process.env.SEARCH_PREFERENCE_MODE;
    resetConfigCache();

    let capturedParams: any;
    vi.spyOn(JobQueueManager.prototype, 'createJob').mockImplementation(async (params) => {
      capturedParams = params;
      return {
        id: 'bot-hunt-job',
        params,
        mode: 'live',
        status: 'queued',
        progress: {
          queriesPlanned: 0,
          queriesAttempted: 0,
          queriesSuccessful: 0,
          queriesFailed: 0,
          urlsDiscovered: 0,
          invitesExtracted: 0,
          uniqueInvites: 0,
          invitesChecked: 0,
          validInvites: 0,
          invalidInvites: 0,
          restrictedOrUnverified: 0,
          queriesExecuted: 0,
          invitesVerified: 0,
          validInvitesFound: 0,
          providerErrors: [],
        },
        results: [],
        createdAt: new Date().toISOString(),
      };
    });
    vi.spyOn(JobQueueManager.prototype, 'processJob').mockImplementation(async (id) => ({
      id,
      params: capturedParams,
      mode: 'live',
      status: 'completed',
      progress: {
        queriesPlanned: 1,
        queriesAttempted: 1,
        queriesSuccessful: 1,
        queriesFailed: 0,
        urlsDiscovered: 1,
        invitesExtracted: 1,
        uniqueInvites: 1,
        invitesChecked: 1,
        validInvites: 0,
        invalidInvites: 0,
        restrictedOrUnverified: 0,
        queriesExecuted: 1,
        invitesVerified: 1,
        validInvitesFound: 0,
        broaderResults: [],
        providerErrors: [],
      },
      results: [],
      createdAt: new Date().toISOString(),
    }));

    const mockInteraction = {
      commandName: 'hunt',
      user: { id: 'bot-tester' },
      deferReply: async () => {},
      editReply: async () => {},
      followUp: async () => {},
      options: {
        getString: (name: string) => (name === 'topic' ? 'xauusd' : name === 'language' ? 'ar' : null),
        getInteger: () => null,
      },
    } as any;

    await handleInteraction(mockInteraction);
    expect(capturedParams).toMatchObject({
      topics: ['xauusd'],
      languages: ['ar'],
      minMembers: DEFAULT_MEMBER_RANGE.minMembers,
      maxMembers: DEFAULT_MEMBER_RANGE.maxMembers,
    });
    expect(capturedParams.includeBroaderResults).toBeUndefined();

    // Feed /hunt's params through JobQueueManager with default strict policy -> broaderResults stays disabled
    stubMockFixtureSearch();
    const queue = new JobQueueManager(new InMemoryRepository());
    const huntJob = await queue.createJob({ ...capturedParams, country: 'SA' }, 'bot-tester', 'mock');
    const finished = await queue.processJob(huntJob.id);
    expect(finished.progress.broaderResults).toEqual([]);
  });
});

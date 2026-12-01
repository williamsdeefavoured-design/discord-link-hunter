import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildServer } from '../apps/api/src/server.js';
import { InMemoryRepository, JobQueueManager } from '../packages/db/src/index.js';
import { FastifyInstance } from 'fastify';

describe('Fastify HTTP API Routes', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildServer();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health returns 200 with service status', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body.status).toBe('ok');
    expect(body.service).toBe('discord-link-hunter-api');
    expect(body.providers).toBeDefined();
  });

  it('POST /api/jobs queues a new job and returns 202', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/jobs',
      headers: { 'x-api-key': 'dlh_dev_secret_key' },
      payload: {
        topics: ['forex'],
        languages: ['en'],
        limit: 5,
        mode: 'mock',
      },
    });

    expect(res.statusCode).toBe(202);
    const body = JSON.parse(res.payload);
    expect(body.jobId).toBeDefined();
    expect(body.mode).toBe('mock');
  });

  it('GET /api/results/job-seed-demo-01 returns seed results in sorted order (95 above 92)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/results/job-seed-demo-01',
      headers: { 'x-api-key': 'dlh_dev_secret_key' },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.payload);
    expect(body.count).toBe(3);
    // Verifies score 95 strictly precedes score 92
    expect(body.results[0].score).toBe(95);
    expect(body.results[0].invite.code).toBe('gold-scalpers-vip');
    expect(body.results[1].score).toBe(92);
    expect(body.results[1].invite.code).toBe('fx-elite-club');
    expect(body.results[2].score).toBe(88);
    expect(body.results[2].invite.code).toBe('arab-gold-traders');
  });

  it('GET /api/export/job-seed-demo-01?format=csv returns CSV content', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/export/job-seed-demo-01?format=csv',
      headers: { 'x-api-key': 'dlh_dev_secret_key' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.payload).toContain('Canonical URL');
  });

  it('GET /api/export/job-seed-demo-01?format=json returns JSON download', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/export/job-seed-demo-01?format=json',
      headers: { 'x-api-key': 'dlh_dev_secret_key' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    const parsed = JSON.parse(res.payload);
    expect(Array.isArray(parsed)).toBe(true);
  });

  it('POST /api/verify rejects invalid input format', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/verify',
      headers: { 'x-api-key': 'dlh_dev_secret_key' },
      payload: { url: 'https://google.com/search?q=not-discord' },
    });

    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.payload);
    expect(body.error).toContain('Invalid Discord invite format');
  });

  describe('Daily Provider Quota Enforcement', () => {
    it('returns 429 for live job submission when daily cap is exhausted, but allows dry-run', async () => {
      const repo = new InMemoryRepository();
      await repo.recordProviderUsage('serper', 50, 50);
      const quotaApp = buildServer(repo, { bypassAuth: true });
      try {
        const liveRes = await quotaApp.inject({
          method: 'POST',
          url: '/api/jobs',
          payload: { topics: ['forex'], languages: ['en'], limit: 5, depth: 1, mode: 'live', dryRun: false },
        });
        expect(liveRes.statusCode).toBe(429);

        const dryRes = await quotaApp.inject({
          method: 'POST',
          url: '/api/jobs',
          payload: { topics: ['forex'], languages: ['en'], limit: 5, depth: 1, mode: 'live', dryRun: true },
        });
        expect(dryRes.statusCode).toBe(202);
      } finally {
        await quotaApp.close();
      }
    });

    it('returns 409 when executing a non-dry_run_plan job', async () => {
      const repo = new InMemoryRepository();
      const queue = new JobQueueManager(repo);
      const completedJob = await queue.createJob({ topics: ['forex'], languages: ['en'], limit: 5, depth: 1 }, 'u1', 'mock');
      await queue.processJob(completedJob.id);

      const quotaApp = buildServer(repo, { bypassAuth: true });
      try {
        const res = await quotaApp.inject({
          method: 'POST',
          url: `/api/jobs/${completedJob.id}/execute`,
          payload: { confirm: true },
        });
        expect(res.statusCode).toBe(409);
      } finally {
        await quotaApp.close();
      }
    });

    it('returns 429 when executing a dry-run plan with exhausted cap, and 202 when quota remains', async () => {
      const repo = new InMemoryRepository();
      const queue = new JobQueueManager(repo);
      const dryJob = await queue.createJob(
        { topics: ['forex'], languages: ['en'], limit: 5, depth: 1, dryRun: true },
        'u1',
        'live'
      );
      await queue.processJob(dryJob.id);

      const quotaApp = buildServer(repo, { bypassAuth: true });
      try {
        // Sufficient quota remains (0/50 used, planned <= 24)
        const okRes = await quotaApp.inject({
          method: 'POST',
          url: `/api/jobs/${dryJob.id}/execute`,
          payload: { confirm: true },
        });
        expect(okRes.statusCode).toBe(202);

        // Exhaust cap and verify execute is blocked with 429
        await repo.recordProviderUsage('tavily', 50, 50);
        const blockedRes = await quotaApp.inject({
          method: 'POST',
          url: `/api/jobs/${dryJob.id}/execute`,
          payload: { confirm: true },
        });
        expect(blockedRes.statusCode).toBe(429);
      } finally {
        await quotaApp.close();
      }
    });
  });

  describe('Member Range, Broader Results & Preference Filtering', () => {
    it('validates minMembers/maxMembers and persists includeBroaderResults & depth in POST /api/jobs', async () => {
      const invalidRes = await app.inject({
        method: 'POST',
        url: '/api/jobs',
        headers: { 'x-api-key': 'dlh_dev_secret_key' },
        payload: {
          topics: ['forex'],
          languages: ['en'],
          minMembers: 5000,
          maxMembers: 800,
          mode: 'mock',
        },
      });
      expect(invalidRes.statusCode).toBe(400);

      const validRes = await app.inject({
        method: 'POST',
        url: '/api/jobs',
        headers: { 'x-api-key': 'dlh_dev_secret_key' },
        payload: {
          topics: ['forex', 'swing_trading'],
          languages: ['en'],
          minMembers: 800,
          maxMembers: 5000,
          includeBroaderResults: true,
          depth: 10,
          limit: 30,
          mode: 'mock',
          dryRun: true,
        },
      });
      expect(validRes.statusCode).toBe(202);
      const body = JSON.parse(validRes.payload);
      expect(body.params.minMembers).toBe(800);
      expect(body.params.maxMembers).toBe(5000);
      expect(body.params.includeBroaderResults).toBe(true);
      expect(body.params.depth).toBe(10);

      const jobRes = await app.inject({
        method: 'GET',
        url: `/api/jobs/${body.jobId}`,
        headers: { 'x-api-key': 'dlh_dev_secret_key' },
      });
      expect(jobRes.statusCode).toBe(200);
      const persisted = JSON.parse(jobRes.payload);
      expect(persisted.params.minMembers).toBe(800);
      expect(persisted.params.maxMembers).toBe(5000);
      expect(persisted.params.includeBroaderResults).toBe(true);
    });

    it('separates preferenceMatch=false into broaderResults, preserves excludedResults, and exports member-range headers', async () => {
      const repo = new InMemoryRepository();
      const base = {
        sources: [],
        detectedTopics: ['forex' as const],
        detectedLanguage: 'en' as const,
        isVerifiedFact: true,
      };
      const strictMatch = {
        ...base,
        score: 90,
        scoreBreakdown: {
          preferenceMatch: true,
          topicRelevance: 35,
          inviteValidity: 20,
          languageMatch: 15,
          sourceCredibility: 10,
          freshness: 5,
          activitySignal: 5,
          total: 90,
          explanations: ['Strict match'],
        },
        invite: {
          code: 'strict-match',
          canonicalUrl: 'https://discord.gg/strict-match',
          status: 'valid' as const,
          lastVerifiedAt: new Date().toISOString(),
          community: { id: 'g-strict', name: 'Strict Forex', approximateMemberCount: 1200 },
        },
      };
      const broaderOnly = {
        ...base,
        score: 60,
        scoreBreakdown: {
          preferenceMatch: false,
          topicRelevance: 15,
          inviteValidity: 20,
          languageMatch: 15,
          sourceCredibility: 5,
          freshness: 5,
          activitySignal: 0,
          total: 60,
          explanations: ['Broader match'],
        },
        invite: {
          code: 'broader-match',
          canonicalUrl: 'https://discord.gg/broader-match',
          status: 'valid' as const,
          lastVerifiedAt: new Date().toISOString(),
          community: { id: 'g-broader', name: 'Broader Guild', approximateMemberCount: 1500 },
        },
      };

      await repo.saveJob({
        id: 'job-pref-filter',
        params: { topics: ['forex'], languages: ['en'], limit: 10, depth: 1, minMembers: 800, maxMembers: 5000, includeBroaderResults: true },
        mode: 'mock',
        status: 'completed',
        createdAt: new Date().toISOString(),
        progress: {
          queriesPlanned: 1, queriesAttempted: 1, queriesSuccessful: 1, queriesFailed: 0,
          urlsDiscovered: 2, invitesExtracted: 2, uniqueInvites: 2, invitesChecked: 2,
          validInvites: 2, invalidInvites: 0, restrictedOrUnverified: 0,
          queriesExecuted: 1, invitesVerified: 2, validInvitesFound: 2, providerErrors: [],
        },
        results: [strictMatch, broaderOnly],
        excludedResults: [broaderOnly],
      });

      const localApp = buildServer(repo, { bypassAuth: true });
      try {
        const res = await localApp.inject({ method: 'GET', url: '/api/results/job-pref-filter' });
        expect(res.statusCode).toBe(200);
        const data = JSON.parse(res.payload);
        expect(data.results.map((r: any) => r.invite.code)).toEqual(['strict-match']);
        expect(data.broaderResults.map((r: any) => r.invite.code)).toEqual(['broader-match']);
        expect(data.excludedResults.map((r: any) => r.invite.code)).toEqual(['broader-match']);

        const exportRes = await localApp.inject({ method: 'GET', url: '/api/export/job-pref-filter?format=csv' });
        expect(exportRes.statusCode).toBe(200);
        expect(exportRes.headers['x-min-members']).toBe('800');
        expect(exportRes.headers['x-max-members']).toBe('5000');
        expect(exportRes.payload).toContain('Requested Min Members');
        expect(exportRes.payload).toContain('strict-match');
        expect(exportRes.payload).not.toContain('broader-match');
      } finally {
        await localApp.close();
      }
    });
  });
});

import { describe, it, expect, vi, afterEach } from 'vitest';
import { InMemoryRepository, JobQueueManager, PostgresRepository } from '../packages/db/src/index.js';
import * as dbClient from '../packages/db/src/client.js';

describe('Database Repositories & Job Queue State Machine', () => {
  it('manages job lifecycle: queued -> running -> completed', async () => {
    const repo = new InMemoryRepository();
    const queue = new JobQueueManager(repo);

    const job = await queue.createJob(
      {
        topics: ['crypto'],
        languages: ['en'],
        limit: 5,
        depth: 1,
      },
      'tester',
      'mock'
    );

    expect(job.status).toBe('queued');

    const processed = await queue.processJob(job.id);
    expect(processed.status).toBe('completed');
    expect(processed.results.length).toBeGreaterThan(0);
    expect(processed.completedAt).toBeDefined();

    const retrieved = await repo.getJob(job.id);
    expect(retrieved?.status).toBe('completed');
  });

  it('allows cancelling an active or queued job', async () => {
    const repo = new InMemoryRepository();
    const queue = new JobQueueManager(repo);

    const job = await queue.createJob(
      {
        topics: ['forex'],
        languages: ['de'],
        limit: 5,
        depth: 1,
      },
      'tester',
      'mock'
    );

    const cancelled = await queue.cancelJob(job.id);
    expect(cancelled).toBe(true);

    const retrieved = await repo.getJob(job.id);
    expect(retrieved?.status).toBe('cancelled');
  });

  it('tracks provider request counts and credits accurately', async () => {
    const repo = new InMemoryRepository();
    const beforeStats = await repo.getProviderStats();
    const initialRequests = beforeStats.serper?.requests || 0;
    const initialCredits = beforeStats.serper?.credits || 0;
    const initialErrors = beforeStats.serper?.errors || 0;

    await repo.recordProviderUsage('serper', 3, 3);
    await repo.recordProviderUsage('serper', 2, 2, 'Rate limited');

    const stats = await repo.getProviderStats();
    expect(stats.serper.requests).toBe(initialRequests + 5);
    expect(stats.serper.credits).toBe(initialCredits + 5);
    expect(stats.serper.errors).toBe(initialErrors + 1);
  });
});

describe('PostgresRepository.getJobResults legacy countryEvidenceStatus fallback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockJoinRows(rows: any[]) {
    const mockDb = {
      select: vi.fn().mockImplementation(() => ({
        from: vi.fn().mockReturnValue({
          innerJoin: vi.fn().mockReturnValue({
            leftJoin: vi.fn().mockReturnValue({
              where: vi.fn().mockReturnValue({
                orderBy: vi.fn().mockResolvedValue(rows),
              }),
            }),
          }),
        }),
      })),
    };
    vi.spyOn(dbClient, 'getDbClient').mockReturnValue(mockDb as any);
  }

  function makeLegacyRow(
    code: string,
    resultStatus: string | null,
    communityStatus: string | null
  ) {
    const now = new Date('2026-11-30T12:00:00.000Z');
    return {
      result: {
        id: `job-legacy_${code}`,
        jobId: 'job-legacy',
        inviteCode: code,
        score: 80,
        scoreBreakdown: {
          topicRelevance: 30,
          inviteValidity: 20,
          languageMatch: 15,
          sourceCredibility: 5,
          freshness: 5,
          activitySignal: 5,
          total: 80,
          explanations: [],
        },
        resultSnapshot: null,
        sourceSnapshot: [],
        detectedTopics: ['forex'],
        detectedLanguage: 'en',
        countryCode: 'GB',
        countryName: 'United Kingdom',
        countryEvidenceStatus: resultStatus,
        countrySourceUrl: 'https://example.co.uk',
        countrySupportingEvidence: 'Domain evidence',
        countryVerifiedAt: null,
        isSimulated: false,
        createdAt: now,
      },
      invite: {
        code,
        canonicalUrl: `https://discord.gg/${code}`,
        status: 'valid',
        statusReason: 'Valid',
        communityId: `guild-${code}`,
        channelId: null,
        channelName: null,
        inviterUsername: null,
        expiresAt: null,
        lastCheckedAt: now,
        createdAt: now,
      },
      community: {
        id: `guild-${code}`,
        name: `Community ${code}`,
        description: null,
        detectedLanguage: 'en',
        topics: ['forex'],
        memberCount: 1000,
        presenceCount: 100,
        icon: null,
        banner: null,
        splash: null,
        countryCode: 'GB',
        countryName: 'United Kingdom',
        countryEvidenceStatus: communityStatus,
        countrySourceUrl: 'https://example.co.uk',
        countrySupportingEvidence: 'Domain evidence',
        countryVerifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    };
  }

  it('uses community verified status when result status is unknown', async () => {
    mockJoinRows([makeLegacyRow('code-verified', 'unknown', 'verified')]);
    const repo = new PostgresRepository();
    const results = await repo.getJobResults('job-legacy');

    expect(results).toHaveLength(1);
    expect(results[0].countryEvidence?.status).toBe('verified');
    expect(results[0].countryEvidence?.countryCode).toBe('GB');
    expect(typeof results[0].countryEvidence?.lastVerifiedAt).toBe('string');
  });

  it('preserves publicly_self_declared result status', async () => {
    mockJoinRows([makeLegacyRow('code-declared', 'publicly_self_declared', 'unknown')]);
    const repo = new PostgresRepository();
    const results = await repo.getJobResults('job-legacy');

    expect(results).toHaveLength(1);
    expect(results[0].countryEvidence?.status).toBe('publicly_self_declared');
  });

  it('returns unknown when both result and community statuses are unknown or missing', async () => {
    mockJoinRows([
      makeLegacyRow('code-both-unknown', 'unknown', 'unknown'),
      makeLegacyRow('code-both-missing', null, null),
    ]);
    const repo = new PostgresRepository();
    const results = await repo.getJobResults('job-legacy');

    expect(results).toHaveLength(2);
    expect(results[0].countryEvidence?.status).toBe('unknown');
    expect(results[0].countryEvidence?.countryCode).toBeNull();
    expect(results[1].countryEvidence?.status).toBe('unknown');
    expect(results[1].countryEvidence?.countryCode).toBeNull();
  });
});

describe('extractSafeDatabaseErrorDetails', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('extracts postgres.js error fields, nested causes, and truncates long values while redacting secrets', () => {
    const fakeUrl = 'postgresql://postgres.projref123:VerySecretPass!99@pooler.example.invalid:6543/postgres';
    vi.stubEnv('DATABASE_URL', fakeUrl);
    vi.stubEnv('DIRECT_URL', 'postgres://direct_user:DirectSecretPw@db.example.invalid:5432/postgres');

    const rootCause = Object.assign(new Error(`Tenant or user not found for user "postgres.projref123" on ${fakeUrl}`), {
      code: 'XX000',
      severity_local: 'FATAL',
      detail: `password=VerySecretPass!99 token=tok_abc123 ${'x'.repeat(400)}`,
      hint: 'Check pooler configuration',
      where: 'startup handshake',
      schema_name: 'public',
      table_name: 'search_jobs',
      constraint_name: 'search_jobs_member_range',
      routine: 'supavisor_auth',
      position: '17',
    });
    const wrapper = new Error('Connection rejected via Bearer secret_bearer_token', { cause: rootCause });

    const extracted = dbClient.extractSafeDatabaseErrorDetails(wrapper);
    expect(extracted.message).toBe('Connection rejected via Bearer [REDACTED]');
    expect(extracted.cause).toMatchObject({
      code: 'XX000',
      severity: 'FATAL',
      hint: 'Check pooler configuration',
      where: 'startup handshake',
      schema: 'public',
      table: 'search_jobs',
      constraint: 'search_jobs_member_range',
      routine: 'supavisor_auth',
      position: '17',
    });
    expect(extracted.cause?.message).not.toContain('postgres.projref123');
    expect(extracted.cause?.message).not.toContain('VerySecretPass!99');
    expect(extracted.cause?.message).not.toContain('pooler.example.invalid');
    expect(extracted.cause?.detail).toContain('...[truncated]');
    expect(extracted.cause?.detail).not.toContain('VerySecretPass!99');
    expect(extracted.cause?.detail).not.toContain('tok_abc123');
  });

  it('handles circular cause references safely without infinite recursion', () => {
    const errA: Record<string, unknown> = { name: 'PostgresError', code: 'XX000', message: 'DbHandler exited' };
    const errB: Record<string, unknown> = { message: 'Upstream failure', cause: errA };
    errA.cause = errB;

    const extracted = dbClient.extractSafeDatabaseErrorDetails(errA);
    expect(extracted.code).toBe('XX000');
    expect(extracted.cause?.cause).toEqual({ message: '[Circular cause]' });
  });
});


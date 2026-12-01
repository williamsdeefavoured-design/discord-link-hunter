import {
  CommunityMetadata,
  CountryEvidence,
  DiscoveredInvite,
  identifySourcePlatform,
  RankedInviteResult,
  SearchJob,
  SearchJobParams,
  SearchJobProgress,
  VerifiedInvite,
  compareRankedResults,
} from '@discord-link-hunter/core';
import { getDbClient, isDatabaseConnectedSync } from './client.js';
import * as schema from './schema.js';
import { and, eq, desc, inArray, lt, or, sql } from 'drizzle-orm';
import { getConfig } from '@discord-link-hunter/config';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

type PreviousCommunity = { guild?: string | null; code: string; aliases?: string[] };
function matchHistory(results: Pick<RankedInviteResult, 'invite' | 'alternateInviteCodes'>[], previous: PreviousCommunity[]) {
  const guilds = new Set<string>(), knownCodes = new Set<string>(), codesWithoutGuild = new Set<string>();
  for (const row of previous) {
    if (row.guild) guilds.add(row.guild);
    for (const code of [row.code, ...(row.aliases ?? [])]) {
      knownCodes.add(code);
      if (!row.guild) codesWithoutGuild.add(code);
    }
  }
  const seen = new Set<string>();
  for (const { invite, alternateInviteCodes } of results) {
    const guild = invite.community?.id;
    const codes = [invite.code, ...(alternateInviteCodes ?? [])];
    if ((guild && guilds.has(guild)) || codes.some((c) => (guild ? codesWithoutGuild : knownCodes).has(c)))
      seen.add(guild ? 'guild:' + guild : 'invite:' + invite.code);
  }
  return seen;
}

type Usage = Record<string, { requests: number; credits: number; errors: number }>;
const emptyUsage = (): Usage => Object.fromEntries(['serper', 'tavily', 'mock'].map((p) => [p, { requests: 0, credits: 0, errors: 0 }]));
const interrupted = 'Job was interrupted by an unexpected server restart or process termination before completion.';
const todayUTC = sql`date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;
type ResultWriter = Pick<NonNullable<ReturnType<typeof getDbClient>>, 'insert' | 'select'>;

export interface LinkHunterRepository {
  isMock: boolean;
  saveJob(job: SearchJob): Promise<void>;
  claimJob(id: string): Promise<boolean>;
  checkpoint(id: string, progress?: SearchJobProgress): Promise<boolean>;
  finishJob(job: SearchJob): Promise<boolean>;
  cancelActive(id: string): Promise<boolean>;
  expireStaleJobs(cutoff: Date): Promise<string[]>;
  reserveRequest(provider: string, credits: number, cap: number): Promise<boolean | 'cooldown'>;
  deferRequests(scope: string, until: Date): Promise<void>;
  takeRequestSlot(scope: string, intervalMs: number): Promise<boolean>;
  updateJobProgress(id: string, progress: SearchJobProgress, status?: SearchJob['status']): Promise<void>;
  getJob(id: string): Promise<SearchJob | null>;
  deleteJob(id: string): Promise<boolean>;
  listJobs(limit?: number): Promise<SearchJob[]>;
  saveResults(jobId: string, results: RankedInviteResult[]): Promise<void>;
  getJobResults(jobId: string): Promise<RankedInviteResult[]>;
  getPreviouslySeen(job: SearchJob, results: Pick<RankedInviteResult, 'invite' | 'alternateInviteCodes'>[]): Promise<Set<string>>;
  recordProviderUsage(provider: string, count: number, credits?: number, error?: string): Promise<void>;
  getProviderStats(): Promise<Record<string, { requests: number; credits: number; errors: number }>>;
}

export class InMemoryRepository implements LinkHunterRepository {
  isMock = true;
  private jobs = new Map<string, SearchJob>();
  private jobResults = new Map<string, RankedInviteResult[]>();
  private storageDir: string;
  private persist = getConfig().NODE_ENV !== 'test' && process.env.VITEST !== 'true';
  private storageFile: string;
  private usageDay = new Date().toISOString().slice(0, 10);
  private usageStats: Usage = emptyUsage();
  private heartbeats = new Map<string, number>();
  private gates = new Map<string, number>();

  private refreshDay() {
    const day = new Date().toISOString().slice(0, 10);
    if (day !== this.usageDay) {
      this.usageDay = day;
      this.usageStats = emptyUsage();
    }
  }

  constructor() {
    this.storageDir = path.resolve(process.cwd(), 'data');
    this.storageFile = path.join(this.storageDir, 'jobs-store.json');

    const loaded = this.persist && this.loadFromFile();
    if (!loaded) {
      this.seedMockData();
      this.persistToFile();
    }
  }

  private persistToFile(): void {
    if (!this.persist) return;
    try {
      if (!fs.existsSync(this.storageDir)) {
        fs.mkdirSync(this.storageDir, { recursive: true });
      }
      const data = {
        jobs: Array.from(this.jobs.entries()),
        jobResults: Array.from(this.jobResults.entries()),
        usageStats: this.usageStats,
        usageDay: this.usageDay,
        heartbeats: [...this.heartbeats],
        gates: [...this.gates],
      };
      fs.writeFileSync(this.storageFile, JSON.stringify(data, null, 2), 'utf-8');
    } catch {
      // In-memory fallback if file write is not permitted
    }
  }

  private loadFromFile(): boolean {
    try {
      if (fs.existsSync(this.storageFile)) {
        const raw = fs.readFileSync(this.storageFile, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.jobs)) {
          this.jobs = new Map(parsed.jobs);
        }
        if (Array.isArray(parsed.jobResults)) {
          this.jobResults = new Map(parsed.jobResults);
        }
        if (Array.isArray(parsed.gates)) this.gates = new Map(parsed.gates);
        if (Array.isArray(parsed.heartbeats)) this.heartbeats = new Map(parsed.heartbeats);
        if (parsed.usageStats && parsed.usageDay === this.usageDay) {
          this.usageStats = parsed.usageStats;
        }
        return this.jobs.size > 0;
      }
    } catch {
      // Ignore read errors
    }
    return false;
  }

  async saveJob(job: SearchJob): Promise<void> {
    this.jobs.set(job.id, structuredClone(job));
    this.persistToFile();
  }

  async claimJob(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (job?.status !== 'queued') return false;
    job.status = 'running';
    job.startedAt = new Date().toISOString();
    return this.checkpoint(id);
  }

  async checkpoint(id: string, progress?: SearchJobProgress): Promise<boolean> {
    const job = this.jobs.get(id);
    if (job?.status !== 'running') return false;
    this.heartbeats.set(id, Date.now());
    if (progress) job.progress = structuredClone(progress);
    this.persistToFile();
    return true;
  }

  async finishJob(job: SearchJob): Promise<boolean> {
    if (this.jobs.get(job.id)?.status !== 'running') return false;
    const snapshot = structuredClone(job);
    snapshot.results.sort(compareRankedResults);
    this.jobs.set(job.id, snapshot);
    this.jobResults.set(job.id, snapshot.results);
    this.heartbeats.delete(job.id);
    this.persistToFile();
    return true;
  }

  async cancelActive(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job || !['queued', 'running'].includes(job.status)) return false;
    job.status = 'cancelled';
    job.completedAt = new Date().toISOString();
    this.heartbeats.delete(id);
    this.persistToFile();
    return true;
  }

  async expireStaleJobs(cutoff: Date): Promise<string[]> {
    const ids: string[] = [];
    for (const job of this.jobs.values()) {
      if (!['running', 'queued'].includes(job.status)) continue;
      const lastActive = this.heartbeats.get(job.id) ?? Date.parse(job.startedAt ?? job.createdAt);
      if (lastActive > cutoff.getTime()) continue;
      job.status = 'failed';
      job.errorDetails = interrupted;
      job.completedAt = new Date().toISOString();
      this.heartbeats.delete(job.id);
      ids.push(job.id);
    }
    if (ids.length) this.persistToFile();
    return ids;
  }

  async deferRequests(scope: string, until: Date): Promise<void> {
    this.gates.set(scope, Math.max(this.gates.get(scope) ?? 0, until.getTime()));
    this.persistToFile();
  }

  async takeRequestSlot(scope: string, intervalMs: number): Promise<boolean> {
    if ((this.gates.get(scope) ?? 0) > Date.now()) return false;
    this.gates.set(scope, Date.now() + intervalMs);
    this.persistToFile();
    return true;
  }

  async reserveRequest(provider: string, credits: number, cap: number): Promise<boolean | 'cooldown'> {
    this.refreshDay();
    if ((this.gates.get('search:' + provider) ?? 0) > Date.now()) return 'cooldown';
    if (this.usageStats.serper.requests + this.usageStats.tavily.requests >= cap) return false;
    await this.recordProviderUsage(provider, 1, credits);
    return true;
  }

  async updateJobProgress(id: string, progress: SearchJobProgress, status?: SearchJob['status']): Promise<void> {
    const job = this.jobs.get(id);
    if (job && ['queued', 'running'].includes(job.status)) {
      job.progress = structuredClone(progress);
      if (status) job.status = status;
      if (status === 'completed' || status === 'failed') {
        job.completedAt = new Date().toISOString();
      }
      this.jobs.set(id, job);
      this.persistToFile();
    }
  }

  async getJob(id: string): Promise<SearchJob | null> {
    return structuredClone(this.jobs.get(id) ?? null);
  }

  async deleteJob(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (job.status === 'queued' || job.status === 'running') {
      throw new Error('Cannot delete a queued or running job; wait for completion or cancel it first.');
    }
    this.jobs.delete(id);
    this.jobResults.delete(id);
    this.persistToFile();
    return true;
  }

  async listJobs(limit = 20): Promise<SearchJob[]> {
    return Array.from(this.jobs.values())
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, limit)
      .map((job) => structuredClone(job));
  }

  async saveResults(jobId: string, results: RankedInviteResult[]): Promise<void> {
    const sorted = [...results].sort(compareRankedResults);
    this.jobResults.set(jobId, sorted);
    const job = this.jobs.get(jobId);
    if (job) {
      job.results = sorted;
      this.jobs.set(jobId, job);
    }
    this.persistToFile();
  }

  async getPreviouslySeen(job: SearchJob, results: Pick<RankedInviteResult, 'invite' | 'alternateInviteCodes'>[]): Promise<Set<string>> {
    const rows: PreviousCommunity[] = [];
    for (const [id, previous] of this.jobs) {
      if (previous.mode !== job.mode || previous.createdAt >= job.createdAt) continue;
      for (const r of this.jobResults.get(id) ?? previous.results) {
        rows.push({ guild: r.invite.community?.id, code: r.invite.code, aliases: r.alternateInviteCodes });
      }
    }
    return matchHistory(results, rows);
  }

  async getJobResults(jobId: string): Promise<RankedInviteResult[]> {
    const results = this.jobResults.get(jobId) || [];
    return [...results].sort(compareRankedResults);
  }

  async recordProviderUsage(provider: string, count: number, credits = 0, error?: string): Promise<void> {
    this.refreshDay();
    if (!this.usageStats[provider]) {
      this.usageStats[provider] = { requests: 0, credits: 0, errors: 0 };
    }
    this.usageStats[provider].requests += count;
    this.usageStats[provider].credits += credits;
    if (error) {
      this.usageStats[provider].errors += 1;
    }
    this.persistToFile();
  }

  async getProviderStats(): Promise<Record<string, { requests: number; credits: number; errors: number }>> {
    this.refreshDay();
    return structuredClone(this.usageStats);
  }

  private seedMockData() {
    const mockJobId = 'job-seed-demo-01';
    const mockResults: RankedInviteResult[] = [
      {
        invite: {
          code: 'gold-scalpers-vip',
          canonicalUrl: 'https://discord.gg/gold-scalpers-vip',
          status: 'valid',
          statusReason: 'Discord invite confirmed active and valid',
          community: {
            id: 'guild-gold-202',
            name: 'Gold & XAUUSD Scalpers',
            description: 'Dedicated to Gold/XAUUSD price action and intraday trading.',
            approximateMemberCount: 8200,
            approximatePresenceCount: 1450,
            countryEvidence: {
              countryCode: 'US',
              countryName: 'United States',
              status: 'publicly_self_declared',
              sourceUrl: 'https://goldtradershub.com/invite',
              supportingEvidence: 'Live New York session gold scalping based in United States',
              lastVerifiedAt: new Date().toISOString(),
            },
          },
          lastVerifiedAt: new Date().toISOString(),
        },
        sources: [
          {
            rawUrl: 'https://discord.gg/gold-scalpers-vip',
            code: 'gold-scalpers-vip',
            canonicalUrl: 'https://discord.gg/gold-scalpers-vip',
            sourceUrl: 'https://goldtradershub.com/invite',
            sourceDomain: 'goldtradershub.com',
            provider: 'mock',
            discoveredAt: new Date().toISOString(),
            contextSnippet: 'Live New York session gold scalping: https://discord.gg/gold-scalpers-vip with 8200 members',
          },
        ],
        score: 95,
        scoreBreakdown: {
          topicRelevance: 35,
          inviteValidity: 20,
          languageMatch: 15,
          sourceCredibility: 7,
          freshness: 10,
          activitySignal: 10,
          total: 95,
          explanations: ['Matched topic: xauusd', 'Verified 8,200 members', 'Target language en matched'],
        },
        detectedTopics: ['xauusd', 'day_trading', 'technical_analysis'],
        detectedLanguage: 'en',
        countryEvidence: {
          countryCode: 'US',
          countryName: 'United States',
          status: 'publicly_self_declared',
          sourceUrl: 'https://goldtradershub.com/invite',
          supportingEvidence: 'Live New York session gold scalping based in United States',
          lastVerifiedAt: new Date().toISOString(),
        },
        isVerifiedFact: true,
        isSimulated: true,
      },
      {
        invite: {
          code: 'fx-elite-club',
          canonicalUrl: 'https://discord.gg/fx-elite-club',
          status: 'valid',
          statusReason: 'Discord invite confirmed active and valid',
          community: {
            id: 'guild-fx-101',
            name: 'Global Forex Traders Club',
            description: 'Live forex market analysis, webinars, and educational signals.',
            approximateMemberCount: 4520,
            approximatePresenceCount: 680,
            countryEvidence: {
              countryCode: 'GB',
              countryName: 'United Kingdom',
              status: 'verified',
              sourceUrl: 'https://tradingdirectory.co.uk/forex-traders-club',
              supportingEvidence: 'Authoritative ccTLD domain: tradingdirectory.co.uk',
              lastVerifiedAt: new Date().toISOString(),
            },
          },
          lastVerifiedAt: new Date().toISOString(),
        },
        sources: [
          {
            rawUrl: 'https://discord.gg/fx-elite-club',
            code: 'fx-elite-club',
            canonicalUrl: 'https://discord.gg/fx-elite-club',
            sourceUrl: 'https://tradingdirectory.co.uk/forex-traders-club',
            sourceDomain: 'tradingdirectory.co.uk',
            provider: 'mock',
            discoveredAt: new Date().toISOString(),
            contextSnippet: 'Join premier FX trading community https://discord.gg/fx-elite-club with 4500 active traders',
          },
        ],
        score: 92,
        scoreBreakdown: {
          topicRelevance: 35,
          inviteValidity: 20,
          languageMatch: 15,
          sourceCredibility: 7,
          freshness: 10,
          activitySignal: 8,
          total: 92,
          explanations: ['Matched topic: forex', 'Active community with 4,520 members', 'Target language en matched'],
        },
        detectedTopics: ['forex', 'education'],
        detectedLanguage: 'en',
        countryEvidence: {
          countryCode: 'GB',
          countryName: 'United Kingdom',
          status: 'verified',
          sourceUrl: 'https://tradingdirectory.co.uk/forex-traders-club',
          supportingEvidence: 'Authoritative ccTLD domain: tradingdirectory.co.uk',
          lastVerifiedAt: new Date().toISOString(),
        },
        isVerifiedFact: true,
        isSimulated: true,
      },
      {
        invite: {
          code: 'arab-gold-traders',
          canonicalUrl: 'https://discord.gg/arab-gold-traders',
          status: 'valid',
          statusReason: 'Discord invite confirmed active and valid',
          community: {
            id: 'guild-ar-303',
            name: 'متداولو الذهب والعملات العرب',
            description: 'مجتمع تعليمي مجاني للتحليل الفني وتداول الذهب.',
            approximateMemberCount: 3100,
            approximatePresenceCount: 420,
            countryEvidence: {
              countryCode: null,
              countryName: null,
              status: 'unknown',
              supportingEvidence: 'No geographic origin declared or authoritative domain identified',
              lastVerifiedAt: new Date().toISOString(),
            },
          },
          lastVerifiedAt: new Date().toISOString(),
        },
        sources: [
          {
            rawUrl: 'https://discord.gg/arab-gold-traders',
            code: 'arab-gold-traders',
            canonicalUrl: 'https://discord.gg/arab-gold-traders',
            sourceUrl: 'https://arab-traders.com/gold-discord',
            sourceDomain: 'arab-traders.com',
            provider: 'mock',
            discoveredAt: new Date().toISOString(),
            contextSnippet: 'سيرفر ديسكورد لتداول الذهب https://discord.gg/arab-gold-traders',
          },
        ],
        score: 88,
        scoreBreakdown: {
          topicRelevance: 35,
          inviteValidity: 20,
          languageMatch: 15,
          sourceCredibility: 7,
          freshness: 10,
          activitySignal: 8,
          total: 88,
          explanations: ['Matched topic: xauusd', 'Arabic language match', 'Active members: 3,100'],
        },
        detectedTopics: ['xauusd', 'technical_analysis', 'education'],
        detectedLanguage: 'ar',
        countryEvidence: {
          countryCode: null,
          countryName: null,
          status: 'unknown',
          supportingEvidence: 'No geographic origin declared or authoritative domain identified',
          lastVerifiedAt: new Date().toISOString(),
        },
        isVerifiedFact: true,
        isSimulated: true,
      },
    ];

    mockResults.sort(compareRankedResults);

    const seedJob: SearchJob = {
      id: mockJobId,
      ownerId: 'system-seed',
      params: {
        topics: ['forex', 'xauusd'],
        languages: ['en', 'ar'],
        country: 'all',
        limit: 10,
        depth: 1,
      },
      mode: 'mock',
      status: 'completed',
      isSimulated: true,
      progress: {
        queriesPlanned: 4,
        queriesAttempted: 4,
        queriesSuccessful: 4,
        queriesFailed: 0,
        urlsDiscovered: 6,
        invitesExtracted: 3,
        uniqueInvites: 3,
        invitesChecked: 3,
        validInvites: 3,
        invalidInvites: 0,
        restrictedOrUnverified: 0,
        queriesExecuted: 4,
        invitesVerified: 3,
        validInvitesFound: 3,
        providerErrors: [],
      },
      results: mockResults,
      createdAt: new Date(Date.now() - 3600000).toISOString(),
      startedAt: new Date(Date.now() - 3590000).toISOString(),
      completedAt: new Date(Date.now() - 3570000).toISOString(),
    };

    this.jobs.set(mockJobId, seedJob);
    this.jobResults.set(mockJobId, mockResults);
  }
}

export class PostgresRepository implements LinkHunterRepository {
  isMock = false;

  private db() {
    const db = getDbClient();
    if (!db) throw new Error('PostgreSQL connection unavailable');
    return db;
  }

  async claimJob(id: string): Promise<boolean> {
    const jobs = schema.searchJobs;
    const rows = await this.db()
      .update(jobs)
      .set({ status: 'running', startedAt: new Date(), heartbeatAt: new Date() })
      .where(and(eq(jobs.id, id), eq(jobs.status, 'queued')))
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  async checkpoint(id: string, progress?: SearchJobProgress): Promise<boolean> {
    const jobs = schema.searchJobs;
    const rows = await this.db()
      .update(jobs)
      .set({ heartbeatAt: new Date(), ...(progress ? { progress } : {}) })
      .where(and(eq(jobs.id, id), eq(jobs.status, 'running')))
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  async finishJob(job: SearchJob): Promise<boolean> {
    const jobs = schema.searchJobs;
    return this.db().transaction(async (tx) => {
      const rows = await tx
        .update(jobs)
        .set({
          status: job.status,
          completedAt: new Date(),
          progress: job.progress,
          errorDetails: job.errorDetails ?? null,
          potentialLeads: job.potentialLeads ?? null,
          plannedQueries: job.plannedQueries,
          estimatedRequests: job.estimatedRequests,
          estimatedCredits: job.estimatedCredits,
          dryRunExplanation: job.dryRunExplanation,
          languageFilterNotice: job.languageFilterNotice,
          countryFilterNotice: job.countryFilterNotice,
        })
        .where(and(eq(jobs.id, job.id), eq(jobs.status, 'running')))
        .returning({ id: jobs.id });
      if (!rows.length) return false;
      await this.writeResults(tx, job.id, job.results);
      return true;
    });
  }

  async cancelActive(id: string): Promise<boolean> {
    const jobs = schema.searchJobs;
    const rows = await this.db()
      .update(jobs)
      .set({ status: 'cancelled', completedAt: new Date() })
      .where(and(eq(jobs.id, id), inArray(jobs.status, ['queued', 'running'])))
      .returning({ id: jobs.id });
    return rows.length > 0;
  }

  async expireStaleJobs(cutoff: Date): Promise<string[]> {
    const jobs = schema.searchJobs;
    const rows = await this.db()
      .update(jobs)
      .set({ status: 'failed', errorDetails: interrupted, completedAt: new Date() })
      .where(
        and(
          inArray(jobs.status, ['running', 'queued']),
          sql`coalesce(${jobs.heartbeatAt}, ${jobs.startedAt}, ${jobs.createdAt}) <= ${cutoff.toISOString()}::timestamptz`
        )
      )
      .returning({ id: jobs.id });
    return rows.map(({ id }) => id);
  }

  async deferRequests(scope: string, until: Date): Promise<void> {
    const gates = schema.discoveryRequestGates;
    await this.db()
      .insert(gates)
      .values({ scope, availableAt: until })
      .onConflictDoUpdate({
        target: gates.scope,
        set: { availableAt: sql`greatest(${gates.availableAt}, excluded.available_at)` },
      });
  }

  async takeRequestSlot(scope: string, intervalMs: number): Promise<boolean> {
    const gates = schema.discoveryRequestGates;
    const rows = await this.db()
      .insert(gates)
      .values({
        scope,
        availableAt: sql`clock_timestamp() + ${intervalMs}::int * interval '1 millisecond'`,
      })
      .onConflictDoUpdate({
        target: gates.scope,
        set: { availableAt: sql`excluded.available_at` },
        setWhere: sql`${gates.availableAt} <= clock_timestamp()`,
      })
      .returning({ scope: gates.scope });
    return rows.length > 0;
  }

  // Serialize the check and reservation across API and bot workers sharing this database.
  async reserveRequest(provider: string, credits: number, cap: number): Promise<boolean | 'cooldown'> {
    return this.db().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(25041104)`);
      const gates = schema.discoveryRequestGates;
      const paused = await tx
        .select({ scope: gates.scope })
        .from(gates)
        .where(and(eq(gates.scope, 'search:' + provider), sql`${gates.availableAt} > clock_timestamp()`));
      if (paused.length) return 'cooldown' as const;
      const [total] = await tx
        .select({ n: sql<number>`coalesce(sum(${schema.providerUsage.requestCount}), 0)::int` })
        .from(schema.providerUsage)
        .where(and(inArray(schema.providerUsage.provider, ['serper', 'tavily']), sql`${schema.providerUsage.recordedAt} >= ${todayUTC}`));
      if (total.n >= cap) return false;
      await tx.insert(schema.providerUsage).values({
        id: randomUUID(),
        provider,
        requestCount: 1,
        estimatedCostCredits: credits,
        recordedAt: sql`clock_timestamp()`,
      });
      return true;
    });
  }

  async saveJob(job: SearchJob): Promise<void> {
    const db = getDbClient();
    if (!db) throw new Error('Database client unavailable');

    await db
      .insert(schema.searchJobs)
      .values({
        id: job.id,
        ownerId: job.ownerId ?? null,
        topics: job.params.topics,
        languages: job.params.languages,
        searchLimit: job.params.limit,
        depth: job.params.depth,
        mode: job.mode,
        status: job.status,
        progress: job.progress,
        errorDetails: job.errorDetails ?? null,
        isSimulated: Boolean(job.isSimulated),
        plannedQueries: job.plannedQueries ?? null,
        estimatedRequests: job.estimatedRequests ?? 0,
        estimatedCredits: job.estimatedCredits ?? 0,
        dryRunExplanation: job.dryRunExplanation ?? null,
        languageFilterNotice: job.languageFilterNotice ?? null,
        country: job.params.country ?? null,
        targetPlatforms: job.params.targetPlatforms ?? null,
        minMembers: job.params.minMembers ?? null,
        maxMembers: job.params.maxMembers ?? null,
        includeBroaderResults: job.params.includeBroaderResults ?? false,
        dryRunRequested: job.params.dryRun ?? false,
        potentialLeads: job.potentialLeads ?? null,
        countryFilterNotice: job.countryFilterNotice ?? null,
        createdAt: new Date(job.createdAt),
        startedAt: job.startedAt ? new Date(job.startedAt) : null,
        completedAt: job.completedAt ? new Date(job.completedAt) : null,
      })
      .onConflictDoUpdate({
        target: schema.searchJobs.id,
        set: {
          status: job.status,
          progress: job.progress,
          errorDetails: job.errorDetails ?? null,
          plannedQueries: job.plannedQueries ?? null,
          estimatedRequests: job.estimatedRequests ?? 0,
          estimatedCredits: job.estimatedCredits ?? 0,
          dryRunExplanation: job.dryRunExplanation ?? null,
          languageFilterNotice: job.languageFilterNotice ?? null,
          country: job.params.country ?? null,
          targetPlatforms: job.params.targetPlatforms ?? null,
          minMembers: job.params.minMembers ?? null,
          maxMembers: job.params.maxMembers ?? null,
          includeBroaderResults: job.params.includeBroaderResults ?? false,
          dryRunRequested: job.params.dryRun ?? false,
          potentialLeads: job.potentialLeads ?? null,
          countryFilterNotice: job.countryFilterNotice ?? null,
          startedAt: job.startedAt ? new Date(job.startedAt) : null,
          completedAt: job.completedAt ? new Date(job.completedAt) : null,
        },
      });
  }

  async updateJobProgress(id: string, progress: SearchJobProgress, status?: SearchJob['status']): Promise<void> {
    const db = getDbClient();
    if (!db) return;

    const updateData: any = {
      progress,
    };
    if (status) {
      updateData.status = status;
      if (status === 'completed' || status === 'failed') {
        updateData.completedAt = new Date();
      }
    }

    await db
      .update(schema.searchJobs)
      .set(updateData)
      .where(and(eq(schema.searchJobs.id, id), inArray(schema.searchJobs.status, ['queued', 'running'])));
  }

  /** Permanently delete a finished job, its results, and exclusively owned
   * invite/source/community data. Shared cross-job records are preserved. */
  async deleteJob(id: string): Promise<boolean> {
    const db = getDbClient();
    if (!db) throw new Error('Database client unavailable');

    return db.transaction(async (tx) => {
      const jobs = await tx.select({ status: schema.searchJobs.status })
        .from(schema.searchJobs).where(eq(schema.searchJobs.id, id)).limit(1);
      if (jobs.length === 0) return false;
      if (jobs[0].status === 'queued' || jobs[0].status === 'running') {
        throw new Error('Cannot delete a queued or running job; wait for completion or cancel it first.');
      }

      const jobLinks = await tx.select({ code: schema.searchJobResults.inviteCode })
        .from(schema.searchJobResults).where(eq(schema.searchJobResults.jobId, id));
      const inviteCodes = [...new Set(jobLinks.map((row) => row.code))];
      const sourceIds = new Set<string>();
      const communityIds = new Set<string>();

      if (inviteCodes.length > 0) {
        const references = await tx.select({ sourceId: schema.inviteSources.sourceId })
          .from(schema.inviteSources).where(inArray(schema.inviteSources.inviteCode, inviteCodes));
        for (const row of references) sourceIds.add(row.sourceId);
        const metadata = await tx.select({ communityId: schema.invites.communityId })
          .from(schema.invites).where(inArray(schema.invites.code, inviteCodes));
        for (const row of metadata) {
          if (row.communityId) communityIds.add(row.communityId);
        }
      }

      // The existing ON DELETE CASCADE removes search_job_results automatically.
      await tx.delete(schema.searchJobs).where(eq(schema.searchJobs.id, id));

      for (const code of inviteCodes) {
        const stillUsed = await tx.select({ code: schema.searchJobResults.inviteCode })
          .from(schema.searchJobResults).where(eq(schema.searchJobResults.inviteCode, code)).limit(1);
        if (stillUsed.length === 0) {
          // invite_sources and verification_history cascade with the invite.
          await tx.delete(schema.invites).where(eq(schema.invites.code, code));
        }
      }
      for (const sourceId of sourceIds) {
        const stillUsed = await tx.select({ id: schema.inviteSources.sourceId })
          .from(schema.inviteSources).where(eq(schema.inviteSources.sourceId, sourceId)).limit(1);
        if (stillUsed.length === 0) {
          await tx.delete(schema.sources).where(eq(schema.sources.id, sourceId));
        }
      }
      for (const communityId of communityIds) {
        const stillUsed = await tx.select({ id: schema.invites.code })
          .from(schema.invites).where(eq(schema.invites.communityId, communityId)).limit(1);
        if (stillUsed.length === 0) {
          await tx.delete(schema.communities).where(eq(schema.communities.id, communityId));
        }
      }
      // provider_usage is aggregate data with no job_id; do not erase shared quotas.
      return true;
    });
  }

  async getJob(id: string): Promise<SearchJob | null> {
    const db = getDbClient();
    if (!db) return null;

    const rows = await db.select().from(schema.searchJobs).where(eq(schema.searchJobs.id, id));
    if (rows.length === 0) return null;

    const r = rows[0];
    const results = await this.getJobResults(id);

    return {
      id: r.id,
      ownerId: r.ownerId ?? undefined,
      params: {
        topics: (r.topics as any) || [],
        languages: (r.languages as any) || [],
        country: r.country ?? undefined,
        targetPlatforms: r.targetPlatforms ?? undefined,
        minMembers: r.minMembers ?? undefined,
        maxMembers: r.maxMembers ?? undefined,
        includeBroaderResults: r.includeBroaderResults ?? undefined,
        limit: r.searchLimit,
        depth: r.depth,
        dryRun: r.dryRunRequested ?? (r.status === 'dry_run_plan' || Boolean(r.plannedQueries)),
      },
      potentialLeads: r.potentialLeads ?? undefined,
      mode: r.mode as any,
      status: r.status as any,
      progress: r.progress as any,
      results,
      excludedResults: (r.progress as any)?.excludedResults ?? [],
      errorDetails: r.errorDetails ?? undefined,
      isSimulated: r.isSimulated ?? false,
      plannedQueries: (r.plannedQueries as any) ?? undefined,
      estimatedRequests: r.estimatedRequests ?? undefined,
      estimatedCredits: r.estimatedCredits ?? undefined,
      dryRunExplanation: r.dryRunExplanation ?? undefined,
      languageFilterNotice: r.languageFilterNotice ?? undefined,
      countryFilterNotice: r.countryFilterNotice ?? undefined,
      createdAt: r.createdAt.toISOString(),
      startedAt: r.startedAt?.toISOString() ?? null,
      completedAt: r.completedAt?.toISOString() ?? null,
    };
  }

  async listJobs(limit = 20): Promise<SearchJob[]> {
    const db = getDbClient();
    if (!db) return [];

    const rows = await db
      .select()
      .from(schema.searchJobs)
      .orderBy(desc(schema.searchJobs.createdAt))
      .limit(limit);

    return rows.map((r) => ({
      id: r.id,
      ownerId: r.ownerId ?? undefined,
      params: {
        topics: (r.topics as any) || [],
        languages: (r.languages as any) || [],
        country: r.country ?? undefined,
        targetPlatforms: r.targetPlatforms ?? undefined,
        minMembers: r.minMembers ?? undefined,
        maxMembers: r.maxMembers ?? undefined,
        includeBroaderResults: r.includeBroaderResults ?? undefined,
        limit: r.searchLimit,
        depth: r.depth,
        dryRun: r.dryRunRequested ?? (r.status === 'dry_run_plan' || Boolean(r.plannedQueries)),
      },
      potentialLeads: r.potentialLeads ?? undefined,
      mode: r.mode as any,
      status: r.status as any,
      progress: r.progress as any,
      results: [],
      errorDetails: r.errorDetails ?? undefined,
      isSimulated: r.isSimulated ?? false,
      plannedQueries: (r.plannedQueries as any) ?? undefined,
      estimatedRequests: r.estimatedRequests ?? undefined,
      estimatedCredits: r.estimatedCredits ?? undefined,
      dryRunExplanation: r.dryRunExplanation ?? undefined,
      languageFilterNotice: r.languageFilterNotice ?? undefined,
      countryFilterNotice: r.countryFilterNotice ?? undefined,
      createdAt: r.createdAt.toISOString(),
      startedAt: r.startedAt?.toISOString() ?? null,
      completedAt: r.completedAt?.toISOString() ?? null,
    }));
  }

  async saveResults(jobId: string, results: RankedInviteResult[]): Promise<void> {
    const db = getDbClient();
    if (!db) throw new Error('Database client unavailable');
    await db.transaction((tx) => this.writeResults(tx, jobId, results));
  }

  private async writeResults(db: ResultWriter, jobId: string, results: RankedInviteResult[]) {

    for (const res of results) {
      const cEvidence = res.countryEvidence || res.invite.community?.countryEvidence;
      if (res.invite.community) {
        await db
          .insert(schema.communities)
          .values({
            id: res.invite.community.id,
            name: res.invite.community.name,
            description: res.invite.community.description ?? null,
            detectedLanguage: res.detectedLanguage,
            topics: res.detectedTopics,
            memberCount: res.invite.community.approximateMemberCount ?? null,
            presenceCount: res.invite.community.approximatePresenceCount ?? null,
            icon: res.invite.community.icon ?? null,
            banner: res.invite.community.banner ?? null,
            splash: res.invite.community.splash ?? null,
            countryCode: cEvidence?.countryCode ?? null,
            countryName: cEvidence?.countryName ?? null,
            countryEvidenceStatus: cEvidence?.status ?? 'unknown',
            countrySourceUrl: cEvidence?.sourceUrl ?? null,
            countrySupportingEvidence: cEvidence?.supportingEvidence ?? null,
            countryVerifiedAt: cEvidence?.lastVerifiedAt ? new Date(cEvidence.lastVerifiedAt) : null,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: schema.communities.id,
            set: {
              name: res.invite.community.name,
              description: res.invite.community.description ?? null,
              memberCount: res.invite.community.approximateMemberCount ?? null,
              presenceCount: res.invite.community.approximatePresenceCount ?? null,
              countryCode: cEvidence?.countryCode ?? null,
              countryName: cEvidence?.countryName ?? null,
              countryEvidenceStatus: cEvidence?.status ?? 'unknown',
              countrySourceUrl: cEvidence?.sourceUrl ?? null,
              countrySupportingEvidence: cEvidence?.supportingEvidence ?? null,
              countryVerifiedAt: cEvidence?.lastVerifiedAt ? new Date(cEvidence.lastVerifiedAt) : null,
              updatedAt: new Date(),
            },
          });
      }

      await db
        .insert(schema.invites)
        .values({
          code: res.invite.code,
          canonicalUrl: res.invite.canonicalUrl,
          status: res.invite.status,
          statusReason: res.invite.statusReason ?? null,
          communityId: res.invite.community?.id ?? null,
          channelId: res.invite.channelId ?? null,
          channelName: res.invite.channelName ?? null,
          inviterUsername: res.invite.inviterUsername ?? null,
          expiresAt: res.invite.expiresAt ? new Date(res.invite.expiresAt) : null,
          lastCheckedAt: new Date(res.invite.lastVerifiedAt),
        })
        .onConflictDoUpdate({
          target: schema.invites.code,
          set: {
            communityId: res.invite.community?.id ?? undefined,
            status: res.invite.status,
            statusReason: res.invite.statusReason ?? null,
            lastCheckedAt: new Date(res.invite.lastVerifiedAt),
          },
        });

      const resultId = `${jobId}_${res.invite.code}`;
      await db
        .insert(schema.searchJobResults)
        .values({
          id: resultId,
          jobId,
          inviteCode: res.invite.code,
          score: res.score,
          scoreBreakdown: res.scoreBreakdown,
          resultSnapshot: res,
          sourceSnapshot: res.sources,
          detectedTopics: res.detectedTopics,
          detectedLanguage: res.detectedLanguage,
          countryCode: cEvidence?.countryCode ?? null,
          countryName: cEvidence?.countryName ?? null,
          countryEvidenceStatus: cEvidence?.status ?? 'unknown',
          countrySourceUrl: cEvidence?.sourceUrl ?? null,
          countrySupportingEvidence: cEvidence?.supportingEvidence ?? null,
          countryVerifiedAt: cEvidence?.lastVerifiedAt ? new Date(cEvidence.lastVerifiedAt) : null,
        })
        .onConflictDoNothing();

      // Persist source attribution
      if (res.sources && res.sources.length > 0) {
        for (const src of res.sources) {
          const sourceUrl = src.sourceUrl || src.rawUrl;
          const sourceId = createHash('sha256').update(sourceUrl).digest('hex');
          await db
            .insert(schema.sources)
            .values({
              id: sourceId,
              url: sourceUrl,
              domain: src.sourceDomain ?? null,
              sourceType: src.provider || 'unknown',
            })
            .onConflictDoNothing({ target: schema.sources.url });

          const [storedSource] = await db
            .select({ id: schema.sources.id })
            .from(schema.sources)
            .where(eq(schema.sources.url, sourceUrl));
          await db
            .insert(schema.inviteSources)
            .values({
              inviteCode: res.invite.code,
              sourceId: storedSource.id,
              contextSnippet: src.contextSnippet ?? null,
            })
            .onConflictDoNothing();
        }
      }

      // Record verification history audit row
      await db
        .insert(schema.verificationHistory)
        .values({
          id: `vh_${Date.now()}_${Math.random().toString(36).substring(7)}`,
          inviteCode: res.invite.code,
          status: res.invite.status,
          statusReason: res.invite.statusReason ?? null,
          httpStatus: res.invite.status === 'valid' ? 200 : undefined,
          memberCount: res.invite.community?.approximateMemberCount ?? null,
          presenceCount: res.invite.community?.approximatePresenceCount ?? null,
        })
        .onConflictDoNothing();
    }
  }

  async getPreviouslySeen(job: SearchJob, results: Pick<RankedInviteResult, 'invite' | 'alternateInviteCodes'>[]): Promise<Set<string>> {
    const db = getDbClient();
    if (!db || results.length === 0) return new Set();
    const guilds = results.flatMap(({ invite }) => (invite.community?.id ? [invite.community.id] : []));
    const codes = [...new Set(results.flatMap((r) => [r.invite.code, ...(r.alternateInviteCodes ?? [])]))];
    const snapshot = schema.searchJobResults.resultSnapshot;
    const guild = sql<string | null>`case when ${snapshot} is null then ${schema.invites.communityId}
      else ${snapshot} #>> '{invite,community,id}' end`;
    const aliases = sql<string[]>`coalesce(${snapshot}->'alternateInviteCodes', '[]'::jsonb)`;
    const rows = await db
      .select({ code: schema.searchJobResults.inviteCode, guild, aliases })
      .from(schema.searchJobResults)
      .innerJoin(schema.searchJobs, eq(schema.searchJobResults.jobId, schema.searchJobs.id))
      .innerJoin(schema.invites, eq(schema.searchJobResults.inviteCode, schema.invites.code))
      .where(
        and(
          lt(schema.searchJobs.createdAt, new Date(job.createdAt)),
          eq(schema.searchJobs.mode, job.mode),
          or(
            guilds.length > 0 ? inArray(guild, guilds) : sql`false`,
            inArray(schema.searchJobResults.inviteCode, codes),
            sql`jsonb_exists_any(${aliases}, array[${sql.join(codes.map((c) => sql`${c}`), sql`, `)}]::text[])`
          )
        )
      );
    return matchHistory(results, rows);
  }

  async getJobResults(jobId: string): Promise<RankedInviteResult[]> {
    const db = getDbClient();
    if (!db) return [];

    const rows = await db
      .select({
        result: schema.searchJobResults,
        invite: schema.invites,
        community: schema.communities,
      })
      .from(schema.searchJobResults)
      .innerJoin(schema.invites, eq(schema.searchJobResults.inviteCode, schema.invites.code))
      .leftJoin(schema.communities, eq(schema.invites.communityId, schema.communities.id))
      .where(eq(schema.searchJobResults.jobId, jobId))
      .orderBy(desc(schema.searchJobResults.score));

    if (rows.length === 0) return [];

    const inviteCodes = rows.filter(({ result }) => result.sourceSnapshot === null).map(({ invite }) => invite.code);
    const sourceRows = !inviteCodes.length
      ? []
      : await db
          .select({
            inviteCode: schema.inviteSources.inviteCode,
            contextSnippet: schema.inviteSources.contextSnippet,
            source: schema.sources,
          })
          .from(schema.inviteSources)
          .innerJoin(schema.sources, eq(schema.inviteSources.sourceId, schema.sources.id))
          .where(inArray(schema.inviteSources.inviteCode, inviteCodes));

    const sourcesByCode = new Map<string, DiscoveredInvite[]>();
    for (const sr of sourceRows) {
      const list = sourcesByCode.get(sr.inviteCode) || [];
      const platformConfig = identifySourcePlatform(sr.source.domain || sr.source.url);
      list.push({
        rawUrl: sr.source.url,
        code: sr.inviteCode,
        canonicalUrl: `https://discord.gg/${sr.inviteCode}`,
        sourceUrl: sr.source.url,
        sourceDomain: sr.source.domain ?? undefined,
        sourcePlatform: platformConfig?.id || (sr.source.domain ? 'general_web' : undefined),
        sourcePlatformName: platformConfig?.name || sr.source.domain || undefined,
        sourceCategory: platformConfig?.category || (sr.source.domain ? 'general_web' : undefined),
        provider: (sr.source.sourceType as any) || 'unknown',
        discoveredAt: sr.source.discoveredAt.toISOString(),
        contextSnippet: sr.contextSnippet ?? undefined,
      });
      sourcesByCode.set(sr.inviteCode, list);
    }

    return rows.map(({ result, invite, community }) => {
      if (result.resultSnapshot) return result.resultSnapshot;

      const countryCode = result.countryCode || community?.countryCode || null;
      const countryName = result.countryName || community?.countryName || null;
      const status = (
        result.countryEvidenceStatus && result.countryEvidenceStatus !== 'unknown'
          ? result.countryEvidenceStatus
          : community?.countryEvidenceStatus && community.countryEvidenceStatus !== 'unknown'
            ? community.countryEvidenceStatus
            : 'unknown'
      ) as CountryEvidence['status'];
      const countryEvidence: CountryEvidence = {
        countryCode: status === 'unknown' ? null : countryCode,
        countryName: status === 'unknown' ? null : countryName,
        status,
        sourceUrl: result.countrySourceUrl || community?.countrySourceUrl || null,
        supportingEvidence: result.countrySupportingEvidence || community?.countrySupportingEvidence || null,
        lastVerifiedAt:
          result.countryVerifiedAt?.toISOString() ||
          community?.countryVerifiedAt?.toISOString() ||
          invite.lastCheckedAt.toISOString(),
      };

      return {
        invite: {
          code: invite.code,
          canonicalUrl: invite.canonicalUrl,
          status: invite.status as any,
          statusReason: invite.statusReason ?? undefined,
          community: community
            ? {
                id: community.id,
                name: community.name,
                description: community.description ?? null,
                approximateMemberCount: community.memberCount ?? null,
                approximatePresenceCount: community.presenceCount ?? null,
                icon: community.icon ?? null,
                banner: community.banner ?? null,
                splash: community.splash ?? null,
                countryEvidence,
              }
            : null,
          channelId: invite.channelId ?? null,
          channelName: invite.channelName ?? null,
          inviterUsername: invite.inviterUsername ?? null,
          expiresAt: invite.expiresAt?.toISOString() ?? null,
          lastVerifiedAt: invite.lastCheckedAt.toISOString(),
        },
        sources: result.sourceSnapshot ?? sourcesByCode.get(invite.code) ?? [],
        score: result.score,
        scoreBreakdown: result.scoreBreakdown as any,
        detectedTopics: (result.detectedTopics as any) || [],
        detectedLanguage: (result.detectedLanguage as any) || 'unknown',
        countryEvidence,
        isVerifiedFact: invite.status === 'valid',
      };
    }).sort(compareRankedResults);
  }

  async recordProviderUsage(provider: string, count: number, credits = 0, error?: string): Promise<void> {
    const db = getDbClient();
    if (!db) return;

    await db.insert(schema.providerUsage).values({
      id: `${Date.now()}_${Math.random().toString(36).substring(7)}`,
      provider,
      requestCount: count,
      estimatedCostCredits: credits,
      errorCategory: error ?? null,
    });
  }

  async getProviderStats(): Promise<Record<string, { requests: number; credits: number; errors: number }>> {
    const db = getDbClient();
    if (!db) {
      return emptyUsage();
    }

    const rows = await db
      .select({
        provider: schema.providerUsage.provider,
        requests: sql<number>`sum(${schema.providerUsage.requestCount})::int`,
        credits: sql<number>`coalesce(sum(${schema.providerUsage.estimatedCostCredits}), 0)::int`,
        errors: sql<number>`count(${schema.providerUsage.errorCategory})::int`,
      })
      .from(schema.providerUsage)
      .where(sql`${schema.providerUsage.recordedAt} >= ${todayUTC}`)
      .groupBy(schema.providerUsage.provider);

    const stats = emptyUsage();
    for (const { provider, requests, credits, errors } of rows) {
      stats[provider] = { requests, credits, errors };
    }

    return stats;
  }
}

let _repoInstance: LinkHunterRepository | null = null;

export function resetRepositoryInstance(instance?: LinkHunterRepository | null): void {
  _repoInstance = instance || null;
}


export function getRepository(): LinkHunterRepository {
  if (_repoInstance) {
    return _repoInstance;
  }

  const config = getConfig();

  const databaseConfigured = Boolean(
    config.DATABASE_URL || config.DIRECT_URL
  );

  if (databaseConfigured) {
    if (!isDatabaseConnectedSync()) {
      if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
        _repoInstance = new InMemoryRepository();
        return _repoInstance;
      }
      throw new Error(
        'PostgreSQL is configured but has not been verified. ' +
        'Run the database connection test before initializing the repository.'
      );
    }

    _repoInstance = new PostgresRepository();

    console.log('[DB] Using PostgreSQL repository.');

    return _repoInstance;
  }

  if (config.NODE_ENV === 'production') {
    throw new Error(
      'Production cannot use the in-memory repository.'
    );
  }

  _repoInstance = new InMemoryRepository();

  console.warn('[DB] Using development in-memory repository.');

  return _repoInstance;
}

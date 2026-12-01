import {
  SearchJob,
  SearchJobParams,
  validMemberRange,
  verifyDiscordInvite,
  verifyMockInvite,
} from '@discord-link-hunter/core';
import {
  MockSearchAdapter,
  QueryPlanner,
  PublicPageInspector,
  SearchOrchestrator,
  SearchProvider,
  SerperAdapter,
  TavilyAdapter,
} from '@discord-link-hunter/research';
import { getConfig } from '@discord-link-hunter/config';
import { getRepository, LinkHunterRepository } from './repositories.js';

export class JobQueueManager {
  private repo: LinkHunterRepository;
  private static controllers = new Map<string, AbortController>();
  private static activeJobs = new Map<string, Promise<SearchJob>>();

  constructor(repo?: LinkHunterRepository) {
    this.repo = repo || getRepository();
  }

  /**
   * Returns whether a job is currently active in memory.
   */
  static isJobActive(jobId: string): boolean {
    return JobQueueManager.activeJobs.has(jobId);
  }

  async createJob(params: SearchJobParams, ownerId?: string, forceMode?: 'mock' | 'live'): Promise<SearchJob> {
    if (!validMemberRange(params.minMembers, params.maxMembers)) {
      throw new Error('Invalid membership range');
    }
    const automatedTest = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
    if (!automatedTest && forceMode === 'mock') {
      throw new Error('Simulated discoveries are disabled outside automated tests.');
    }
    const mode: 'mock' | 'live' = automatedTest ? (forceMode ?? 'mock') : 'live';

    const job: SearchJob = {
      id: `job-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      ownerId,
      params,
      mode,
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
      isSimulated: mode === 'mock',
    };

    await this.repo.saveJob(job);
    return job;
  }

  async processJob(jobId: string): Promise<SearchJob> {
    // If job is already executing in this process, return existing promise to avoid duplicate execution
    const existing = JobQueueManager.activeJobs.get(jobId);
    if (existing) {
      return existing;
    }

    const task = this.runClaimed(jobId);
    JobQueueManager.activeJobs.set(jobId, task);

    try {
      return await task;
    } finally {
      JobQueueManager.activeJobs.delete(jobId);
    }
  }

  private async runClaimed(jobId: string): Promise<SearchJob> {
    const claimed = await this.repo.claimJob(jobId);
    const job = await this.repo.getJob(jobId);
    if (!job) throw new Error(`Job ${jobId} not found`);
    if (!claimed || job.status !== 'running') {
      return job;
    }

    const config = getConfig();
    const controller = new AbortController();
    JobQueueManager.controllers.set(jobId, controller);
    let heartbeatBusy = false;
    const heartbeat = setInterval(async () => {
      if (heartbeatBusy) return;
      heartbeatBusy = true;
      try {
        if (!(await this.repo.checkpoint(jobId))) controller.abort();
      } catch {
        controller.abort();
      } finally {
        heartbeatBusy = false;
      }
    }, 1500);
    heartbeat.unref();

    try {
      // Configure providers according to job mode
      let orchestrator: SearchOrchestrator;

      if (job.mode === 'live') {
        // Enforce strict Live Mode without silent fallback to mock
        if (!job.params.dryRun && !config.SERPER_API_KEY && !config.TAVILY_API_KEY) {
          throw new Error(
            'Live Mode requires SERPER_API_KEY or TAVILY_API_KEY to be configured. No API keys found in environment.'
          );
        }

        let primary: SearchProvider;
        let secondary: SearchProvider | undefined;

        if (config.SERPER_API_KEY) {
          primary = new SerperAdapter(config.SERPER_API_KEY, config.SEARCH_DAILY_PROVIDER_REQUEST_CAP);
          if (config.TAVILY_API_KEY) {
            secondary = new TavilyAdapter(config.TAVILY_API_KEY, config.SEARCH_DAILY_PROVIDER_REQUEST_CAP);
          }
        } else {
          primary = new TavilyAdapter(config.TAVILY_API_KEY!, config.SEARCH_DAILY_PROVIDER_REQUEST_CAP);
        }

        orchestrator = new SearchOrchestrator({
          primaryProvider: primary,
          secondaryProvider: secondary,
          queryPlanner: new QueryPlanner(config.SEARCH_MAX_QUERIES_PER_JOB),
          maxConcurrent: config.SEARCH_MAX_CONCURRENT_REQUESTS,
          includeBroadMatches: config.SEARCH_PREFERENCE_MODE === 'broad',
          timedSecondsPerDepth: config.SEARCH_TIMED_SECONDS_PER_DEPTH,
          timedMaxRequests: config.SEARCH_TIMED_MAX_REQUESTS,
          previouslySeenInvites: (codes) =>
            this.repo.getPreviouslySeen(
              job,
              codes.map((code) => ({
                invite: { code, canonicalUrl: 'https://discord.gg/' + code, status: 'unknown', lastVerifiedAt: '' },
              }))
            ),
          reserveRequest: (provider, credits) =>
            this.repo.reserveRequest(provider, credits, config.SEARCH_DAILY_PROVIDER_REQUEST_CAP),
          deferProvider: (provider, until) => this.repo.deferRequests('search:' + provider, until),
          recordFailure: (provider) => this.repo.recordProviderUsage(provider, 0, 0, 'request_failed'),
          maxQueries: config.SEARCH_MAX_QUERIES_PER_JOB,
          resultsPerQuery: config.SEARCH_MAX_RESULTS_PER_QUERY,
          pageInspector: config.SEARCH_APPROVED_PAGE_PREFIXES.length
            ? new PublicPageInspector(config.SEARCH_APPROVED_PAGE_PREFIXES, undefined, {
                take: (origin, ms) => this.repo.takeRequestSlot('page:' + origin, ms),
                defer: (origin, until) => this.repo.deferRequests('page:' + origin, until),
              })
            : undefined,
          verifyInviteFn: async (code, signal) => {
            if (!(await this.repo.takeRequestSlot('discord:invites', 0))) {
              return {
                code,
                status: 'rate_limited',
                canonicalUrl: 'https://discord.gg/' + code,
                lastVerifiedAt: new Date().toISOString(),
                statusReason: 'Discord cooldown from a prior response',
              };
            }
            signal?.throwIfAborted();
            const verified = await verifyDiscordInvite(code, fetch, signal);
            if (verified.status === 'rate_limited') {
              await this.repo.deferRequests(
                'discord:invites',
                new Date(Date.now() + Math.max(1, verified.retryAfterSeconds ?? 60) * 1000)
              );
            }
            return verified;
          },
          isSimulated: false,
        });
      } else {
        // Explicit Mock Mode using simulated adapter and deterministic verifier
        const mockPrimary = new MockSearchAdapter();
        orchestrator = new SearchOrchestrator({
          primaryProvider: mockPrimary,
          queryPlanner: new QueryPlanner(config.SEARCH_MAX_QUERIES_PER_JOB),
          maxConcurrent: config.SEARCH_MAX_CONCURRENT_REQUESTS,
          includeBroadMatches: config.SEARCH_PREFERENCE_MODE === 'broad',
          timedSecondsPerDepth: config.SEARCH_TIMED_SECONDS_PER_DEPTH,
          timedMaxRequests: config.SEARCH_TIMED_MAX_REQUESTS,
          verifyInviteFn: verifyMockInvite,
          isSimulated: true,
        });
      }

      // Execute search orchestration
      const {
        results,
        excludedResults,
        progress,
        potentialLeads,
        dryRun,
        plannedQueries,
        estimatedRequests,
        estimatedCredits,
        dryRunExplanation,
        languageFilterNotice,
        countryFilterNotice,
      } = await orchestrator.executeJob(
        job.params,
        async (currentProgress) => {
          controller.signal.throwIfAborted();
          if (!(await this.repo.checkpoint(jobId, currentProgress))) controller.abort();
          controller.signal.throwIfAborted();
        },
        controller.signal
      );

      controller.signal.throwIfAborted();

      // Record mock usage (live mode usage is recorded atomically via reserveRequest)
      if (!dryRun && job.mode === 'mock') {
        await this.repo.recordProviderUsage('mock', progress.queriesAttempted, 0);
      }

      job.languageFilterNotice = languageFilterNotice;
      job.countryFilterNotice = countryFilterNotice;

      // Determine final status
      let finalStatus: SearchJob['status'] = 'completed';
      if (dryRun) {
        finalStatus = 'dry_run_plan';
        job.plannedQueries = plannedQueries;
        job.estimatedRequests = estimatedRequests;
        job.estimatedCredits = estimatedCredits;
        job.dryRunExplanation = dryRunExplanation;
      } else {
        const interruptedSearch =
          progress.queriesFailed > 0 ||
          progress.restrictedOrUnverified > 0 ||
          (progress.queriesSuccessful === 0 && progress.providerErrors.length > 0) ||
          progress.stopReason?.startsWith('Providers unavailable') ||
          progress.stopReason?.includes('time budget') ||
          Boolean(progress.pageOutcomes?.['Page unavailable within request limits']);
        if (interruptedSearch) {
          finalStatus = progress.queriesSuccessful === 0 ? 'failed' : 'partial';
          if (finalStatus === 'failed') {
            job.errorDetails =
              progress.providerErrors
                .slice(0, 3)
                .map((e) => `[${e.provider}] ${e.error}`)
                .join(' · ') || progress.stopReason;
          }
        }
      }

      job.status = finalStatus;
      job.progress = {
        ...progress,
        excludedResults: excludedResults || [],
      };
      job.results = results;
      job.excludedResults = excludedResults || [];
      job.potentialLeads = potentialLeads;
      job.completedAt = new Date().toISOString();

      if (await this.repo.finishJob(job)) return job;
    } catch (err: any) {
      // A guarded finish cannot overwrite cancellation, a reaper decision or deletion.
      const failed: SearchJob = {
        ...job,
        status: 'failed',
        results: [],
        completedAt: new Date().toISOString(),
        errorDetails:
          err instanceof Error && err.message.startsWith('Live Mode requires')
            ? err.message
            : 'Job execution interrupted',
      };
      const latest = await this.repo.getJob(jobId);
      if (latest?.status === 'running') {
        failed.progress = latest.progress;
        if (await this.repo.finishJob(failed)) return failed;
      }
    } finally {
      clearInterval(heartbeat);
      JobQueueManager.controllers.delete(jobId);
    }

    const terminal = await this.repo.getJob(jobId);
    if (!terminal) throw new Error('Job removed after execution stopped');
    return terminal;
  }

  async cancelJob(jobId: string): Promise<boolean> {
    const changed = await this.repo.cancelActive(jobId);
    if (changed) JobQueueManager.controllers.get(jobId)?.abort();
    return changed;
  }

  /**
   * Detects and recovers jobs left in 'running' or 'queued' state past the stale cutoff.
   */
  async recoverAbandonedJobs(options?: {
    olderThanMs?: number;
  }): Promise<{ recoveredCount: number; jobIds: string[] }> {
    const cutoff = new Date(Date.now() - (options?.olderThanMs ?? 5 * 60_000));
    const jobIds = await this.repo.expireStaleJobs(cutoff);
    return { recoveredCount: jobIds.length, jobIds };
  }
}


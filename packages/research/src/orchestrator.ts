import {
  DiscoveredInvite,
  extractDiscordInvites,
  identifySourcePlatform,
  PotentialCommunityLead,
  RankedInviteResult,
  deduplicateCommunityResults,
  rankInviteResults,
  SearchJobParams,
  SearchJobProgress,
  VerifiedInvite,
  verifyDiscordInvite,
  detectTopicsFromText,
  detectLanguageEvidence,
  getCountryName,
  hasNonTradingContext,
  matchesCountryFilter,
  validMemberRange,
} from '@discord-link-hunter/core';
import type { PageInspector } from './public-pages.js';
import { QueryPlanner } from './query-planner.js';
import { ProviderSearchResult, QueryPlanItem, SearchProvider } from './types.js';

export interface SearchOrchestratorOptions {
  primaryProvider: SearchProvider;
  secondaryProvider?: SearchProvider;
  queryPlanner?: QueryPlanner;
  maxConcurrent?: number;
  verifyInviteFn?: (code: string, signal?: AbortSignal) => Promise<VerifiedInvite>;
  pageInspector?: PageInspector;
  maxQueries?: number;
  resultsPerQuery?: number;
  reserveRequest?: (provider: string, credits: number) => Promise<boolean | 'cooldown'>;
  deferProvider?: (provider: string, until: Date) => Promise<void>;
  recordFailure?: (provider: string) => Promise<void>;
  isSimulated?: boolean;
  includeBroadMatches?: boolean;
  timedSecondsPerDepth?: number;
  timedMaxRequests?: number;
  previouslySeenInvites?: (codes: string[]) => Promise<Set<string>>;
}

export interface OrchestrationResult {
  results: RankedInviteResult[];
  excludedResults?: RankedInviteResult[];
  progress: SearchJobProgress;
  potentialLeads?: PotentialCommunityLead[];
  dryRun?: boolean;
  plannedQueries?: QueryPlanItem[];
  estimatedRequests?: number;
  estimatedCredits?: number;
  dryRunExplanation?: string;
  languageFilterNotice?: string;
  countryFilterNotice?: string;
  providerUsage?: Record<string, number>;
}

export class SearchOrchestrator {
  private primaryProvider: SearchProvider;
  private secondaryProvider?: SearchProvider;
  private queryPlanner: QueryPlanner;
  private maxConcurrent: number;
  private verifyInviteFn: NonNullable<SearchOrchestratorOptions['verifyInviteFn']>;
  private isSimulated: boolean;
  private includeBroadMatches: boolean;

  constructor(private options: SearchOrchestratorOptions) {
    this.primaryProvider = options.primaryProvider;
    this.secondaryProvider = options.secondaryProvider;
    this.queryPlanner = options.queryPlanner || new QueryPlanner();
    this.maxConcurrent = Math.max(1, Math.min(8, Math.floor(options.maxConcurrent || 2)));
    this.verifyInviteFn = options.verifyInviteFn ?? ((code, signal) => verifyDiscordInvite(code, fetch, signal));
    this.includeBroadMatches = options.includeBroadMatches ?? false;
    this.isSimulated = options.isSimulated ?? (options.primaryProvider.name === 'mock');
  }

  async executeJob(
    params: SearchJobParams,
    onProgress?: (progress: SearchJobProgress) => void | Promise<void>,
    signal: AbortSignal = new AbortController().signal
  ): Promise<OrchestrationResult> {
    if (!validMemberRange(params.minMembers, params.maxMembers)) throw new Error('Invalid membership range');
    const timedMode = params.depth === 5 || params.depth === 10 || params.depth === 20;
    signal.throwIfAborted();
    const timeBudgetMs = timedMode
      ? params.depth * (this.options.timedSecondsPerDepth ?? 12) * 1000
      : params.depth === 2
        ? 90000
        : 45000;
    const deadline = Date.now() + timeBudgetMs;
    const searchDeadline = deadline - timeBudgetMs / 3;
    const defaultBudget = timedMode
      ? Math.min(params.depth === 5 ? 36 : params.depth === 10 ? 60 : 96, this.options.timedMaxRequests ?? Infinity)
      : 24;
    const queryBudget = Math.min(this.options.maxQueries ?? defaultBudget, defaultBudget);
    const requestBudget =
      timedMode && this.options.timedMaxRequests !== undefined
        ? Math.min(queryBudget * 2, this.options.timedMaxRequests)
        : queryBudget * 2;
    const pageBudget = this.options.pageInspector ? (timedMode ? Math.min(18, params.depth + 2) : 4) : 0;
    const adaptiveSlots = params.depth > 1 ? Math.min(3, Math.floor(queryBudget / 4)) : 0;
    const base = timedMode ? this.queryPlanner.generatePlan(params, queryBudget) : this.queryPlanner.generatePlan(params);
    const plan = base.slice(0, queryBudget - adaptiveSlots);
    const initialBudget = params.limit * 2;
    const verificationBudget = timedMode ? params.limit * 4 : Math.max(initialBudget, Math.min(params.limit * 4, 60));
    const withinDeadline = async <T>(end: number, operation: (requestSignal: AbortSignal) => Promise<T>): Promise<T> => {
      signal.throwIfAborted();
      if (Date.now() >= end) throw new Error('Search time budget reached');
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, end - Date.now()))]);
      let onAbort: () => void = () => {};
      try {
        return await Promise.race([
          new Promise<never>((_, reject) => {
            onAbort = () => reject(new Error('Request cancelled or time budget reached'));
            requestSignal.addEventListener('abort', onAbort, { once: true });
          }),
          operation(requestSignal),
        ]);
      } finally {
        requestSignal.removeEventListener('abort', onAbort);
      }
    };
    const wideningBudget = params.depth === 1 ? Math.min(6, plan.length, queryBudget - plan.length) : 0;
    const plannedKeys = new Set(plan.map(({ language, query }) => language + ':' + query));
    const widerPlan = wideningBudget
      ? this.queryPlanner
          .generatePlan(params, plan.length + wideningBudget)
          .filter(({ language, query }) => !plannedKeys.has(language + ':' + query))
          .slice(0, wideningBudget)
      : [];

    const progress: SearchJobProgress = {
      queriesPlanned: plan.length,
      queriesAttempted: 0,
      queriesSuccessful: 0,
      queriesFailed: 0,
      urlsDiscovered: 0,
      sourceHits: 0,
      pagesAttempted: 0,
      pagesInspected: 0,
      pageOutcomes: {},
      verifiedServers: 0,
      providerRequests: 0,
      budgets: {
        queries: queryBudget,
        providerRequests: requestBudget,
        pages: pageBudget,
        invites: verificationBudget,
        seconds: timeBudgetMs / 1000,
      },
      qualifiedCommunities: 0,
      invitesExtracted: 0,
      uniqueInvites: 0,
      invitesChecked: 0,
      validInvites: 0,
      invalidInvites: 0,
      restrictedOrUnverified: 0,
      potentialLeadsCount: 0,
      leadsWithoutInvite: 0,
      queriesExecuted: 0,
      invitesVerified: 0,
      validInvitesFound: 0,
      providerErrors: [],
      providerUsage: {},
    };

    let lastCheckpoint = Promise.resolve();
    const publish = () => {
      if (!onProgress) return Promise.resolve();
      const snapshot = structuredClone(progress);
      const next = lastCheckpoint
        .catch(() => undefined)
        .then(async () => {
          signal.throwIfAborted();
          try {
            await onProgress(snapshot);
          } catch (error) {
            signal.throwIfAborted();
            // Isolate transient progress-callback failures so discovery and later updates can continue.
          }
        });
      lastCheckpoint = next.catch(() => undefined);
      return next;
    };

    if (params.dryRun) {
      const plannedQueries = [
        ...base.slice(0, queryBudget),
        ...widerPlan.map((item, index) => ({ ...item, priority: plan.length + index + 1 })),
      ];
      progress.queriesPlanned = plannedQueries.length;
      const estimatedRequests = Math.min(queryBudget, plan.length + widerPlan.length + adaptiveSlots) * 2;
      const estimatedCredits = estimatedRequests * (params.depth === 2 ? 2 : 1);
      const dryRunExplanation =
        'Dry Run generated the multilingual query strategy without dispatching external network requests. ' +
        'Zero queries were sent to Serper/Tavily, no Discord invite endpoints were pinged, ' +
        'and zero API credits were consumed. Review the query plan and estimated usage below before launching.';

      return {
        results: [],
        progress,
        dryRun: true,
        plannedQueries,
        estimatedRequests,
        estimatedCredits,
        dryRunExplanation,
      };
    }

    const discoveredInvitesMap = new Map<string, DiscoveredInvite[]>();
    const potentialLeads: PotentialCommunityLead[] = [];
    const seenLeadUrls = new Set<string>();
    const sourceUrls = new Set<string>();
    const indexedInviteUrls = new Set<string>();
    const recordSource = (url: string) => {
      sourceUrls.add(url.split('#')[0]);
      progress.urlsDiscovered = sourceUrls.size;
    };
    const providerUsage: Record<string, number> = {
      serper: 0,
      tavily: 0,
      mock: 0,
    };

    const disabledProviders = new Set<SearchProvider>();
    let allocatedRequests = 0;
    let searchTimeExhausted = false;
    const dispatchedQueries = new Set<string>();
    const cooldown = new Map<SearchProvider, number>();
    const canSearch = (provider?: SearchProvider) =>
      provider &&
      !disabledProviders.has(provider) &&
      provider.isAvailable() &&
      (cooldown.get(provider) ?? 0) <= Date.now();
    const rememberError = (provider: string, error: string, query: string, statusCode?: number) => {
      if (progress.providerErrors.length < 30)
        progress.providerErrors.push({ provider, error, query, statusCode, timestamp: new Date().toISOString() });
    };
    const search = async (provider: SearchProvider | undefined, item: QueryPlanItem): Promise<ProviderSearchResult | undefined> => {
      signal.throwIfAborted();
      if (!provider || !canSearch(provider) || allocatedRequests >= requestBudget) return;
      if (Date.now() >= searchDeadline) {
        searchTimeExhausted = true;
        return;
      }
      allocatedRequests++;
      const granted =
        (await this.options.reserveRequest?.(provider.name, provider.name === 'tavily' && params.depth === 2 ? 2 : 1)) ?? true;
      if (granted !== true) {
        allocatedRequests--;
        disabledProviders.add(provider);
        rememberError(
          provider.name,
          granted === 'cooldown' ? 'Provider cooldown is active' : 'Daily research request quota exhausted',
          item.query
        );
        return;
      }
      const result = await withinDeadline(searchDeadline, (requestSignal) => {
        const key = item.language + ':' + item.query;
        dispatchedQueries.add(key);
        progress.queriesAttempted = progress.queriesExecuted = dispatchedQueries.size;
        progress.providerRequests!++;
        providerUsage[provider.name]++;
        const tally = (progress.providerUsage![provider.name] ??= { requests: 0, estimatedCredits: 0, failures: 0 });
        tally.requests++;
        tally.estimatedCredits += provider.name === 'mock' ? 0 : provider.name === 'tavily' && params.depth === 2 ? 2 : 1;
        const request = provider.search(item.query, {
          language: item.language,
          country: params.country,
          depth: params.depth === 2 ? 2 : 1,
          limit: this.options.resultsPerQuery ?? 10,
          includePageContent: timedMode && provider.name === 'tavily',
          signal: requestSignal,
        });
        return Promise.all([request, publish()]).then(([res]) => res);
      }).catch((error: unknown): ProviderSearchResult => ({
        provider: provider.name,
        query: item.query,
        items: [],
        statusCode: 0,
        durationMs: 0,
        error: error instanceof Error ? error.message : 'Provider request failed',
      }));
      signal.throwIfAborted();
      if (result.statusCode === 200 && !result.error) progress.sourceHits = (progress.sourceHits ?? 0) + result.items.length;
      if (result.isPermanentError) disabledProviders.add(provider);
      if (result.statusCode === 429 || result.retryAfterSeconds !== undefined) {
        const until = Date.now() + Math.max(1, result.retryAfterSeconds ?? 60) * 1000;
        cooldown.set(provider, until);
        await this.options.deferProvider?.(provider.name, new Date(until));
      }
      if (result.error || result.statusCode !== 200) {
        if (progress.providerUsage![provider.name]) progress.providerUsage![provider.name].failures++;
        await this.options.recordFailure?.(provider.name);
        rememberError(provider.name, result.error || `HTTP ${result.statusCode}`, item.query, result.statusCode);
      }
      return result;
    };
    const succeeded = (result?: ProviderSearchResult) => result?.statusCode === 200 && !result.error;
    const sourceAllowed = (raw: string) => {
      try {
        const url = new URL(raw);
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return false;
        const id = identifySourcePlatform(url.href)?.id;
        if (id === 'discord_discovery' && /^\/(?:channels|login|oauth2|api)\b/i.test(url.pathname)) return false;
        return (
          !params.targetPlatforms?.length ||
          Boolean(
            id &&
              params.targetPlatforms.includes(id) &&
              (id !== 'discord_discovery' || /^\/servers(?:\/|$)/i.test(url.pathname))
          )
        );
      } catch {
        return false;
      }
    };
    const addInvite = (invite: DiscoveredInvite) => {
      progress.invitesExtracted++;
      const sources = discoveredInvitesMap.get(invite.code) ?? [];
      if (!sources.some((s) => s.sourceUrl === invite.sourceUrl && s.evidenceMethod === invite.evidenceMethod))
        sources.push(invite);
      discoveredInvitesMap.set(invite.code, sources);
      progress.uniqueInvites = discoveredInvitesMap.size;
    };
    const processedQueries = new Set<string>();
    // Execute queries in bounded concurrent batches
    const runQueries = async (queries: QueryPlanItem[]) => {
      for (let i = 0; i < queries.length; i += this.maxConcurrent) {
        signal.throwIfAborted();
        if (progress.providerRequests! >= requestBudget) break;
        if (Date.now() >= searchDeadline) {
          searchTimeExhausted = true;
          break;
        }
        if (!canSearch(this.primaryProvider) && !canSearch(this.secondaryProvider)) {
          progress.stopReason = 'Providers unavailable, rate-limited or out of quota';
          if (!progress.providerErrors.length)
            rememberError(this.primaryProvider.name, 'No research provider was available', queries[i].query);
          break;
        }
        const batch = queries.slice(i, i + this.maxConcurrent);

        await Promise.all(
          batch.map(async (item) => {
            const key = item.language + ':' + item.query;
            if (processedQueries.has(key) || processedQueries.size >= queryBudget) return;
            processedQueries.add(key);

            try {
              const primaryResult = await search(this.primaryProvider, item);
              const usable = (r?: ProviderSearchResult) => succeeded(r) && r?.items.some((hit) => sourceAllowed(hit.url));
              const secondaryResult = usable(primaryResult) ? undefined : await search(this.secondaryProvider, item);
              let searchResult = usable(secondaryResult)
                ? secondaryResult
                : succeeded(primaryResult)
                  ? primaryResult
                  : succeeded(secondaryResult)
                    ? secondaryResult
                    : undefined;
              // At most one retry; prefer a working fallback and honor any rate-limit cooldown.
              if (
                !searchResult &&
                primaryResult &&
                (primaryResult.statusCode === 0 || primaryResult.statusCode >= 500) &&
                !primaryResult.isPermanentError &&
                canSearch(this.primaryProvider)
              ) {
                const retry = await search(this.primaryProvider, item);
                if (succeeded(retry)) searchResult = retry;
              }
              if (!searchResult) {
                if (dispatchedQueries.has(key)) progress.queriesFailed++;
                else if (Date.now() >= searchDeadline) searchTimeExhausted = true;
                else if (allocatedRequests < requestBudget)
                  progress.stopReason = 'Providers unavailable, rate-limited or out of quota';
                if (!primaryResult && !secondaryResult && progress.providerErrors.length === 0) {
                  progress.providerErrors.push({
                    provider: this.primaryProvider.name,
                    error: 'No research provider was available to execute this query',
                    timestamp: new Date().toISOString(),
                  });
                }
                return;
              }
              // Extract invites from search snippets, links, and any Tavily-returned page content
              const resultSets =
                timedMode && succeeded(primaryResult) && primaryResult && searchResult !== primaryResult
                  ? [primaryResult, searchResult]
                  : [searchResult];
              for (const resultSet of resultSets) {
                for (const itemResult of resultSet.items) {
                  const sourcePlatform = identifySourcePlatform(itemResult.url);
                  if (!sourceAllowed(itemResult.url)) continue;
                  recordSource(itemResult.url);
                  const origin = new URL(itemResult.url);
                  const directInvite = /^(?:www\.)?(discord\.gg|discord(?:app)?\.com)$/i.test(origin.hostname)
                    ? origin.origin + origin.pathname
                    : '';
                  const combinedText = `${itemResult.title}\n${itemResult.snippet}\n${directInvite}`;
                  const extracted = extractDiscordInvites(combinedText, itemResult.url, resultSet.provider);
                  if (itemResult.pageContent) {
                    const existingCodes = new Set(extracted.map(({ code }) => code));
                    extracted.push(
                      ...extractDiscordInvites(itemResult.pageContent, itemResult.url, resultSet.provider).filter(
                        ({ code }) => !existingCodes.has(code)
                      )
                    );
                  }

                  if (extracted.length > 0) {
                    indexedInviteUrls.add(itemResult.url);
                    for (const invite of extracted) addInvite({ ...invite, evidenceMethod: 'search_index' });
                  } else {
                    // Requirement 5 & 9: Never assume a site-search result proves an invite exists.
                    // Collect discovered public discussions as potential community leads without confirmed invites.
                    if (itemResult.url && !indexedInviteUrls.has(itemResult.url) && !seenLeadUrls.has(itemResult.url)) {
                      const platformConfig = sourcePlatform;
                      const platformId = platformConfig?.id || 'general_web';
                      const platformName = platformConfig?.name || 'General Web';
                      const category = platformConfig?.category || 'general_web';

                      const lowerText = combinedText.toLowerCase();
                      const hasCommunityIndicator =
                        lowerText.includes('discord') ||
                        lowerText.includes('community') ||
                        lowerText.includes('server') ||
                        lowerText.includes('chat') ||
                        lowerText.includes('channel') ||
                        lowerText.includes('group') ||
                        lowerText.includes('trader') ||
                        lowerText.includes('trading');

                      if (hasCommunityIndicator) {
                        seenLeadUrls.add(itemResult.url);
                        let domain = '';
                        try {
                          domain = new URL(itemResult.url).hostname;
                        } catch {
                          // ignore
                        }

                        potentialLeads.push({
                          provider: resultSet.provider,
                          id: `lead_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
                          sourcePlatform: platformId,
                          sourcePlatformName: platformName,
                          sourceCategory: category,
                          sourceUrl: itemResult.url,
                          sourceDomain: domain,
                          title: itemResult.title,
                          snippet: itemResult.snippet,
                          topic: item.topic,
                          language: item.language,
                          discoveredAt: new Date().toISOString(),
                          hasConfirmedInvite: false,
                          reason: `Discussion or creator post discovered on ${platformName}, but no valid Discord invitation link was exposed in the public snippet/page.`,
                        });
                      }
                    }
                  }
                }
              }

              progress.uniqueInvites = discoveredInvitesMap.size;
              progress.potentialLeadsCount = potentialLeads.length;
              progress.leadsWithoutInvite = potentialLeads.length;
              progress.queriesSuccessful++;
            } catch {
              signal.throwIfAborted();
              if (dispatchedQueries.has(key)) progress.queriesFailed++;
              progress.providerErrors.push({
                provider: this.primaryProvider.name,
                error: 'Search execution failed',
                query: item.query,
                timestamp: new Date().toISOString(),
              });
            }
          })
        );
        await publish();
      }
    };

    progress.stage = 'searching';
    await publish();
    await runQueries(plan);
    const widen = async () => {
      progress.expandedAfterVerification = progress.stage === 'verifying';
      progress.stage = 'widening';
      progress.queriesPlanned += widerPlan.length;
      await publish();
      await runQueries(widerPlan);
    };
    const widenedEarly = progress.queriesSuccessful > 0 && discoveredInvitesMap.size < params.limit * 2 && widerPlan.length > 0;
    if (widenedEarly) await widen();

    // Spend reserved queries on actual lead titles and their original domains first.
    if (adaptiveSlots && progress.queriesSuccessful) {
      const adaptive: QueryPlanItem[] = [];
      const keys = new Set(processedQueries);
      for (const lead of potentialLeads) {
        const item = this.queryPlanner.planLead(lead);
        if (!item) continue;
        const key = item.language + ':' + item.query;
        if (!keys.has(key)) {
          adaptive.push(item);
          keys.add(key);
        }
        if (adaptive.length === adaptiveSlots) break;
      }
      const extra = [...adaptive, ...base.slice(plan.length)].slice(0, adaptiveSlots);
      progress.queriesPlanned += extra.length;
      if (extra.length) await runQueries(extra);
    }

    const inspectLeads = async () => {
      const inspector = this.options.pageInspector;
      for (let i = potentialLeads.length - 1; i >= 0; i--)
        if (indexedInviteUrls.has(potentialLeads[i].sourceUrl)) potentialLeads.splice(i, 1);
      progress.leadsWithoutInvite = progress.potentialLeadsCount = potentialLeads.length;
      if (!inspector) return;
      const leads = potentialLeads.filter((l) => inspector.permits(l.sourceUrl));
      const pending = leads.map((lead) => ({ url: lead.sourceUrl, provider: lead.provider ?? ('serper' as const), hop: 0 }));
      const resolved = new Set<string>();
      for (const page of pending) {
        signal.throwIfAborted();
        if (progress.pagesAttempted! >= pageBudget) break;
        if (inspectedUrls.has(page.url) || !sourceAllowed(page.url) || !inspector.permits(page.url)) continue;
        if (Date.now() >= searchDeadline) {
          searchTimeExhausted = true;
          break;
        }
        inspectedUrls.add(page.url);
        progress.pagesAttempted!++;
        const outcome = await withinDeadline(searchDeadline, (s) => inspector.inspect(page.url, page.provider, s)).catch(
          () => ({ kind: 'failed', reason: 'Page request interrupted' } as const)
        );
        signal.throwIfAborted();
        if (outcome.kind === 'inspected') {
          progress.pagesInspected!++;
          recordSource(page.url);
          for (const invite of outcome.invites) addInvite(invite);
          if (outcome.invites.length) resolved.add(page.url);
          if (!page.hop) for (const url of outcome.related) pending.push({ url, provider: page.provider, hop: 1 });
        } else {
          const counts = progress.pageOutcomes!;
          counts[outcome.reason] = (counts[outcome.reason] ?? 0) + 1;
          if (outcome.kind === 'failed' && Date.now() >= searchDeadline) searchTimeExhausted = true;
        }
        await publish();
      }
      for (let i = potentialLeads.length - 1; i >= 0; i--)
        if (resolved.has(potentialLeads[i].sourceUrl) || indexedInviteUrls.has(potentialLeads[i].sourceUrl))
          potentialLeads.splice(i, 1);
      progress.leadsWithoutInvite = progress.potentialLeadsCount = potentialLeads.length;
    };
    const inspectedUrls = new Set<string>();
    await inspectLeads();

    // Verify unique discovered invites
    const verifiedList: { invite: VerifiedInvite; sources: DiscoveredInvite[] }[] = [];
    const checkedCodes = new Set<string>();

    // Prioritize relevant public evidence BEFORE making Discord verification
    // requests. The previous insertion-order slice could spend the whole
    // verification budget on English/unrelated invites discovered first.
    // Source snippets are imperfect signals, never proof of a server match.
    function candidatePriority(sources: DiscoveredInvite[]): number {
      const snippets = sources.map((source) => source.contextSnippet || '').join(' ');
      const topics = detectTopicsFromText(snippets);
      const language = detectLanguageEvidence(snippets);
      const topicMatch = params.topics.length === 0 || params.topics.some((topic) => topics.includes(topic));
      const languageMatch =
        params.languages.length === 0 || (language.language !== null && params.languages.includes(language.language));
      const domains = new Set(sources.map((source) => source.sourceDomain).filter(Boolean));
      return (
        (topicMatch ? 5 : 0) +
        (languageMatch ? 6 : 0) +
        (languageMatch && language.confidence === 'high' ? 3 : 0) +
        Math.min(2, domains.size)
      );
    }
    const orderedCandidates = () =>
      Array.from(discoveredInvitesMap.entries())
        .filter(([code]) => !checkedCodes.has(code))
        .map((entry) => ({ entry, priority: candidatePriority(entry[1]) }))
        .sort((a, b) => b.priority - a.priority)
        .map(({ entry }) => entry);

    // Keep the initial verification budget. Check an additional bounded set
    // only when the strict, deduplicated results are still below the limit.
    const verifiedGuilds = new Set<string>();
    const qualifyingGuilds = new Set<string>();
    const identity = ({ invite }: RankedInviteResult) =>
      invite.community?.id?.trim() ? `guild:${invite.community.id.trim()}` : `invite:${invite.code}`;
    const classify = (candidatesToRank = verifiedList) => {
      const counts: Record<string, number> = {};
      const accepted: RankedInviteResult[] = [];
      const broader: RankedInviteResult[] = [];
      const excluded: RankedInviteResult[] = [];
      const rejected = new Map<string, Set<string>>();
      const relevanceRejected = new Set<string>();
      const range = { minMembers: params.minMembers, maxMembers: params.maxMembers };
      const hasRange = range.minMembers !== undefined || range.maxMembers !== undefined;
      // Decide eligibility before combining aliases. The highest-scoring invite
      // can have a missing count or a count outside the requested bounds.
      const candidates = rankInviteResults(candidatesToRank, params.topics, params.languages, {
        strictFilter: false,
        deduplicate: false,
      });
      for (const result of candidates) {
        const { invite, scoreBreakdown } = result;
        const members = invite.community?.approximateMemberCount;
        const reasons: string[] = [];
        if (invite.status !== 'valid' || !invite.community?.id?.trim()) reasons.push('Active guild unverified');
        if (hasRange) {
          if (members == null || !Number.isSafeInteger(members) || members < 0) reasons.push('Member count unknown');
          else if (range.minMembers !== undefined && members < range.minMembers) reasons.push('Below minimum membership');
          else if (range.maxMembers !== undefined && members > range.maxMembers) reasons.push('Above maximum membership');
        }
        const canShowBroader = reasons.length === 0;
        const topicExcluded = params.topics.length > 0 && scoreBreakdown.topicRelevance < 20;
        const languageExcluded = params.languages.length > 0 && scoreBreakdown.languageMatch !== 15;
        if (topicExcluded) reasons.push('Topic unconfirmed or different');
        if (languageExcluded) reasons.push('Language unconfirmed or different');
        if (!matchesCountryFilter(result.countryEvidence, params.country)) reasons.push('Country unconfirmed or different');
        result.membershipRange = hasRange ? range : undefined;
        result.isSimulated = this.isSimulated;
        scoreBreakdown.preferenceMatch = !reasons.length;
        if (!reasons.length) {
          result.matchReasons = [
            'Active Discord guild',
            ...(hasRange ? [`Reported membership ${members} is within the requested range`] : []),
            ...(params.topics.length ? ['Requested topic in guild metadata'] : []),
            ...(params.languages.length ? [`Guild text supports ${result.detectedLanguage.toUpperCase()}`] : []),
            ...(params.country && params.country.toLowerCase() !== 'all'
              ? [`${result.countryEvidence?.countryName} (${result.countryEvidence?.status})`]
              : []),
            ...(params.targetPlatforms?.length ? ['Original link found on a selected platform'] : []),
          ];
          accepted.push(result);
        } else {
          const key = identity(result);
          const distinctReasons = rejected.get(key) ?? new Set<string>();
          for (const reason of reasons) distinctReasons.add(reason);
          rejected.set(key, distinctReasons);
          if (invite.status === 'valid') excluded.push(result);
          if (invite.status === 'valid' && (topicExcluded || languageExcluded)) relevanceRejected.add(key);
          const metadata = [invite.community?.name, invite.community?.description, invite.channelName].filter(Boolean).join(' ');
          const showBroader = params.includeBroaderResults ?? this.includeBroadMatches;
          if (canShowBroader && showBroader && !hasNonTradingContext(metadata)) {
            result.matchReasons = reasons;
            broader.push(result);
          }
        }
      }
      const acceptedIds = new Set(accepted.map(identity));
      for (const [key, reasons] of rejected) {
        if (acceptedIds.has(key)) continue;
        for (const reason of reasons) counts[reason] = (counts[reason] ?? 0) + 1;
      }
      return {
        accepted: deduplicateCommunityResults(accepted),
        broader: deduplicateCommunityResults(broader.filter((r) => !acceptedIds.has(identity(r)))),
        excluded: deduplicateCommunityResults(excluded.filter((r) => !acceptedIds.has(identity(r)))),
        counts,
        relevanceExcluded: [...relevanceRejected].filter((key) => !acceptedIds.has(key)).length,
      };
    };

    const checkInvites = async (budget: number) => {
      const candidates = orderedCandidates();
      const seen =
        timedMode && candidates.length > 0 && this.options.previouslySeenInvites
          ? await withinDeadline(deadline, () => this.options.previouslySeenInvites!(candidates.map(([code]) => code))).catch(
              () => new Set<string>()
            )
          : new Set<string>();
      const targetCodes = candidates
        .sort(([a], [b]) => Number(seen.has('invite:' + a)) - Number(seen.has('invite:' + b)))
        .slice(0, budget);
      progress.stage = 'verifying';
      progress.verificationPlanned = progress.invitesChecked + targetCodes.length;
      await publish();
      for (const [code, sources] of targetCodes) {
        signal.throwIfAborted();
        if (Date.now() >= deadline) break;
        checkedCodes.add(code);
        try {
          const verified = await withinDeadline(deadline, (s) => this.verifyInviteFn(code, s));
          progress.invitesChecked++;
          progress.invitesVerified = progress.invitesChecked;

          if (verified.status === 'valid') {
            const guildId = verified.community?.id?.trim();
            if (guildId) {
              verifiedGuilds.add(guildId);
              if (classify([{ invite: verified, sources }]).accepted.length) qualifyingGuilds.add(guildId);
            }
            progress.qualifiedCommunities = qualifyingGuilds.size;
            progress.verifiedServers = verifiedGuilds.size;
            progress.validInvites++;
            progress.validInvitesFound = progress.validInvites;
            verifiedList.push({ invite: verified, sources });
          } else if (verified.status === 'expired_or_revoked' || verified.status === 'invalid') {
            progress.invalidInvites++;
            verifiedList.push({ invite: verified, sources });
          } else {
            progress.discordVerificationRateLimited = verified.status === 'rate_limited';
            progress.restrictedOrUnverified++;
            verifiedList.push({ invite: verified, sources });
          }
        } catch (err: any) {
          signal.throwIfAborted();
          progress.invitesChecked++;
          progress.invitesVerified = progress.invitesChecked;
          progress.restrictedOrUnverified++;
          verifiedList.push({
            invite: {
              code,
              canonicalUrl: `https://discord.gg/${code}`,
              status: 'unknown',
              statusReason: `Verification exception: ${err.message}`,
              lastVerifiedAt: new Date().toISOString(),
            },
            sources,
          });
        }

        if (timedMode && onProgress && (progress.invitesChecked === 1 || progress.invitesChecked % 5 === 0)) {
          progress.verifiedFindings = classify().accepted.slice(0, params.limit);
        }
        await publish();
        if (progress.discordVerificationRateLimited) break;
        if (progress.invitesChecked >= initialBudget && progress.invitesChecked % params.limit === 0) {
          if (qualifyingGuilds.size >= params.limit) break;
        }
      }
    };

    const canWidenAfterChecking = !widenedEarly && widerPlan.length > 0 && progress.queriesSuccessful > 0;
    await checkInvites(canWidenAfterChecking ? initialBudget : verificationBudget);
    if (canWidenAfterChecking && !progress.discordVerificationRateLimited && qualifyingGuilds.size < params.limit) {
      await widen();
      await inspectLeads();
      await checkInvites(verificationBudget - progress.invitesChecked);
    }
    progress.uncheckedInvites = discoveredInvitesMap.size - progress.invitesChecked;
    const { accepted, broader, excluded, counts, relevanceExcluded } = classify();
    const finalResults = accepted.slice(0, params.limit);
    progress.qualifiedCommunities = accepted.length;
    progress.rejectionCounts = counts;
    progress.broaderResults = broader.slice(0, params.limit);
    progress.broadMatchesShown = progress.broaderResults.length;
    progress.stopReason ??= progress.discordVerificationRateLimited
      ? 'Discord verification rate limit'
      : Date.now() >= deadline
        ? 'Job time budget reached'
        : searchTimeExhausted
          ? 'Search time budget reached'
          : finalResults.length >= params.limit
            ? 'Requested result limit reached'
            : progress.uncheckedInvites
              ? 'Verification budget reached'
              : progress.providerRequests! >= requestBudget
                ? 'Provider request budget reached'
                : progress.queriesAttempted >= queryBudget
                  ? 'Query budget reached'
                  : 'Available plan and candidates exhausted';
    if (timedMode && onProgress) {
      progress.verifiedFindings = finalResults;
    }
    progress.stage = 'saving';
    await publish();

    let languageFilterNotice: string | undefined;
    let countryFilterNotice: string | undefined;
    const hasTopics = Boolean(params.topics && params.topics.length > 0);
    const hasLanguages = Boolean(params.languages && params.languages.length > 0);
    const hasCountry = Boolean(params.country && params.country !== 'all');

    if (hasTopics || hasLanguages) {
      progress.languageFilteredOutCount = relevanceExcluded;
      if (relevanceExcluded)
        languageFilterNotice = `Strict relevance filter active [Topic: ${params.topics.join(', ').toUpperCase()}, Lang: ${params.languages.join(', ').toUpperCase()}]. ${relevanceExcluded} communities lacked matching topic or language evidence. ${finalResults.length} active matches shown.`;
    }
    if (hasCountry) {
      progress.countryFilteredOutCount = counts['Country unconfirmed or different'] ?? 0;
      countryFilterNotice = `Country filter for ${getCountryName(params.country!) || params.country}. ${finalResults.length} active matches shown. Explicit community self-declarations qualify.`;
    }

    return {
      results: finalResults,
      excludedResults: excluded,
      progress,
      potentialLeads,
      languageFilterNotice,
      countryFilterNotice,
      providerUsage,
    };
  }
}

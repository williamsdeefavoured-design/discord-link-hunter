import {
  DiscoveredInvite,
  extractDiscordInvites,
  identifySourcePlatform,
  PotentialCommunityLead,
  RankedInviteResult,
  rankInviteResults,
  SearchJobParams,
  SearchJobProgress,
  VerifiedInvite,
  verifyDiscordInvite,
  detectTopicsFromText,
  detectLanguageEvidence,
  getCountryName,
} from '@discord-link-hunter/core';
import { QueryPlanner } from './query-planner.js';
import { QueryPlanItem, SearchProvider } from './types.js';

export interface SearchOrchestratorOptions {
  primaryProvider: SearchProvider;
  secondaryProvider?: SearchProvider;
  queryPlanner?: QueryPlanner;
  maxConcurrent?: number;
  verifyInviteFn?: (code: string) => Promise<VerifiedInvite>;
  isSimulated?: boolean;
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
  private verifyInviteFn: (code: string) => Promise<VerifiedInvite>;
  private isSimulated: boolean;

  constructor(options: SearchOrchestratorOptions) {
    this.primaryProvider = options.primaryProvider;
    this.secondaryProvider = options.secondaryProvider;
    this.queryPlanner = options.queryPlanner || new QueryPlanner();
    this.maxConcurrent = options.maxConcurrent || 2;
    this.verifyInviteFn = options.verifyInviteFn || verifyDiscordInvite;
    this.isSimulated = options.isSimulated ?? (options.primaryProvider.name === 'mock');
  }

  async executeJob(
    params: SearchJobParams,
    onProgress?: (progress: SearchJobProgress) => void
  ): Promise<OrchestrationResult> {
    const plan = this.queryPlanner.generatePlan(params);

    const progress: SearchJobProgress = {
      queriesPlanned: plan.length,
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
      potentialLeadsCount: 0,
      leadsWithoutInvite: 0,
      queriesExecuted: 0,
      invitesVerified: 0,
      validInvitesFound: 0,
      providerErrors: [],
    };

    if (params.dryRun) {
      const estimatedRequests = plan.length + (params.depth > 1 ? 3 : 0);
      const estimatedCredits = estimatedRequests;
      const dryRunExplanation =
        'Dry Run generated the multilingual query strategy without dispatching external network requests. ' +
        'Zero queries were sent to Serper/Tavily, no Discord invite endpoints were pinged, ' +
        'and zero API credits were consumed. Review the query plan and estimated usage below before launching.';

      return {
        results: [],
        progress,
        dryRun: true,
        plannedQueries: plan,
        estimatedRequests,
        estimatedCredits,
        dryRunExplanation,
      };
    }

    const discoveredInvitesMap = new Map<string, DiscoveredInvite[]>();
    const potentialLeads: PotentialCommunityLead[] = [];
    const seenLeadUrls = new Set<string>();
    const providerUsage: Record<string, number> = {
      serper: 0,
      tavily: 0,
      mock: 0,
    };

    let primaryDisabled = false;

    // Execute queries in bounded concurrent batches
    for (let i = 0; i < plan.length; i += this.maxConcurrent) {
      const batch = plan.slice(i, i + this.maxConcurrent);

      await Promise.all(
        batch.map(async (item) => {
          progress.queriesAttempted++;
          progress.queriesExecuted = progress.queriesAttempted;

          try {
            let searchResult: any = null;

            // Attempt primary provider if available and not permanently broken
            if (!primaryDisabled && this.primaryProvider.isAvailable()) {
              providerUsage[this.primaryProvider.name] = (providerUsage[this.primaryProvider.name] || 0) + 1;
              searchResult = await this.primaryProvider.search(item.query, {
                language: item.language,
                limit: params.limit,
                depth: params.depth,
              });

              if (searchResult?.isPermanentError) {
                primaryDisabled = true;
              }
            }

            // Automatic Failover:
            // If primary failed, was unavailable, or returned 0 items, failover to secondary provider
            const primaryFailed = !searchResult || searchResult.statusCode !== 200 || searchResult.items.length === 0;
            if (primaryFailed && this.secondaryProvider?.isAvailable()) {
              if (searchResult?.error) {
                progress.providerErrors.push({
                  provider: this.primaryProvider.name,
                  error: searchResult.error,
                  timestamp: new Date().toISOString(),
                });
              }

              providerUsage[this.secondaryProvider.name] = (providerUsage[this.secondaryProvider.name] || 0) + 1;
              searchResult = await this.secondaryProvider.search(item.query, {
                language: item.language,
                limit: params.limit,
                depth: params.depth,
              });
            }

            if (!searchResult) {
              progress.queriesFailed++;
              progress.providerErrors.push({
                provider: this.primaryProvider.name,
                error: 'No research provider was available to execute this query',
                timestamp: new Date().toISOString(),
              });
              if (onProgress) onProgress({ ...progress });
              return;
            }

            if (searchResult.error || searchResult.statusCode !== 200) {
              progress.queriesFailed++;
              progress.providerErrors.push({
                provider: searchResult.provider,
                error: searchResult.error || `HTTP ${searchResult.statusCode}`,
                timestamp: new Date().toISOString(),
              });
            } else {
              progress.queriesSuccessful++;
            }

            progress.urlsDiscovered += searchResult.items.length;

            // Extract invites from search snippets and links
            for (const itemResult of searchResult.items) {
              const combinedText = `${itemResult.title}\n${itemResult.snippet}\n${itemResult.url}`;
              const extracted = extractDiscordInvites(combinedText, itemResult.url, searchResult.provider);

              if (extracted.length > 0) {
                for (const invite of extracted) {
                  progress.invitesExtracted++;
                  const existing = discoveredInvitesMap.get(invite.code) || [];
                  existing.push(invite);
                  discoveredInvitesMap.set(invite.code, existing);
                }
              } else {
                // Requirement 5 & 9: Never assume a site-search result proves an invite exists.
                // Collect discovered public discussions as potential community leads without confirmed invites.
                if (itemResult.url && !seenLeadUrls.has(itemResult.url)) {
                  seenLeadUrls.add(itemResult.url);
                  const platformConfig = identifySourcePlatform(itemResult.url);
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
                    let domain = '';
                    try {
                      domain = new URL(itemResult.url).hostname;
                    } catch {
                      // ignore
                    }

                    potentialLeads.push({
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

            progress.uniqueInvites = discoveredInvitesMap.size;
            progress.potentialLeadsCount = potentialLeads.length;
            progress.leadsWithoutInvite = potentialLeads.length;
            if (onProgress) onProgress({ ...progress });
          } catch (err: any) {
            progress.queriesFailed++;
            progress.providerErrors.push({
              provider: this.primaryProvider.name,
              error: err.message || 'Search execution failed',
              timestamp: new Date().toISOString(),
            });
            if (onProgress) onProgress({ ...progress });
          }
        })
      );
    }

    // Secondary expansion via Tavily if requested and depth > 1
    if (params.depth > 1 && this.secondaryProvider?.isAvailable()) {
      const topInvites = Array.from(discoveredInvitesMap.entries()).slice(0, 3);
      for (const [code] of topInvites) {
        try {
          providerUsage[this.secondaryProvider.name] = (providerUsage[this.secondaryProvider.name] || 0) + 1;
          const expansionResult = await this.secondaryProvider.search(`discord.gg/${code} trading`, {
            limit: 5,
            depth: 2,
          });
          for (const itemResult of expansionResult.items) {
            const combinedText = `${itemResult.title}\n${itemResult.snippet}\n${itemResult.url}`;
            const extracted = extractDiscordInvites(combinedText, itemResult.url, 'tavily');
            for (const inv of extracted) {
              progress.invitesExtracted++;
              const existing = discoveredInvitesMap.get(inv.code) || [];
              existing.push(inv);
              discoveredInvitesMap.set(inv.code, existing);
            }
          }
        } catch {
          // non-critical expansion failure
        }
      }
      progress.uniqueInvites = discoveredInvitesMap.size;
    }

    // Verify unique discovered invites
    const verifiedList: { invite: VerifiedInvite; sources: DiscoveredInvite[] }[] = [];
    const entries = Array.from(discoveredInvitesMap.entries());

    // Prioritize relevant public evidence BEFORE making Discord verification
    // requests. The previous insertion-order slice could spend the whole
    // verification budget on English/unrelated invites discovered first.
    // Source snippets are imperfect signals, never proof of a server match.
    function candidatePriority(sources: DiscoveredInvite[]): number {
      const snippets = sources.map((source) => source.contextSnippet || '').join(' ');
      const topics = detectTopicsFromText(snippets);
      const language = detectLanguageEvidence(snippets);
      const topicMatch = params.topics.length === 0 ||
        params.topics.some((topic) => topics.includes(topic));
      const languageMatch = params.languages.length === 0 ||
        (language.language !== null && params.languages.includes(language.language));
      const domains = new Set(sources.map((source) => source.sourceDomain).filter(Boolean));
      return (topicMatch ? 5 : 0) + (languageMatch ? 6 : 0) +
        (languageMatch && language.confidence === 'high' ? 3 : 0) +
        Math.min(2, domains.size);
    }
    entries.sort((a, b) => candidatePriority(b[1]) - candidatePriority(a[1]));

    // Keep the existing bounded Discord verification budget; use it smarter,
    // without increasing paid search-provider queries or verification load.
    const targetCodes = entries.slice(0, Math.min(params.limit * 2, entries.length));

    for (const [code, sources] of targetCodes) {
      try {
        const verified = await this.verifyInviteFn(code);
        progress.invitesChecked++;
        progress.invitesVerified = progress.invitesChecked;

        if (verified.status === 'valid') {
          // If minMembers filter requested, check threshold
          if (params.minMembers && verified.community?.approximateMemberCount) {
            if (verified.community.approximateMemberCount >= params.minMembers) {
              progress.validInvites++;
              progress.validInvitesFound = progress.validInvites;
              verifiedList.push({ invite: verified, sources });
            } else {
              progress.restrictedOrUnverified++;
              verifiedList.push({ invite: verified, sources });
            }
          } else {
            progress.validInvites++;
            progress.validInvitesFound = progress.validInvites;
            verifiedList.push({ invite: verified, sources });
          }
        } else if (verified.status === 'expired_or_revoked') {
          progress.invalidInvites++;
          verifiedList.push({ invite: verified, sources });
        } else {
          progress.restrictedOrUnverified++;
          verifiedList.push({ invite: verified, sources });
        }
      } catch (err: any) {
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

      if (onProgress) onProgress({ ...progress });
    }

    // Rank all verified results without strict filter to preserve full scored & deduplicated set
    const allRanked = rankInviteResults(verifiedList, params.topics, params.languages, {
      strictFilter: false,
      country: params.country,
    });

    // Rank verified results with strict language and country relevance
    const ranked = rankInviteResults(verifiedList, params.topics, params.languages, {
      country: params.country,
    });
    for (const r of ranked) {
      if (this.isSimulated) {
        r.isSimulated = true;
      }
    }
    for (const r of allRanked) {
      if (this.isSimulated) {
        r.isSimulated = true;
      }
    }

    const finalResults = ranked.slice(0, params.limit);

    // Identify excluded communities: valid communities that did not qualify under strict criteria
    const matchingCodes = new Set(ranked.map((r) => r.invite.code));
    const excludedResults = allRanked.filter(
      (r) => r.invite.status === 'valid' && !matchingCodes.has(r.invite.code)
    );

    let languageFilterNotice: string | undefined;
    let countryFilterNotice: string | undefined;
    const hasTopics = Boolean(params.topics && params.topics.length > 0);
    const hasLanguages = Boolean(params.languages && params.languages.length > 0);
    const hasCountry = Boolean(params.country && params.country !== 'all');

    if (hasTopics || hasLanguages) {
      const validVerifiedCount = verifiedList.filter((v) => v.invite.status === 'valid').length;
      const validMatchingCount = finalResults.filter((r) => r.invite.status === 'valid').length;
      const totalEligibleValidCount = ranked.filter((r) => r.invite.status === 'valid').length;
      // Exclusion only means failed relevance, not omitted due to the result limit.
      const excludedCount = Math.max(0, validVerifiedCount - totalEligibleValidCount);
      progress.languageFilteredOutCount = excludedCount;

      if (finalResults.length < params.limit && excludedCount > 0) {
        const topicLabel = hasTopics ? params.topics.map((t) => t.toUpperCase()).join(', ') : null;
        const langLabel = hasLanguages ? params.languages.map((l) => l.toUpperCase()).join(', ') : null;

        if (topicLabel && langLabel) {
          languageFilterNotice = `Strict relevance filter active [Topic: ${topicLabel}, Lang: ${langLabel}]: Found ${validMatchingCount} active matching communities. ${excludedCount} verified communities were excluded because they lacked credible evidence matching the requested trading topic or language.`;
        } else if (topicLabel) {
          languageFilterNotice = `Strict topic filter active [${topicLabel}]: Found ${validMatchingCount} active matching communities. ${excludedCount} verified communities were excluded because they lacked credible evidence matching the requested trading topic.`;
        } else if (langLabel) {
          languageFilterNotice = `Strict language filter active [${langLabel}]: Found ${validMatchingCount} active matching communities. ${excludedCount} verified communities in other or unconfirmed languages were excluded to guarantee language relevance.`;
        }
      }
    }

    if (hasCountry) {
      const countryCode = params.country!.toUpperCase();
      const countryName = getCountryName(countryCode) || countryCode;
      const validVerifiedCount = verifiedList.filter((v) => v.invite.status === 'valid').length;
      const validMatchingCount = finalResults.filter((r) => r.invite.status === 'valid').length;
      const totalEligibleValidCount = ranked.filter((r) => r.invite.status === 'valid').length;
      const countryExcludedCount = Math.max(0, validVerifiedCount - totalEligibleValidCount);
      progress.countryFilteredOutCount = countryExcludedCount;

      if (finalResults.length === 0) {
        countryFilterNotice = `Strict country filter active [Country: ${countryName} (${countryCode})]: No communities qualified with verified or publicly self-declared evidence for this country. ${countryExcludedCount} verified communities were excluded because their country is unknown or associated with another country.`;
      } else if (finalResults.length < params.limit && countryExcludedCount > 0) {
        countryFilterNotice = `Strict country filter active [Country: ${countryName} (${countryCode})]: Found ${validMatchingCount} active matching communities. ${countryExcludedCount} verified communities were excluded because their country is unknown or associated with another country.`;
      }
    }

    return {
      results: finalResults,
      excludedResults,
      progress,
      potentialLeads,
      languageFilterNotice,
      countryFilterNotice,
      providerUsage,
    };
  }
}


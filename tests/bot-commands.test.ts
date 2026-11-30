import { describe, it, expect } from 'vitest';
import { buildResultsPageEmbed, handleInteraction, slashCommands } from '../apps/bot/src/commands.js';
import { DEFAULT_MEMBER_RANGE, MAX_MEMBER_BOUND, RankedInviteResult, SearchJob } from '../packages/core/src/types.js';

function createDummyResult(code: string, name: string, score: number, valid = true): RankedInviteResult {
  return {
    invite: {
      code,
      canonicalUrl: `https://discord.gg/${code}`,
      status: valid ? 'valid' : 'expired_or_revoked',
      community: {
        id: `guild-${code}`,
        name,
        approximateMemberCount: 1500,
        approximatePresenceCount: 300,
      },
      lastVerifiedAt: new Date().toISOString(),
    },
    sources: [],
    score,
    scoreBreakdown: {
      topicRelevance: 30,
      inviteValidity: 20,
      languageMatch: 15,
      sourceCredibility: 10,
      freshness: 10,
      activitySignal: 10,
      total: score,
      explanations: ['Evidence explanation'],
    },
    detectedTopics: ['indices'],
    detectedLanguage: 'en',
    isVerifiedFact: valid,
  };
}

describe('Discord Slash Commands Configuration', () => {
  it('registers the supported slash commands and keeps Deep Search disabled', () => {
    const commandNames = slashCommands.map((c) => c.name);
    const required = [
      'ping',
      'hunt',
      'verify',
      'results',
      'status',
      'export',
      'dashboard',
    ];

    for (const name of required) {
      expect(commandNames).toContain(name);
    }
    expect(commandNames).not.toContain('deepsearch');
  });

  it('validates /hunt command options', () => {
    const hunt = slashCommands.find((c) => c.name === 'hunt')?.toJSON();
    expect(hunt).toBeDefined();

    const topicOpt = hunt?.options?.find((o: any) => o.name === 'topic');
    expect(topicOpt?.required).toBe(true);

    const minMembersOpt = hunt?.options?.find((o: any) => o.name === 'min_members');
    const maxMembersOpt = hunt?.options?.find((o: any) => o.name === 'max_members');
    expect(minMembersOpt).toMatchObject({ min_value: 0, max_value: MAX_MEMBER_BOUND, required: false });
    expect(maxMembersOpt).toMatchObject({ min_value: 0, max_value: MAX_MEMBER_BOUND, required: false });
  });

  it('rejects /hunt when max_members is less than min_members', async () => {
    const replies: any[] = [];
    const mockInteraction = {
      commandName: 'hunt',
      user: { id: 'user-1' },
      deferReply: async () => {},
      editReply: async (payload: any) => {
        replies.push(payload);
      },
      options: {
        getString: (name: string) => (name === 'topic' ? 'forex' : name === 'language' ? 'en' : null),
        getInteger: (name: string) => (name === 'min_members' ? 5000 : name === 'max_members' ? 800 : null),
      },
    } as any;

    await handleInteraction(mockInteraction);
    expect(replies[0]?.content).toContain('Maximum membership must be at least the minimum');
    expect(DEFAULT_MEMBER_RANGE).toEqual({ minMembers: 800, maxMembers: 5000 });
  });
});

describe('Strict Relevance Filter Results Display (Main vs Excluded)', () => {
  const verifiedMatch = createDummyResult('verified-1', 'Indices Elite Trading', 95);
  const excludedCommunities = Array.from({ length: 10 }, (_, i) =>
    createDummyResult(`excluded-${i + 1}`, `Unverified Community ${i + 1}`, 34)
  );

  const mockJob: SearchJob = {
    id: 'job-indices-test',
    params: {
      topics: ['indices'],
      languages: ['en'],
      limit: 10,
      depth: 1,
    },
    mode: 'live',
    status: 'completed',
    progress: {
      queriesPlanned: 4,
      queriesAttempted: 4,
      queriesSuccessful: 4,
      queriesFailed: 0,
      urlsDiscovered: 15,
      invitesExtracted: 11,
      uniqueInvites: 11,
      invitesChecked: 11,
      validInvites: 11,
      invalidInvites: 0,
      restrictedOrUnverified: 0,
      queriesExecuted: 4,
      invitesVerified: 11,
      validInvitesFound: 11,
      providerErrors: [],
      languageFilteredOutCount: 10,
    },
    results: [verifiedMatch],
    excludedResults: excludedCommunities,
    languageFilterNotice:
      'Strict relevance filter active [Topic: INDICES, Lang: EN]: Found 1 active matching communities. 10 verified communities were excluded because they lacked credible evidence matching the requested trading topic or language.',
    createdAt: new Date().toISOString(),
  };

  it('Requirement 1 & 2: keeps verified matching community in the main verified results', () => {
    const totalPages = Math.ceil((1 + 10) / 5); // 3 pages
    const embed = buildResultsPageEmbed(
      'job-indices-test',
      [verifiedMatch],
      1,
      totalPages,
      mockJob,
      10,
      excludedCommunities
    );

    const fields = (embed.data as any).fields;
    // Field 0 must be the verified matching community
    expect(fields[0].name).toContain('#1');
    expect(fields[0].name).toContain('Indices Elite Trading');
    expect(fields[0].name).not.toContain('Relevance Not Verified');
  });

  it('Requirement 3 & 5: displays excluded communities in a separate section with clear explanation', () => {
    const totalPages = Math.ceil((1 + 10) / 5);
    const embed = buildResultsPageEmbed(
      'job-indices-test',
      [verifiedMatch],
      1,
      totalPages,
      mockJob,
      10,
      excludedCommunities
    );

    const fields = (embed.data as any).fields;
    // Must contain the separate section header field
    const sectionHeader = fields.find((f: any) =>
      f.name.includes('⚠️ Other Communities (Relevance Not Verified)')
    );
    expect(sectionHeader).toBeDefined();
    expect(sectionHeader.value).toContain('excluded because there was not sufficient credible evidence');
    expect(sectionHeader.value).toContain('Visible for reference only');
  });

  it('Requirement 4, 6 & 7: shows actual community details, clearly marks them as not verified for relevance, and never as confirmed matches', () => {
    const totalPages = Math.ceil((1 + 10) / 5);
    const embed = buildResultsPageEmbed(
      'job-indices-test',
      [verifiedMatch],
      1,
      totalPages,
      mockJob,
      10,
      excludedCommunities
    );

    const fields = (embed.data as any).fields;
    // Check excluded fields
    const excludedFields = fields.filter((f: any) =>
      f.name.includes('Other Community')
    );
    expect(excludedFields.length).toBe(4); // 1 verified + 1 section header + 4 excluded = 6 fields on page 1

    for (const f of excludedFields) {
      // Must be clearly marked as (Relevance Not Verified)
      expect(f.name).toContain('(Relevance Not Verified)');
      expect(f.name).not.toContain('Confirmed Match');
      // Must show real details: link, status, language
      expect(f.value).toContain('https://discord.gg/');
      expect(f.value).toContain('Status: `valid`');
      expect(f.value).toContain('Lang: `en`');
    }
  });

  it('Requirement 8: preserves pagination for the additional section across pages', () => {
    const totalPages = Math.ceil((1 + 10) / 5); // 3 pages
    expect(totalPages).toBe(3);

    // Page 2 should show excluded communities 5 to 9
    const embedPage2 = buildResultsPageEmbed(
      'job-indices-test',
      [verifiedMatch],
      2,
      totalPages,
      mockJob,
      10,
      excludedCommunities
    );

    const fieldsPage2 = (embedPage2.data as any).fields;
    const excludedFieldsPage2 = fieldsPage2.filter((f: any) =>
      f.name.includes('Other Community')
    );
    expect(excludedFieldsPage2.length).toBe(5); // items 5 to 9
    expect(excludedFieldsPage2[0].name).toContain('Other Community #5');
    expect(excludedFieldsPage2[4].name).toContain('Other Community #9');

    // Page 3 should show excluded community 10
    const embedPage3 = buildResultsPageEmbed(
      'job-indices-test',
      [verifiedMatch],
      3,
      totalPages,
      mockJob,
      10,
      excludedCommunities
    );

    const fieldsPage3 = (embedPage3.data as any).fields;
    const excludedFieldsPage3 = fieldsPage3.filter((f: any) =>
      f.name.includes('Other Community')
    );
    expect(excludedFieldsPage3.length).toBe(1); // item 10
    expect(excludedFieldsPage3[0].name).toContain('Other Community #10');
  });
});


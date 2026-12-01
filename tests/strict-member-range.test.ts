import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { SearchOrchestrator, QueryPlanner, type SearchProvider } from '@discord-link-hunter/research';
import { validMemberRange, type SearchJobParams } from '@discord-link-hunter/core';

const arabic = 'مجتمعنا مقره في السعودية. تداول الذهب XAUUSD والتحليل الفني للمتداولين.';
const descriptions: Record<string, [number | null, string]> = {
  small: [799, arabic], lower: [800, arabic], upper: [5000, arabic], large: [5001, arabic],
  hidden: [null, arabic], otherSource: [1000, arabic], noCountry: [1400, 'تداول الذهب XAUUSD'],
  otherLang: [1800, 'We are based in Saudi Arabia. English gold XAUUSD trading community.'],
  otherTopic: [2800, 'مجتمعنا مقره في السعودية. نتحدث عن ألعاب الفيديو.'],
  alias: [800, arabic],
};

const provider: SearchProvider = {
  name: 'serper', isAvailable: () => true, getDailyRequestCount: () => 0,
  async search(query) {
    return { provider: this.name, query, durationMs: 1, statusCode: 200,
      items: Object.keys(descriptions).map((code) => ({
        title: 'تداول الذهب XAUUSD', snippet: 'https://discord.gg/' + code,
        url: (code === 'otherSource' ? 'https://reddit.com/r/gold/' : 'https://x.com/public/status/') + code,
      })) };
  },
};
const criteria: SearchJobParams = { topics: ['xauusd'], languages: ['ar'], country: 'SA',
  targetPlatforms: ['x_twitter'], minMembers: 800, maxMembers: 5000, limit: 20, depth: 1 };
const orchestrator = new SearchOrchestrator({ primaryProvider: provider, queryPlanner: new QueryPlanner(1),
  verifyInviteFn: async (code) => ({
    code, canonicalUrl: 'https://discord.gg/' + code, status: 'valid', lastVerifiedAt: new Date().toISOString(),
    community: { id: code === 'alias' ? 'lower' : code, name: 'Guild', description: descriptions[code][1],
      approximateMemberCount: descriptions[code][0] },
  }) });

it('qualifies both inclusive bounds, deduplicates guild aliases and keeps exact X provenance', async () => {
  const { results, progress } = await orchestrator.executeJob(criteria);
  expect(results.map((r) => r.invite.community?.id).sort()).toEqual(['lower', 'upper']);
  expect(results.every((r) => r.sources.every((s) => s.sourcePlatform === 'x_twitter'))).toBe(true);
  expect(results.every((r) => r.membershipRange?.maxMembers === 5000)).toBe(true);
  expect(progress.broaderResults).toEqual([]);
  expect(progress.rejectionCounts).toMatchObject({ 'Member count unknown': 1, 'Above maximum membership': 1,
    'Below minimum membership': 1, 'Language unconfirmed or different': 1, 'Country unconfirmed or different': 1 });
});

it('keeps broader matches optional and excludes out-of-range and unknown counts even there', async () => {
  const { results, progress } = await orchestrator.executeJob({ ...criteria, includeBroaderResults: true, minMembers: 801, maxMembers: 4999 });
  expect(results).toEqual([]);
  expect(progress.broaderResults?.map((r) => r.invite.code).sort()).toEqual(['noCountry', 'otherLang', 'otherTopic']);
});
it('handles maximum-only and zero minimum requests', async () => {
  for (const minMembers of [undefined, 0]) {
    const { results } = await orchestrator.executeJob({ ...criteria, minMembers, maxMembers: 799 });
    expect(results.map((r) => r.invite.code)).toEqual(['small']);
  }
});

it('ranks a qualifying guild alias even if a higher-scored alias falls outside the range', async () => {
  const outcome = await new SearchOrchestrator({
    primaryProvider: {
      ...provider,
      async search(query) {
        return { provider: 'serper', query, statusCode: 200, durationMs: 1,
          items: [{ url: 'https://x.com/public/status/1', title: 'Gold trading',
            snippet: 'https://discord.gg/high-count https://discord.gg/in-range' }] };
      },
    },
    queryPlanner: new QueryPlanner(1),
    verifyInviteFn: async (code) => ({
      code, canonicalUrl: 'https://discord.gg/' + code, status: 'valid', lastVerifiedAt: new Date().toISOString(),
      community: { id: 'shared', name: 'Gold guild', description: arabic,
        approximateMemberCount: code === 'high-count' ? 5001 : 800 },
    }),
  }).executeJob(criteria);

  expect(outcome.results.map(({ invite }) => invite.code)).toEqual(['in-range']);
  expect(outcome.progress).toMatchObject({ verifiedServers: 1, qualifiedCommunities: 1, rejectionCounts: {} });
});

it('validates all five member range cases consistently across core helper, migration SQL, and schema', () => {
  const cases: Array<{ min: number | null; max: number | null; valid: boolean }> = [
    { min: -1, max: null, valid: false },
    { min: 800, max: null, valid: true },
    { min: 5001, max: 5000, valid: false },
    { min: null, max: -1, valid: false },
    { min: 0, max: 0, valid: true },
    { min: 800, max: 5000, valid: true },
  ];

  const sqlConstraint = (min_members: number | null, max_members: number | null) =>
    (min_members === null || min_members >= 0) &&
    (max_members === null || max_members >= 0) &&
    (min_members === null || max_members === null || min_members <= max_members);

  for (const { min, max, valid } of cases) {
    expect(validMemberRange(min ?? undefined, max ?? undefined)).toBe(valid);
    expect(sqlConstraint(min, max)).toBe(valid);
  }

  const migrationSql = readFileSync(
    resolve(process.cwd(), 'packages/db/migrations/0006_strict_discovery.sql'),
    'utf8'
  );
  expect(migrationSql).toContain('DROP CONSTRAINT IF EXISTS search_jobs_member_range');
  expect(migrationSql).toContain('(min_members IS NULL OR min_members >= 0)');
  expect(migrationSql).toContain('(max_members IS NULL OR max_members >= 0)');
  expect(migrationSql).toContain('(min_members IS NULL OR max_members IS NULL OR min_members <= max_members)');

  const schemaSource = readFileSync(resolve(process.cwd(), 'packages/db/src/schema.ts'), 'utf8');
  expect(schemaSource).toContain('minMembers} IS NULL OR ${t.minMembers} >= 0');
  expect(schemaSource).toContain('maxMembers} IS NULL OR ${t.maxMembers} >= 0');
  expect(schemaSource).toContain('minMembers} <= ${t.maxMembers}');
});

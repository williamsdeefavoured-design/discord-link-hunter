import { describe, expect, it, vi } from 'vitest';
import { PublicPageInspector, QueryPlanner, SearchOrchestrator, type SearchProvider } from '@discord-link-hunter/research';

const url = 'https://research.example/public/gold';
const source = { title: 'Gold trading community', url, snippet: 'A public directory of trading communities' };
const provider: SearchProvider = {
  name: 'serper',
  isAvailable: () => true,
  getDailyRequestCount: () => 0,
  async search(query) {
    return { query, provider: 'serper', statusCode: 200, durationMs: 0, items: [source] };
  },
};
const html =
  '<script>discord.gg/script-only</script><a rel="nofollow" href="https://discord.gg/skip">discord.gg/skip</a>' +
  '<a href="https://discord.gg/market">Visit our server</a>';
const ok = (body: string, contentType = 'text/html', status = 200) => ({ status, contentType, body, robots: '' });
const verify = async (code: string) => ({
  code,
  canonicalUrl: 'https://discord.gg/' + code,
  status: 'valid' as const,
  lastVerifiedAt: new Date().toISOString(),
  community: {
    id: 'guild',
    name: 'Gold traders',
    description: 'English community for gold XAUUSD trading.',
    approximateMemberCount: 900,
  },
});
const params = {
  topics: ['xauusd' as const],
  languages: ['en' as const],
  limit: 3,
  depth: 2,
  minMembers: 800,
  maxMembers: 5000,
};

describe('Approved public source inspection', () => {
  it('finds an invite absent from the index and preserves page provenance', async () => {
    const search = vi.spyOn(provider, 'search');
    try {
      const reader = vi.fn(async (u: URL) =>
        u.pathname === '/robots.txt' ? ok('User-agent: *\nAllow: /', 'text/plain') : ok(html)
      );
      const inspector = new PublicPageInspector(['https://research.example/public/'], reader);
      const options = { primaryProvider: provider, queryPlanner: new QueryPlanner(1), verifyInviteFn: verify };
      const indexed = await new SearchOrchestrator(options).executeJob(params);
      const inspected = await new SearchOrchestrator({ ...options, pageInspector: inspector }).executeJob(params);
      expect(indexed.results).toHaveLength(0);
      expect(inspected.results.map(({ invite }) => invite.code)).toEqual(['market']);
      expect(inspected.results[0].sources[0]).toMatchObject({ sourceUrl: url, evidenceMethod: 'public_page' });
      expect(inspected.progress).toMatchObject({
        pagesInspected: 1,
        verifiedServers: 1,
        qualifiedCommunities: 1,
        leadsWithoutInvite: 0,
      });
      expect(reader).toHaveBeenCalledTimes(2);
      expect(search.mock.calls.some(([q]) => q.startsWith('site:research.example "Gold trading community"'))).toBe(true);
    } finally {
      search.mockRestore();
    }
  });

  it.each([ok('User-agent: *\nDisallow: /public', 'text/plain'), ok('', 'text/html', 403), ok('', 'text/html', 302)])(
    'skips a disallowed page or inaccessible robots file',
    async (robots) => {
      const read = vi.fn(async () => robots);
      const inspector = new PublicPageInspector(['https://research.example/public/'], read);
      expect((await inspector.inspect(url, 'serper', new AbortController().signal)).kind).toBe('skipped');
      expect(read).toHaveBeenCalledTimes(1);
    }
  );

  it('restricts each read to approved HTTPS paths and omits private Discord', () => {
    const inspector = new PublicPageInspector(['https://research.example/public/']);
    for (const other of [
      'http://research.example/public/',
      'https://research.example/publicity',
      'https://another.example/public/',
      'https://research.example/public/account/',
      'https://discord.com/channels/example',
      'https://research.example/public/?session=test',
    ]) {
      expect(inspector.permits(other)).toBe(false);
    }
  });

  it('follows one permitted related page and attributes the invitation to that exact page', async () => {
    const child = 'https://research.example/public/join';
    const read = vi.fn(async (u: URL) =>
      u.pathname === '/robots.txt'
        ? ok('', 'text/plain', 404)
        : ok(u.href === child ? html : '<a href="/public/join">Join our community</a>')
    );
    const inspector = new PublicPageInspector(['https://research.example/public/'], read);
    const result = await new SearchOrchestrator({
      primaryProvider: provider,
      pageInspector: inspector,
      queryPlanner: new QueryPlanner(1),
      verifyInviteFn: verify,
    }).executeJob(params);
    expect(result.progress.pagesInspected).toBe(2);
    expect(result.results[0].sources[0]).toMatchObject({ sourceUrl: child, evidenceMethod: 'public_page' });
  });

  it('respects a shared host interval before requesting even robots.txt', async () => {
    const read = vi.fn();
    const inspector = new PublicPageInspector(['https://research.example/public/'], read, {
      take: async () => false,
      defer: async () => {},
    });
    expect(await inspector.inspect(url, 'serper', new AbortController().signal)).toMatchObject({ kind: 'skipped' });
    expect(read).not.toHaveBeenCalled();
  });

  it('never inspects an off-platform hit in X-only discovery', async () => {
    const inspect = vi.fn();
    const result = await new SearchOrchestrator({
      primaryProvider: provider,
      verifyInviteFn: verify,
      pageInspector: { permits: () => true, inspect },
    }).executeJob({ ...params, targetPlatforms: ['x_twitter'] });
    expect(result.results).toEqual([]);
    expect(inspect).not.toHaveBeenCalled();
  });
});

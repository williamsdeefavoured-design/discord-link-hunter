import { Resolver } from 'node:dns/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { get } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import robotsModule from 'robots-parser';
import type { default as RobotsTypes } from 'robots-parser';
import { Parser } from 'htmlparser2';
import { retryAfterSeconds, extractDiscordInvites, type DiscoveredInvite } from '@discord-link-hunter/core';

// The CommonJS package exports the function directly; its declaration wraps it in a default export.
const robotsParser = robotsModule as unknown as typeof RobotsTypes.default;
const agent = 'LinkHunter';
const maxBytes = 512 * 1024;
type Reply = { status: number; contentType: string; robots: string; body: string; retryAfter?: number };
type HostPacing = {
  take: (origin: string, intervalMs: number) => Promise<boolean>;
  defer: (origin: string, until: Date) => Promise<void>;
};
type ReadPage = (url: URL, signal: AbortSignal) => Promise<Reply>;
export type PageInspection =
  | { kind: 'skipped' | 'failed'; reason: string }
  | { kind: 'inspected'; invites: DiscoveredInvite[]; related: string[] };
export interface PageInspector {
  permits(url: string): boolean;
  inspect(url: string, provider: DiscoveredInvite['provider'], signal: AbortSignal): Promise<PageInspection>;
}

// Resolve once and bind the HTTPS socket to that public address. TLS still uses the original host.
// IPv4 only. No credentials, cookies, proxy, redirect following, JS, or subresource requests.
const readPublicPage: ReadPage = async (url, signal) => {
  const resolver = new Resolver({ timeout: 1500, tries: 1 });
  const cancelLookup = () => resolver.cancel();
  signal.throwIfAborted();
  signal.addEventListener('abort', cancelLookup, { once: true });
  const addresses = await resolver.resolve4(url.hostname).finally(() => signal.removeEventListener('abort', cancelLookup));
  signal.throwIfAborted();
  if (!addresses.length || addresses.some((address) => ipaddr.parse(address).range() !== 'unicast')) {
    throw new Error('Non-public address');
  }
  const [address] = addresses;
  return new Promise((resolve, reject) => {
    const req = get(url, {
      signal, agent: false, family: 4, servername: url.hostname,
      lookup: (_host, _options, cb) => cb(null, address, 4),
      headers: { 'user-agent': agent, accept: 'text/html,text/plain', 'accept-encoding': 'identity' },
    }, (res) => {
      const status = res.statusCode ?? 0;
      const contentType = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      const robots = String(res.headers['x-robots-tag'] ?? '');
      if (status !== 200) {
        res.destroy();
        resolve({ status, contentType, robots, body: '', retryAfter: retryAfterSeconds(res.headers['retry-after']) });
        return;
      }
      if (!['text/html', 'application/xhtml+xml', 'text/plain'].includes(contentType) ||
          (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) {
        res.destroy();
        reject(new Error('Unsupported content'));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) res.destroy(new Error('Response exceeds byte budget'));
        else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => resolve({ status, contentType, robots, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
  });
};

function publicUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search ||
        isIP(url.hostname) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
        /(^|\.)(discord\.com|discordapp\.com|discord\.gg|localhost|internal|local)$/i.test(url.hostname) ||
        /[%\\]|\/(?:login|signin|account|admin|private|channels|oauth|api)(?:\/|$)/i.test(url.pathname)) return;
    url.hash = '';
    return url;
  } catch {
    return;
  }
}

function readLinks(html: string, url: URL, provider: DiscoveredInvite['provider']) {
  const parts: string[] = [];
  const links = new Set<string>();
  const hiddenStack: boolean[] = [];
  let restricted = false;
  const hidden = new Set(['script', 'style', 'noscript', 'template', 'form', 'svg']);
  const parser = new Parser({
    onopentag(tag, attrs) {
      const excluded = hiddenStack.at(-1) === true || hidden.has(tag) ||
        (tag === 'a' && /\bnofollow\b/i.test(attrs.rel ?? ''));
      hiddenStack.push(excluded);
      if (excluded) return;
      if (tag === 'meta' && ['robots', agent.toLowerCase()].includes((attrs.name ?? '').toLowerCase()) &&
          /\b(none|nofollow|noindex|nosnippet)\b/i.test(attrs.content ?? '')) restricted = true;
      if (tag !== 'a') return;
      if (!attrs.href) return;
      try {
        const href = new URL(attrs.href, url);
        if (href.protocol !== 'https:' || href.username || href.password) return;
        if (/^(?:www\.)?(?:discord\.gg|discord(?:app)?\.com)$/.test(href.hostname)) parts.push(href.href);
        else if (href.origin === url.origin && /(?:community|discord|join|invite|group)/i.test(href.pathname) && links.size < 8)
          links.add(href.href);
      } catch {
        /* Ignore non-URL references. */
      }
    },
    ontext(text) {
      if (!hiddenStack.at(-1)) parts.push(text);
    },
    onclosetag() {
      hiddenStack.pop();
    },
  }, { decodeEntities: true });
  parser.end(html);
  if (restricted) return { kind: 'skipped', reason: 'Page robots directive' } as const;
  const invites = extractDiscordInvites(parts.join(' '), url.href, provider)
    .map((invite) => ({ ...invite, evidenceMethod: 'public_page' as const }));
  return { kind: 'inspected' as const, invites, related: [...links] };
}

export class PublicPageInspector implements PageInspector {
  private prefixes: URL[];
  private policies = new Map<string, ReturnType<typeof robotsParser> | null>();
  private nextRead = new Map<string, number>();

  constructor(prefixes: string[], private read: ReadPage = readPublicPage, private pacing?: HostPacing) {
    this.prefixes = prefixes.map((prefix) => {
      const url = publicUrl(prefix);
      if (!url) throw new Error('Invalid approved public page prefix');
      return url;
    });
  }

  permits(raw: string): boolean {
    const url = publicUrl(raw);
    return !!url && this.prefixes.some((prefix) => url.origin === prefix.origin &&
      (url.pathname === prefix.pathname || url.pathname.startsWith(prefix.pathname.replace(/\/$/, '') + '/')));
  }

  async inspect(raw: string, provider: DiscoveredInvite['provider'], parent: AbortSignal): Promise<PageInspection> {
    const url = publicUrl(raw);
    if (!url || !this.permits(raw)) return { kind: 'skipped', reason: 'Outside approved public paths' };
    const signal = AbortSignal.any([parent, AbortSignal.timeout(6000)]);
    try {
      if (!this.policies.has(url.origin)) {
        if (this.pacing && !(await this.pacing.take(url.origin, 1000))) return { kind: 'skipped', reason: 'Shared host crawl interval' };
        const robots = new URL('/robots.txt', url);
        const reply = await this.read(robots, signal);
        if (reply.status === 429 || reply.retryAfter !== undefined)
          await this.pacing?.defer(url.origin, new Date(Date.now() + (reply.retryAfter ?? 60) * 1000));
        const policy = reply.status === 404 || reply.status === 410 ? robotsParser(robots.href, '') :
          reply.status === 200 && reply.contentType === 'text/plain' ? robotsParser(robots.href, reply.body) : null;
        this.policies.set(url.origin, policy);
        const delay = Math.max(this.pacing ? 1 : 0, policy?.getCrawlDelay(agent) ?? 0) * 1000;
        if (delay) {
          const until = new Date(Date.now() + delay);
          this.nextRead.set(url.origin, until.getTime());
          await this.pacing?.defer(url.origin, until);
        }
      }
      const policy = this.policies.get(url.origin);
      if (!policy || policy.isAllowed(url.href, agent) !== true) return { kind: 'skipped', reason: 'Robots policy' };
      const delay = (this.nextRead.get(url.origin) ?? 0) - Date.now();
      if (delay > 1500) return { kind: 'skipped', reason: 'Host crawl interval' };
      if (delay > 0) await wait(delay, undefined, { signal });
      const interval = Math.max(1, policy.getCrawlDelay(agent) ?? 0) * 1000;
      if (this.pacing && !(await this.pacing.take(url.origin, interval))) return { kind: 'skipped', reason: 'Shared host crawl interval' };
      this.nextRead.set(url.origin, Date.now() + interval);
      const reply = await this.read(url, signal);
      if (reply.status === 429 || reply.retryAfter !== undefined)
        await this.pacing?.defer(url.origin, new Date(Date.now() + (reply.retryAfter ?? 60) * 1000));
      if (reply.status === 429 || reply.status === 403) this.policies.set(url.origin, null);
      if (reply.status !== 200 || !['text/html', 'application/xhtml+xml'].includes(reply.contentType) ||
          /\b(none|nofollow|noindex|nosnippet)\b/i.test(reply.robots))
        return { kind: 'skipped', reason: 'HTTP status or page policy' };
      return readLinks(reply.body, url, provider);
    } catch {
      parent.throwIfAborted();
      return { kind: 'failed', reason: 'Page unavailable within request limits' };
    }
  }
}

import { ProviderSearchResult, SearchProvider, SearchProviderOptions } from './types.js';
import { retryAfterSeconds as parseRetryAfter } from '@discord-link-hunter/core';

export class TavilyAdapter implements SearchProvider {
  name: 'tavily' = 'tavily';
  private apiKey: string;
  private dailyCap: number;
  private requestCount = 0;
  private usageDate = new Date().toISOString().slice(0, 10);
  private fetchFn: typeof fetch;

  constructor(apiKey: string, dailyCap = 50, fetchFn: typeof fetch = fetch) {
    this.apiKey = apiKey;
    this.dailyCap = dailyCap;
    this.fetchFn = fetchFn;
  }

  isAvailable(): boolean {
    return Boolean(this.apiKey) && this.getDailyRequestCount() < this.dailyCap;
  }

  getDailyRequestCount(): number {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.usageDate) {
      this.usageDate = today;
      this.requestCount = 0;
    }
    return this.requestCount;
  }

  async search(query: string, options: SearchProviderOptions = {}): Promise<ProviderSearchResult> {
    if (!this.apiKey) {
      throw new Error('Tavily API key is not configured');
    }

    if (this.getDailyRequestCount() >= this.dailyCap) {
      throw new Error(`Tavily daily cap reached (${this.dailyCap} requests)`);
    }

    this.requestCount++;
    const start = Date.now();
    const limit = Math.min(options.limit || 10, 20);

    try {
      const res = await this.fetchFn('https://api.tavily.com/search', {
        method: 'POST',
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          api_key: this.apiKey,
          query,
          search_depth: (options.depth || 1) > 1 ? 'advanced' : 'basic',
          include_answer: false,
          ...(options.includePageContent ? { include_raw_content: 'markdown' } : {}),
          max_results: limit,
        }),
      });

      const statusCode = res.status;
      const durationMs = Date.now() - start;

      const retryAfterSeconds = parseRetryAfter(res.headers?.get?.('retry-after'));

      if ([401, 402, 403, 432, 433].includes(statusCode)) {
        return {
          provider: 'tavily',
          query,
          items: [],
          statusCode,
          durationMs,
          error: `Tavily access or account limit (${statusCode})`,
          isPermanentError: true,
        };
      }

      if (statusCode === 429) {
        return {
          provider: 'tavily',
          query,
          items: [],
          statusCode: 429,
          durationMs,
          error: `Tavily rate limit exceeded (429)${retryAfterSeconds ? ` - retry after ${retryAfterSeconds}s` : ''}`,
          retryAfterSeconds,
        };
      }

      if (!res.ok) {
        return {
          provider: 'tavily',
          query,
          items: [],
          statusCode,
          durationMs,
          error: `Tavily HTTP error ${statusCode}`,
          retryAfterSeconds,
        };
      }

      const data = (await res.json()) as any;
      const results = Array.isArray(data.results) ? data.results : [];

      const items = results.slice(0, limit).map((item: any) => ({
        title: String(item.title || ''),
        url: String(item.url || ''),
        snippet: String(item.content || ''),
        ...(options.includePageContent && typeof item.raw_content === 'string'
          ? { pageContent: item.raw_content.slice(0, 100_000) } : {}),
        date: item.published_date ? String(item.published_date) : undefined,
      }));

      return {
        provider: 'tavily',
        query,
        items,
        creditCost: (options.depth || 1) > 1 ? 2 : 1,
        statusCode: 200,
        durationMs,
      };
    } catch {
      options.signal?.throwIfAborted();
      return {
        provider: 'tavily',
        query,
        items: [],
        statusCode: 0,
        durationMs: Date.now() - start,
        error: 'Tavily request timed out or could not connect',
      };
    }
  }
}

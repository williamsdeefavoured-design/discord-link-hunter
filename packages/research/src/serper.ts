import { ProviderSearchResult, SearchProvider, SearchProviderOptions } from './types.js';
import { retryAfterSeconds as parseRetryAfter } from '@discord-link-hunter/core';

export class SerperAdapter implements SearchProvider {
  name: 'serper' = 'serper';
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
      throw new Error('Serper API key is not configured');
    }

    if (this.getDailyRequestCount() >= this.dailyCap) {
      throw new Error(`Serper daily cap reached (${this.dailyCap} requests)`);
    }

    this.requestCount++;
    const start = Date.now();
    // The community result limit is NOT Serper's per-query Google page size.
    const limit = Math.max(1, Math.min(options.limit || 10, 10));

    const langMap: Record<string, { gl: string; hl: string }> = {
      en: { gl: 'us', hl: 'en' },
      de: { gl: 'de', hl: 'de' },
      es: { gl: 'es', hl: 'es' },
      pt: { gl: 'br', hl: 'pt' },
      fr: { gl: 'fr', hl: 'fr' },
      ar: { gl: 'sa', hl: 'ar' },
      it: { gl: 'it', hl: 'it' },
      tr: { gl: 'tr', hl: 'tr' },
      nl: { gl: 'nl', hl: 'nl' },
    };

    const locale = (options.language && langMap[options.language]) || { gl: 'us', hl: 'en' };

    try {
      const res = await this.fetchFn('https://google.serper.dev/search', {
        method: 'POST',
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
        redirect: 'error',
        headers: {
          'X-API-KEY': this.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          q: query,
          gl: options.country && /^[a-z]{2}$/i.test(options.country) ? options.country.toLowerCase() : locale.gl,
          hl: locale.hl,
          num: limit,
        }),
      });

      const statusCode = res.status;
      const durationMs = Date.now() - start;

      const retryAfterSeconds = parseRetryAfter(res.headers?.get?.('retry-after'));

      if ([401, 402, 403, 432, 433].includes(statusCode)) {
        return {
          provider: 'serper',
          query,
          items: [],
          statusCode,
          durationMs,
          error: `Serper access or account limit (${statusCode})`,
          isPermanentError: true,
        };
      }

      if (statusCode === 429) {
        return {
          provider: 'serper',
          query,
          items: [],
          statusCode: 429,
          durationMs,
          error: `Serper rate limit exceeded (429)${retryAfterSeconds ? ` - retry after ${retryAfterSeconds}s` : ''}`,
          retryAfterSeconds,
        };
      }

      if (!res.ok) {
        let reason = '';
        try {
          const body = typeof res.text === 'function' ? await res.text() : '';
          const payload = JSON.parse(body);
          const value = payload?.message ?? payload?.error;
          reason = typeof value === 'string' ? value.slice(0, 180) : '';
        } catch {
          // Provider error body may be unavailable.
        }
        return {
          provider: 'serper',
          query,
          items: [],
          statusCode,
          durationMs,
          error: `Serper HTTP error ${statusCode}${reason ? `: ${reason}` : ''}`,
          retryAfterSeconds,
        };
      }

      const data = (await res.json()) as any;
      const organic = Array.isArray(data.organic) ? data.organic : [];

      const items = organic.slice(0, limit).map((item: any) => ({
        title: String(item.title || ''),
        url: String(item.link || ''),
        snippet: String(item.snippet || ''),
        date: item.date ? String(item.date) : undefined,
      }));

      return {
        provider: 'serper',
        query,
        items,
        creditCost: 1,
        statusCode: 200,
        durationMs,
      };
    } catch {
      options.signal?.throwIfAborted();
      return {
        provider: 'serper',
        query,
        items: [],
        statusCode: 0,
        durationMs: Date.now() - start,
        error: 'Serper request timed out or could not connect',
      };
    }
  }
}

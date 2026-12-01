
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { getConfig } from '@discord-link-hunter/config';
import * as schema from './schema.js';

/**
 * Discord Link Hunter
 * PostgreSQL / Supabase Database Client
 *
 * Uses the connection string supplied in .env.
 * Does not generate or rewrite Supabase hostnames.
 */

type Database = ReturnType<typeof drizzle<typeof schema>>;

export function createDatabase(client: postgres.Sql): Database {
  return drizzle(client, { schema });
}

// Shared database instances
let _db: Database | null = null;
let _client: postgres.Sql | null = null;

// Represents the result of the latest connection test
let _isConnected = false;

/**
 * Read a connection string without modifying its host,
 * username, password, port, or query parameters.
 */
export function resolveConnectionString(
  rawUrl?: string
): string | null {
  const connectionString = rawUrl?.trim();

  return connectionString || null;
}

/**
 * Obtain the configured database URL.
 *
 * DATABASE_URL is preferred for normal application use.
 * DIRECT_URL remains a fallback for compatibility.
 */
function getConnectionString(): string | null {
  const config = getConfig();

  return (
    resolveConnectionString(config.DATABASE_URL) ??
    resolveConnectionString(config.DIRECT_URL)
  );
}

const MAX_DIAGNOSTIC_FIELD_LENGTH = 300;
const MAX_DIAGNOSTIC_CAUSE_DEPTH = 4;

export interface SafeDatabaseErrorDetails {
  name?: string;
  code?: string;
  message?: string;
  severity?: string;
  detail?: string;
  hint?: string;
  where?: string;
  schema?: string;
  table?: string;
  constraint?: string;
  routine?: string;
  position?: string;
  cause?: SafeDatabaseErrorDetails;
}

function collectUrlSecrets(rawUrl: string | undefined, targets: Set<string>): void {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return;
  targets.add(trimmed);
  try {
    const parsed = new URL(trimmed);
    for (const part of [parsed.username, parsed.password]) {
      if (!part) continue;
      if (part.length >= 3) targets.add(part);
      try {
        const decoded = decodeURIComponent(part);
        if (decoded.length >= 3) targets.add(decoded);
      } catch {
        // Ignore malformed percent-encoding.
      }
    }
  } catch {
    // Not a standard URL; raw value is already added above.
  }
}

function getSensitiveLiterals(): string[] {
  const secrets = new Set<string>();
  collectUrlSecrets(process.env.DATABASE_URL, secrets);
  collectUrlSecrets(process.env.DIRECT_URL, secrets);
  try {
    const config = getConfig();
    collectUrlSecrets(config.DATABASE_URL, secrets);
    collectUrlSecrets(config.DIRECT_URL, secrets);
  } catch {
    // Ignore config errors while building diagnostics.
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

function sanitizeAndTruncate(raw: unknown, sensitiveLiterals: string[]): string | undefined {
  const text =
    typeof raw === 'string'
      ? raw
      : typeof raw === 'number' && Number.isFinite(raw)
        ? String(raw)
        : '';
  if (!text.trim()) return undefined;

  let cleaned = text.replace(/[\r\n]+/g, ' ').trim();
  for (const secret of sensitiveLiterals) {
    cleaned = cleaned.replaceAll(secret, '[REDACTED]');
  }

  cleaned = cleaned
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]')
    .replace(/\b(password|passwd|pwd|secret|token|apikey|api_key)\s*([:=])\s*(['"]?)[^\s,;'"}\]]+\3/gi, '$1$2[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(user|username|role)\s*([:=])\s*(['"]?)[^\s,;'"}\]]+\3/gi, '$1$2[REDACTED]')
    .replace(/(\bfor\s+user\s+|\brole\s+)(["'])[^"']+\2/gi, '$1$2[REDACTED]$2');

  if (cleaned.length > MAX_DIAGNOSTIC_FIELD_LENGTH) {
    return `${cleaned.slice(0, MAX_DIAGNOSTIC_FIELD_LENGTH)}...[truncated]`;
  }
  return cleaned;
}

/**
 * Extract safe, credential-redacted PostgreSQL/driver diagnostic fields
 * without exposing connection strings, usernames, passwords, or tokens.
 */
export function extractSafeDatabaseErrorDetails(
  error: unknown,
  depth = 0,
  visited = new Set<object>(),
  sensitiveLiterals = getSensitiveLiterals(),
): SafeDatabaseErrorDetails {
  if (error === null || error === undefined) {
    return { message: 'Unknown error' };
  }
  if (typeof error !== 'object') {
    return { message: sanitizeAndTruncate(String(error), sensitiveLiterals) };
  }
  if (visited.has(error)) {
    return { message: '[Circular cause]' };
  }
  visited.add(error);

  const rec = error as Record<string, unknown>;
  const details: SafeDatabaseErrorDetails = {};

  const name = sanitizeAndTruncate(rec.name, sensitiveLiterals);
  if (name) details.name = name;

  if (typeof rec.code === 'string' && /^[a-zA-Z0-9_]+$/.test(rec.code)) {
    details.code = rec.code;
  }

  const message = sanitizeAndTruncate(rec.message, sensitiveLiterals);
  if (message) details.message = message;

  const severity = sanitizeAndTruncate(rec.severity ?? rec.severity_local, sensitiveLiterals);
  if (severity) details.severity = severity;

  const detail = sanitizeAndTruncate(rec.detail, sensitiveLiterals);
  if (detail) details.detail = detail;

  const hint = sanitizeAndTruncate(rec.hint, sensitiveLiterals);
  if (hint) details.hint = hint;

  const where = sanitizeAndTruncate(rec.where, sensitiveLiterals);
  if (where) details.where = where;

  const schema = sanitizeAndTruncate(rec.schema_name ?? rec.schema, sensitiveLiterals);
  if (schema) details.schema = schema;

  const table = sanitizeAndTruncate(rec.table_name ?? rec.table, sensitiveLiterals);
  if (table) details.table = table;

  const constraint = sanitizeAndTruncate(rec.constraint_name ?? rec.constraint, sensitiveLiterals);
  if (constraint) details.constraint = constraint;

  const routine = sanitizeAndTruncate(rec.routine, sensitiveLiterals);
  if (routine) details.routine = routine;

  const position = sanitizeAndTruncate(rec.position, sensitiveLiterals);
  if (position) details.position = position;

  if ('cause' in rec && rec.cause !== undefined && rec.cause !== null && depth < MAX_DIAGNOSTIC_CAUSE_DEPTH) {
    details.cause = extractSafeDatabaseErrorDetails(rec.cause, depth + 1, visited, sensitiveLiterals);
  }

  return details;
}

/**
 * Return a diagnostic error code without exposing
 * connection strings or database passwords.
 */
function getSafeErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;

    if (
      typeof code === 'string' &&
      /^[a-zA-Z0-9_]+$/.test(code)
    ) {
      return code;
    }
  }

  if (error instanceof Error) {
    return error.name;
  }

  return 'UNKNOWN_ERROR';
}

/**
 * Initialize the shared PostgreSQL client.
 *
 * Creating the client does NOT prove that the database
 * connection is working.
 */
export function getDbClient(): Database | null {
  if (_db) {
    return _db;
  }

  try {
    const connectionString = getConnectionString();

    if (!connectionString) {
      _isConnected = false;
      return null;
    }

    _client = postgres(connectionString, {
      max: 5,
      idle_timeout: 20,
      connect_timeout: 5,
      prepare: false,
    });

    _db = createDatabase(_client);

    // Do not mark connected here.
    // A real database query must succeed first.

    return _db;
  } catch {
    _db = null;
    _client = null;
    _isConnected = false;

    return null;
  }
}

/**
 * Perform a real database connectivity test.
 *
 * SELECT 1 is read-only and does not create,
 * modify, or delete database records.
 */
export async function testDatabaseConnection(): Promise<{
  connected: boolean;
  error?: string;
  endpoint?: string;
}> {
  try {
    const connectionString = getConnectionString();

    if (!connectionString) {
      _isConnected = false;

      return {
        connected: false,
        error: 'DATABASE_URL or DIRECT_URL is not configured',
      };
    }

    const db = getDbClient();

    if (!db || !_client) {
      _isConnected = false;

      return {
        connected: false,
        error: 'Unable to initialize PostgreSQL client',
      };
    }

    // Verify that PostgreSQL actually accepts a query.
    await _client`SELECT 1 AS connected`;

    _isConnected = true;

    return {
      connected: true,
      endpoint: 'PostgreSQL (configured connection)',
    };
  } catch (error: unknown) {
    _isConnected = false;
    console.error(
      '[DB] Connection test error details:',
      JSON.stringify(extractSafeDatabaseErrorDetails(error)),
    );

    return {
      connected: false,
      error: `Database connection test failed (${getSafeErrorCode(error)}). Check the database URL, credentials, and network.`,
    };
  }
}

/**
 * Return the last successfully tested connection state.
 *
 * This is a cached diagnostic status, not a guarantee
 * that the database is currently reachable.
 *
 * Call testDatabaseConnection() to refresh the status.
 */
export function isDatabaseConnectedSync(): boolean {
  return _isConnected;
}

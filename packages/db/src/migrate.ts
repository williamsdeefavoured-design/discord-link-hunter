import postgres from 'postgres';
import { getConfig } from '@discord-link-hunter/config';
import { resolveConnectionString } from './client.js';

export async function runMigrations() {
  const config = getConfig();
  const rawString = config.DATABASE_URL || config.DIRECT_URL;

  if (!rawString) {
    console.log('[Migrate] No DATABASE_URL or DIRECT_URL set. Skipping migrations.');
    return { success: false, reason: 'No connection string' };
  }

  const connectionString = resolveConnectionString(rawString) || rawString;

  console.log('[Migrate] Connecting to Supabase Postgres...');
  const sql = postgres(connectionString, { max: 1, connect_timeout: 15 });

  try {
    await applyMigrations(sql);

    console.log('[Migrate] Successfully applied all migrations to Supabase Postgres!');
    return { success: true };
  } catch (err: any) {
    console.error('[Migrate] Error running migrations:', err.message);
    return { success: false, reason: err.message };
  } finally {
    await sql.end();
  }
}

export async function applyMigrations(sql: postgres.Sql): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(25041103);`;

    await tx`
      CREATE TABLE IF NOT EXISTS communities (
        id VARCHAR(64) PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        detected_language VARCHAR(8),
        topics JSONB,
        member_count INTEGER,
        presence_count INTEGER,
        icon TEXT,
        banner TEXT,
        splash TEXT,
        country_code VARCHAR(8),
        country_name TEXT,
        country_evidence_status VARCHAR(32) DEFAULT 'unknown',
        country_source_url TEXT,
        country_supporting_evidence TEXT,
        country_verified_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `;

    await tx`
      CREATE TABLE IF NOT EXISTS invites (
        code VARCHAR(64) PRIMARY KEY,
        canonical_url TEXT NOT NULL,
        status VARCHAR(32) NOT NULL,
        status_reason TEXT,
        community_id VARCHAR(64) REFERENCES communities(id) ON DELETE SET NULL,
        channel_id VARCHAR(64),
        channel_name TEXT,
        inviter_username TEXT,
        expires_at TIMESTAMPTZ,
        last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `;

    await tx`
      CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL UNIQUE,
        domain TEXT,
        source_type VARCHAR(32) NOT NULL,
        discovered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `;

    await tx`
      CREATE TABLE IF NOT EXISTS invite_sources (
        invite_code VARCHAR(64) NOT NULL REFERENCES invites(code) ON DELETE CASCADE,
        source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        context_snippet TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (invite_code, source_id)
      );
    `;

    await tx`
      CREATE TABLE IF NOT EXISTS search_jobs (
        id VARCHAR(64) PRIMARY KEY,
        owner_id TEXT,
        topics JSONB NOT NULL,
        languages JSONB NOT NULL,
        search_limit INTEGER NOT NULL,
        depth INTEGER NOT NULL,
        mode VARCHAR(16) NOT NULL,
        status VARCHAR(24) NOT NULL,
        progress JSONB NOT NULL,
        error_details TEXT,
        is_simulated BOOLEAN DEFAULT FALSE,
        planned_queries JSONB,
        estimated_requests INTEGER DEFAULT 0,
        estimated_credits INTEGER DEFAULT 0,
        dry_run_explanation TEXT,
        language_filter_notice TEXT,
        country VARCHAR(8),
        target_platforms JSONB,
        min_members INTEGER,
        max_members INTEGER,
        include_broader_results BOOLEAN,
        dry_run_requested BOOLEAN,
        heartbeat_at TIMESTAMPTZ,
        potential_leads JSONB,
        country_filter_notice TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        started_at TIMESTAMPTZ,
        completed_at TIMESTAMPTZ
      );
    `;

    await tx`
      CREATE TABLE IF NOT EXISTS search_job_results (
        id TEXT PRIMARY KEY,
        job_id VARCHAR(64) NOT NULL REFERENCES search_jobs(id) ON DELETE CASCADE,
        invite_code VARCHAR(64) NOT NULL REFERENCES invites(code) ON DELETE CASCADE,
        score INTEGER NOT NULL,
        score_breakdown JSONB NOT NULL,
        result_snapshot JSONB,
        source_snapshot JSONB,
        detected_topics JSONB,
        detected_language VARCHAR(8),
        country_code VARCHAR(8),
        country_name TEXT,
        country_evidence_status VARCHAR(32) DEFAULT 'unknown',
        country_source_url TEXT,
        country_supporting_evidence TEXT,
        country_verified_at TIMESTAMPTZ,
        is_simulated BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `;

    await tx`
      CREATE TABLE IF NOT EXISTS verification_history (
        id VARCHAR(64) PRIMARY KEY,
        invite_code VARCHAR(64) NOT NULL REFERENCES invites(code) ON DELETE CASCADE,
        status VARCHAR(32) NOT NULL,
        status_reason TEXT,
        http_status INTEGER,
        member_count INTEGER,
        presence_count INTEGER,
        verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `;

    await tx`
      CREATE TABLE IF NOT EXISTS discovery_request_gates (
        scope TEXT PRIMARY KEY,
        available_at TIMESTAMPTZ NOT NULL
      );
    `;

    await tx`
      CREATE TABLE IF NOT EXISTS provider_usage (
        id TEXT PRIMARY KEY,
        provider VARCHAR(32) NOT NULL,
        endpoint TEXT,
        request_count INTEGER NOT NULL,
        estimated_cost_credits INTEGER DEFAULT 0,
        error_category TEXT,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `;

    // Ensure additive columns exist on pre-existing tables
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS is_simulated BOOLEAN DEFAULT FALSE;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS planned_queries JSONB;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS estimated_requests INTEGER DEFAULT 0;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS estimated_credits INTEGER DEFAULT 0;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS dry_run_explanation TEXT;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS language_filter_notice TEXT;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS country VARCHAR(8);`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS country_filter_notice TEXT;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS target_platforms JSONB;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS min_members INTEGER;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS max_members INTEGER;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS include_broader_results BOOLEAN;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS dry_run_requested BOOLEAN;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ;`;
    await tx`ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS potential_leads JSONB;`;

    await tx`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'search_jobs'::regclass AND conname = 'search_jobs_member_range') THEN
          ALTER TABLE search_jobs ADD CONSTRAINT search_jobs_member_range CHECK
            (max_members IS NULL OR (max_members >= 0 AND (min_members IS NULL OR (min_members >= 0 AND min_members <= max_members))));
        END IF;
      END $$;
    `;

    await tx`ALTER TABLE search_job_results ADD COLUMN IF NOT EXISTS is_simulated BOOLEAN DEFAULT FALSE;`;
    await tx`ALTER TABLE search_job_results ADD COLUMN IF NOT EXISTS result_snapshot JSONB;`;
    await tx`ALTER TABLE search_job_results ADD COLUMN IF NOT EXISTS source_snapshot JSONB;`;
    await tx`ALTER TABLE search_job_results ADD COLUMN IF NOT EXISTS country_code VARCHAR(8);`;
    await tx`ALTER TABLE search_job_results ADD COLUMN IF NOT EXISTS country_name TEXT;`;
    await tx`ALTER TABLE search_job_results ADD COLUMN IF NOT EXISTS country_evidence_status VARCHAR(32) DEFAULT 'unknown';`;
    await tx`ALTER TABLE search_job_results ADD COLUMN IF NOT EXISTS country_source_url TEXT;`;
    await tx`ALTER TABLE search_job_results ADD COLUMN IF NOT EXISTS country_supporting_evidence TEXT;`;
    await tx`ALTER TABLE search_job_results ADD COLUMN IF NOT EXISTS country_verified_at TIMESTAMPTZ;`;

    // Communities country evidence
    await tx`ALTER TABLE communities ADD COLUMN IF NOT EXISTS country_code VARCHAR(8);`;
    await tx`ALTER TABLE communities ADD COLUMN IF NOT EXISTS country_name TEXT;`;
    await tx`ALTER TABLE communities ADD COLUMN IF NOT EXISTS country_evidence_status VARCHAR(32) DEFAULT 'unknown';`;
    await tx`ALTER TABLE communities ADD COLUMN IF NOT EXISTS country_source_url TEXT;`;
    await tx`ALTER TABLE communities ADD COLUMN IF NOT EXISTS country_supporting_evidence TEXT;`;
    await tx`ALTER TABLE communities ADD COLUMN IF NOT EXISTS country_verified_at TIMESTAMPTZ;`;

    // Indexes for fast querying
    await tx`CREATE INDEX IF NOT EXISTS idx_invites_status ON invites(status);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_invites_community_id ON invites(community_id);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_search_jobs_status ON search_jobs(status);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_search_jobs_country ON search_jobs(country);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_search_jobs_created_at ON search_jobs(created_at DESC);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_search_jobs_active_heartbeat ON search_jobs(heartbeat_at) WHERE status IN ('queued', 'running');`;
    await tx`CREATE INDEX IF NOT EXISTS idx_search_job_results_job_id ON search_job_results(job_id);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_search_job_results_country_code ON search_job_results(country_code);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_communities_country_code ON communities(country_code);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_search_job_results_score ON search_job_results(score DESC);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_verification_history_invite_code ON verification_history(invite_code);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_provider_usage_provider ON provider_usage(provider);`;
    await tx`CREATE INDEX IF NOT EXISTS idx_provider_usage_recorded ON provider_usage(recorded_at, provider);`;
  });
}

if (process.argv[1]?.endsWith('migrate.ts')) {
  runMigrations().then((res) => {
    if (!res.success) {
      console.log('Migration completed with warning/notice:', res.reason);
    }
  });
}


ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ;
ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS potential_leads JSONB;
CREATE TABLE IF NOT EXISTS discovery_request_gates (
  scope TEXT PRIMARY KEY,
  available_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE discovery_request_gates ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE discovery_request_gates FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS idx_provider_usage_recorded ON provider_usage (recorded_at, provider);
CREATE INDEX IF NOT EXISTS idx_jobs_active_heartbeat ON search_jobs (heartbeat_at)
  WHERE status IN ('queued', 'running');

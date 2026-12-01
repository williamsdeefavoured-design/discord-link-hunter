ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS max_members INTEGER;
ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS include_broader_results BOOLEAN;
ALTER TABLE search_jobs ADD COLUMN IF NOT EXISTS dry_run_requested BOOLEAN;
ALTER TABLE search_jobs DROP CONSTRAINT IF EXISTS search_jobs_member_range;
ALTER TABLE search_jobs ADD CONSTRAINT search_jobs_member_range CHECK
  ((min_members IS NULL OR min_members >= 0) AND (max_members IS NULL OR max_members >= 0) AND (min_members IS NULL OR max_members IS NULL OR min_members <= max_members));
ALTER TABLE search_job_results ADD COLUMN IF NOT EXISTS result_snapshot JSONB;

-- Lookups made on every job open and every job list: the caller's membership, the job's intake,
-- its steps in order, a run by its trigger, an organisation's payment links newest first, and the
-- business transaction behind a source record.
CREATE INDEX IF NOT EXISTS idx_org_memberships_org_user_status ON org_memberships (org_tenant_id, user_id, status);
CREATE INDEX IF NOT EXISTS idx_job_intakes_tenant_run ON job_intakes (tenant_id, workflow_run_id);
CREATE INDEX IF NOT EXISTS idx_workflow_steps_run_index ON workflow_steps (run_id, step_index);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_tenant_trigger ON workflow_runs (tenant_id, trigger_ref);
CREATE INDEX IF NOT EXISTS idx_payment_links_merchant_created ON payment_links (merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_transactions_source ON business_transactions (source_type, source_id);

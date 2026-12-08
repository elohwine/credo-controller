-- The job lists read an organisation's newest runs first. Without these, every list sorted all of
-- the organisation's runs before taking the first page.
CREATE INDEX IF NOT EXISTS idx_workflow_runs_tenant_created ON workflow_runs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_tenant_workflow_created ON workflow_runs (tenant_id, workflow_id, created_at DESC);

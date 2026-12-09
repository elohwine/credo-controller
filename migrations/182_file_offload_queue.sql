-- Photos, signatures and PDFs move from job records to the file store (Firebase Storage). Any job or
-- step saved with a large body is queued here, whoever wrote it; RunFileOffloader moves its inline
-- files out and leaves `stored:<type>,<key>` in their place. Without a file store the queue is unused.
CREATE TABLE IF NOT EXISTS file_offload_queue (
  kind TEXT NOT NULL,
  row_id TEXT NOT NULL,
  queued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  PRIMARY KEY (kind, row_id)
);

CREATE TRIGGER IF NOT EXISTS trg_workflow_runs_offload_insert AFTER INSERT ON workflow_runs
WHEN length(NEW.output) > 65536 OR length(NEW.input) > 65536
BEGIN
  INSERT OR IGNORE INTO file_offload_queue (kind, row_id) VALUES ('run', NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS trg_workflow_runs_offload_update AFTER UPDATE OF output, input ON workflow_runs
WHEN length(NEW.output) > 65536 OR length(NEW.input) > 65536
BEGIN
  INSERT OR IGNORE INTO file_offload_queue (kind, row_id) VALUES ('run', NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS trg_workflow_steps_offload_insert AFTER INSERT ON workflow_steps
WHEN length(NEW.input_state) > 65536 OR length(NEW.output_state) > 65536
BEGIN
  INSERT OR IGNORE INTO file_offload_queue (kind, row_id) VALUES ('step', NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS trg_workflow_steps_offload_update AFTER UPDATE OF input_state, output_state ON workflow_steps
WHEN length(NEW.input_state) > 65536 OR length(NEW.output_state) > 65536
BEGIN
  INSERT OR IGNORE INTO file_offload_queue (kind, row_id) VALUES ('step', NEW.id);
END;

INSERT OR IGNORE INTO file_offload_queue (kind, row_id)
  SELECT 'run', id FROM workflow_runs WHERE length(output) > 65536 OR length(input) > 65536;
INSERT OR IGNORE INTO file_offload_queue (kind, row_id)
  SELECT 'step', id FROM workflow_steps WHERE length(input_state) > 65536 OR length(output_state) > 65536;

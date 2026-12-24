-- Distinguish external background operation waits and timer waits from user input waits.
INSERT OR IGNORE INTO task_reason_specs (code, description, migration_only) VALUES
  ('external_operation_running', '后台作业执行中', 0),
  ('waiting_time', '等待预定时间', 0);

-- Widen runtime_limits CHECK constraints so high-concurrency ops slots (up to 32)
-- and complex multi-step ops budgets (up to 10k calls / 1B tokens) can be saved
-- without altering existing rows during schema migration or restore checks.
CREATE TABLE runtime_limits_v2 (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 revision INTEGER NOT NULL,
 model_slots INTEGER NOT NULL CHECK(model_slots BETWEEN 1 AND 32),
 max_resident INTEGER NOT NULL CHECK(max_resident BETWEEN 1 AND 32),
 max_calls INTEGER NOT NULL CHECK(max_calls BETWEEN 1 AND 10000),
 max_tokens INTEGER NOT NULL CHECK(max_tokens BETWEEN 1024 AND 1000000000)
);
INSERT INTO runtime_limits_v2(singleton,revision,model_slots,max_resident,max_calls,max_tokens)
SELECT singleton,revision,model_slots,max_resident,max_calls,max_tokens FROM runtime_limits;
DROP TABLE runtime_limits;
ALTER TABLE runtime_limits_v2 RENAME TO runtime_limits;

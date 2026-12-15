-- Allow multiple concurrent active Router epochs per assistant, scoped by lane_key
-- (e.g. per task reference or per independent conversation thread).
ALTER TABLE router_epochs ADD COLUMN lane_key TEXT NOT NULL DEFAULT '';
DROP INDEX router_one_epoch;
CREATE UNIQUE INDEX router_one_epoch ON router_epochs(source_session_id,lane_key) WHERE state='active';
DROP TRIGGER router_epoch_identity;
CREATE TRIGGER router_epoch_identity BEFORE UPDATE ON router_epochs
 WHEN NEW.epoch_id IS NOT OLD.epoch_id OR NEW.source_session_id IS NOT OLD.source_session_id
 OR NEW.execution_session_id IS NOT OLD.execution_session_id OR NEW.owner_epoch IS NOT OLD.owner_epoch
 OR NEW.fence IS NOT OLD.fence OR NEW.generation IS NOT OLD.generation OR NEW.policy_revision IS NOT OLD.policy_revision
 OR NEW.model_ref IS NOT OLD.model_ref OR NEW.created_at IS NOT OLD.created_at OR NEW.lane_key IS NOT OLD.lane_key
 OR (OLD.state<>'active' AND (NEW.state IS NOT OLD.state OR NEW.closed_at IS NOT OLD.closed_at))
 BEGIN SELECT RAISE(ABORT,'immutable_router_epoch'); END;

PRAGMA defer_foreign_keys=ON;
CREATE TEMP TABLE assistant_active_routers_v41 AS SELECT * FROM assistant_active_routers;
DROP TRIGGER assistant_router_single_active;
DROP TABLE assistant_active_routers;
CREATE TABLE assistant_active_routers (
 assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),
 lane_key TEXT NOT NULL DEFAULT '',
 epoch_id TEXT NOT NULL UNIQUE REFERENCES router_epochs(epoch_id),
 PRIMARY KEY(assistant_id,lane_key)
);
INSERT INTO assistant_active_routers(assistant_id,lane_key,epoch_id)
 SELECT v.assistant_id,coalesce(e.lane_key,''),v.epoch_id
 FROM assistant_active_routers_v41 v JOIN router_epochs e ON e.epoch_id=v.epoch_id;
DROP TABLE assistant_active_routers_v41;
CREATE TRIGGER assistant_router_single_active AFTER INSERT ON assistant_router_owners
 WHEN (SELECT state FROM router_epochs WHERE epoch_id=NEW.router_id)='active'
 BEGIN
  INSERT INTO assistant_active_routers(assistant_id,lane_key,epoch_id)
   SELECT NEW.assistant_id,lane_key,NEW.router_id FROM router_epochs WHERE epoch_id=NEW.router_id;
 END;

-- Keep historical POD column names and receipt bytes. New node rows point to
-- the actual node, never a synthetic POD. Avoid rebuilding any parent table.
ALTER TABLE pod_deliveries ADD COLUMN scope_kind TEXT NOT NULL DEFAULT 'pod';
CREATE TRIGGER delivery_scope_insert BEFORE INSERT ON pod_deliveries
WHEN NEW.scope_kind NOT IN ('node','pod') OR NOT EXISTS(
 SELECT 1 FROM ops_assets a WHERE a.object_ref=NEW.pod_ref AND a.kind=NEW.scope_kind)
BEGIN SELECT RAISE(ABORT,'delivery_scope_kind_mismatch'); END;
CREATE TRIGGER delivery_scope_identity BEFORE UPDATE ON pod_deliveries
WHEN NEW.delivery_id IS NOT OLD.delivery_id OR NEW.pod_ref IS NOT OLD.pod_ref
 OR NEW.task_id IS NOT OLD.task_id OR NEW.scope_kind IS NOT OLD.scope_kind
BEGIN SELECT RAISE(ABORT,'immutable_delivery_scope'); END;
CREATE TRIGGER delivery_asset_kind BEFORE UPDATE OF kind ON ops_assets
WHEN EXISTS(SELECT 1 FROM pod_deliveries p WHERE p.pod_ref=OLD.object_ref AND p.scope_kind!=NEW.kind)
BEGIN SELECT RAISE(ABORT,'delivery_scope_kind_mismatch'); END;

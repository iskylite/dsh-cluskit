CREATE TABLE logical_assistants (assistant_id TEXT PRIMARY KEY,created_at INTEGER NOT NULL);
CREATE TABLE assistant_display_bindings (assistant_id TEXT PRIMARY KEY REFERENCES logical_assistants(assistant_id),display_session_id TEXT NOT NULL UNIQUE,revision INTEGER NOT NULL CHECK(revision>0),updated_at INTEGER NOT NULL);
CREATE TABLE assistant_session_members (session_id TEXT PRIMARY KEY,assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),created_at INTEGER NOT NULL);
CREATE TABLE assistant_binding_receipts (request_key TEXT PRIMARY KEY,assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),params_digest TEXT NOT NULL,receipt_json TEXT NOT NULL,created_at INTEGER NOT NULL);
INSERT INTO logical_assistants SELECT 'assistant-'||lower(hex(randomblob(16))),0 FROM mcp_session_authority WHERE singleton=1;
INSERT INTO assistant_display_bindings SELECT a.assistant_id,m.assistant_session_id,1,0 FROM logical_assistants a,mcp_session_authority m WHERE m.singleton=1;
INSERT INTO assistant_session_members SELECT display_session_id,assistant_id,0 FROM assistant_display_bindings;
INSERT INTO assistant_session_members SELECT DISTINCT s.session_id,b.assistant_id,0 FROM assistant_sources s,assistant_display_bindings b WHERE s.kind='owner_ui' AND NOT EXISTS(SELECT 1 FROM assistant_session_members m WHERE m.session_id=s.session_id);
CREATE TABLE assistant_task_owners (task_id TEXT PRIMARY KEY REFERENCES tasks(id),assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id));
INSERT INTO assistant_task_owners SELECT t.id,m.assistant_id FROM tasks t JOIN assistant_session_members m ON m.session_id=t.session_id;
CREATE TRIGGER assistant_task_owner_insert AFTER INSERT ON tasks BEGIN INSERT INTO assistant_task_owners SELECT NEW.id,m.assistant_id FROM assistant_session_members m WHERE m.session_id=NEW.session_id AND NEW.session_id=(SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1); END;
CREATE TRIGGER assistant_task_owner_immutable BEFORE UPDATE ON assistant_task_owners BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TRIGGER assistant_task_owner_retained BEFORE DELETE ON assistant_task_owners BEGIN SELECT RAISE(ABORT,'retained_assistant_object_owner'); END;
CREATE TRIGGER assistant_task_owner_no_replace BEFORE INSERT ON assistant_task_owners WHEN EXISTS(SELECT 1 FROM assistant_task_owners WHERE task_id=NEW.task_id) BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TABLE assistant_material_owners (material_id TEXT PRIMARY KEY REFERENCES materials(material_id),assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id));
INSERT INTO assistant_material_owners SELECT t.material_id,m.assistant_id FROM materials t JOIN assistant_session_members m ON m.session_id=t.session_id;
CREATE TRIGGER assistant_material_owner_insert AFTER INSERT ON materials BEGIN INSERT INTO assistant_material_owners SELECT NEW.material_id,m.assistant_id FROM assistant_session_members m WHERE m.session_id=NEW.session_id AND NEW.session_id=(SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1); END;
CREATE TRIGGER assistant_material_owner_immutable BEFORE UPDATE ON assistant_material_owners BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TRIGGER assistant_material_owner_retained BEFORE DELETE ON assistant_material_owners BEGIN SELECT RAISE(ABORT,'retained_assistant_object_owner'); END;
CREATE TRIGGER assistant_material_owner_no_replace BEFORE INSERT ON assistant_material_owners WHEN EXISTS(SELECT 1 FROM assistant_material_owners WHERE material_id=NEW.material_id) BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TABLE assistant_input_owners (input_id TEXT PRIMARY KEY REFERENCES assistant_inputs(input_id),assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id));
INSERT INTO assistant_input_owners SELECT t.input_id,m.assistant_id FROM assistant_inputs t JOIN assistant_session_members m ON m.session_id=t.session_id;
CREATE TRIGGER assistant_input_owner_insert AFTER INSERT ON assistant_inputs BEGIN INSERT INTO assistant_input_owners SELECT NEW.input_id,o.assistant_id FROM assistant_triggers t JOIN assistant_source_owners o ON o.source_id=t.source_id WHERE t.trigger_id=NEW.trigger_id; END;
CREATE TRIGGER assistant_input_owner_immutable BEFORE UPDATE ON assistant_input_owners BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TRIGGER assistant_input_owner_retained BEFORE DELETE ON assistant_input_owners BEGIN SELECT RAISE(ABORT,'retained_assistant_object_owner'); END;
CREATE TRIGGER assistant_input_owner_no_replace BEFORE INSERT ON assistant_input_owners WHEN EXISTS(SELECT 1 FROM assistant_input_owners WHERE input_id=NEW.input_id) BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TABLE assistant_source_owners (source_id TEXT PRIMARY KEY REFERENCES assistant_sources(source_id),assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id));
INSERT INTO assistant_source_owners SELECT t.source_id,m.assistant_id FROM assistant_sources t JOIN assistant_session_members m ON m.session_id=t.session_id;
CREATE TRIGGER assistant_source_owner_insert AFTER INSERT ON assistant_sources BEGIN INSERT INTO assistant_source_owners SELECT NEW.source_id,m.assistant_id FROM assistant_session_members m WHERE m.session_id=NEW.session_id AND NEW.session_id=(SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1); END;
CREATE TRIGGER assistant_source_owner_immutable BEFORE UPDATE ON assistant_source_owners BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TRIGGER assistant_source_owner_retained BEFORE DELETE ON assistant_source_owners BEGIN SELECT RAISE(ABORT,'retained_assistant_object_owner'); END;
CREATE TRIGGER assistant_source_owner_no_replace BEFORE INSERT ON assistant_source_owners WHEN EXISTS(SELECT 1 FROM assistant_source_owners WHERE source_id=NEW.source_id) BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TABLE assistant_projection_owners (projection_id TEXT PRIMARY KEY REFERENCES assistant_projection_outbox(projection_id),assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id));
INSERT INTO assistant_projection_owners SELECT t.projection_id,m.assistant_id FROM assistant_projection_outbox t JOIN assistant_session_members m ON m.session_id=t.session_id;
CREATE TRIGGER assistant_projection_owner_insert AFTER INSERT ON assistant_projection_outbox BEGIN INSERT INTO assistant_projection_owners SELECT NEW.projection_id,o.assistant_id FROM assistant_input_owners o WHERE o.input_id=NEW.input_id; END;
CREATE TRIGGER assistant_projection_owner_immutable BEFORE UPDATE ON assistant_projection_owners BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TRIGGER assistant_projection_owner_retained BEFORE DELETE ON assistant_projection_owners BEGIN SELECT RAISE(ABORT,'retained_assistant_object_owner'); END;
CREATE TRIGGER assistant_projection_owner_no_replace BEFORE INSERT ON assistant_projection_owners WHEN EXISTS(SELECT 1 FROM assistant_projection_owners WHERE projection_id=NEW.projection_id) BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TABLE assistant_router_owners (router_id TEXT PRIMARY KEY REFERENCES router_epochs(epoch_id),assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id));
INSERT INTO assistant_router_owners SELECT t.epoch_id,m.assistant_id FROM router_epochs t JOIN assistant_session_members m ON m.session_id=t.source_session_id;
CREATE TRIGGER assistant_router_owner_insert AFTER INSERT ON router_epochs BEGIN INSERT INTO assistant_router_owners SELECT NEW.epoch_id,m.assistant_id FROM assistant_session_members m WHERE m.session_id=NEW.source_session_id AND NEW.source_session_id=(SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1); END;
CREATE TRIGGER assistant_router_owner_immutable BEFORE UPDATE ON assistant_router_owners BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TRIGGER assistant_router_owner_retained BEFORE DELETE ON assistant_router_owners BEGIN SELECT RAISE(ABORT,'retained_assistant_object_owner'); END;
CREATE TRIGGER assistant_router_owner_no_replace BEFORE INSERT ON assistant_router_owners WHEN EXISTS(SELECT 1 FROM assistant_router_owners WHERE router_id=NEW.router_id) BEGIN SELECT RAISE(ABORT,'immutable_assistant_object_owner'); END;
CREATE TABLE assistant_projection_deliveries (
 projection_id TEXT NOT NULL REFERENCES assistant_projection_outbox(projection_id),display_session_id TEXT NOT NULL,assistant_id TEXT NOT NULL REFERENCES logical_assistants(assistant_id),
 message_id TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL,projected_at INTEGER,PRIMARY KEY(projection_id,display_session_id)
);
INSERT INTO assistant_projection_deliveries SELECT p.projection_id,p.session_id,o.assistant_id,p.message_id,p.created_at,p.projected_at FROM assistant_projection_outbox p JOIN assistant_projection_owners o ON o.projection_id=p.projection_id;
DROP TRIGGER assistant_rebind_requires_settled;
DROP TRIGGER runtime_rebind_requires_settled;
DROP TRIGGER assistant_rebind_requires_sources_settled;
CREATE TRIGGER assistant_identity_authority_guard BEFORE UPDATE OF assistant_session_id ON mcp_session_authority
 WHEN NOT EXISTS(SELECT 1 FROM assistant_display_bindings WHERE display_session_id=NEW.assistant_session_id)
 BEGIN SELECT RAISE(ABORT,'assistant_identity_rebind_required'); END;
CREATE TRIGGER assistant_identity_initial_bind AFTER INSERT ON mcp_session_authority
 BEGIN
 INSERT INTO logical_assistants SELECT 'assistant-'||lower(hex(randomblob(16))),0 WHERE NOT EXISTS(SELECT 1 FROM assistant_display_bindings);
 INSERT INTO assistant_display_bindings SELECT assistant_id,NEW.assistant_session_id,1,0 FROM logical_assistants WHERE NOT EXISTS(SELECT 1 FROM assistant_display_bindings);
 INSERT INTO assistant_session_members SELECT NEW.assistant_session_id,assistant_id,0 FROM assistant_display_bindings WHERE display_session_id=NEW.assistant_session_id AND NOT EXISTS(SELECT 1 FROM assistant_session_members WHERE session_id=NEW.assistant_session_id);
 END;
CREATE TRIGGER assistant_member_immutable BEFORE UPDATE ON assistant_session_members BEGIN SELECT RAISE(ABORT,'immutable_assistant_member'); END;
CREATE TRIGGER assistant_member_retained BEFORE DELETE ON assistant_session_members BEGIN SELECT RAISE(ABORT,'retained_assistant_member'); END;
CREATE TRIGGER assistant_member_no_replace BEFORE INSERT ON assistant_session_members WHEN EXISTS(SELECT 1 FROM assistant_session_members WHERE session_id=NEW.session_id) BEGIN SELECT RAISE(ABORT,'immutable_assistant_member'); END;
CREATE TRIGGER assistant_binding_receipt_immutable BEFORE UPDATE ON assistant_binding_receipts BEGIN SELECT RAISE(ABORT,'immutable_assistant_binding_receipt'); END;
CREATE TRIGGER assistant_binding_receipt_retained BEFORE DELETE ON assistant_binding_receipts BEGIN SELECT RAISE(ABORT,'retained_assistant_binding_receipt'); END;
CREATE TRIGGER assistant_binding_receipt_no_replace BEFORE INSERT ON assistant_binding_receipts WHEN EXISTS(SELECT 1 FROM assistant_binding_receipts WHERE request_key=NEW.request_key) BEGIN SELECT RAISE(ABORT,'immutable_assistant_binding_receipt'); END;
CREATE TRIGGER assistant_binding_identity BEFORE UPDATE ON assistant_display_bindings WHEN NEW.assistant_id IS NOT OLD.assistant_id OR NEW.revision<>OLD.revision+1 BEGIN SELECT RAISE(ABORT,'immutable_assistant_binding'); END;
CREATE TRIGGER assistant_binding_retained BEFORE DELETE ON assistant_display_bindings BEGIN SELECT RAISE(ABORT,'retained_assistant_binding'); END;
CREATE TRIGGER assistant_projection_delivery_identity BEFORE UPDATE ON assistant_projection_deliveries WHEN NEW.projection_id IS NOT OLD.projection_id OR NEW.display_session_id IS NOT OLD.display_session_id OR NEW.assistant_id IS NOT OLD.assistant_id OR NEW.message_id IS NOT OLD.message_id OR NEW.created_at IS NOT OLD.created_at OR (OLD.projected_at IS NOT NULL AND NEW.projected_at IS NOT OLD.projected_at) BEGIN SELECT RAISE(ABORT,'immutable_projection_delivery'); END;
CREATE TRIGGER assistant_projection_delivery_retained BEFORE DELETE ON assistant_projection_deliveries BEGIN SELECT RAISE(ABORT,'retained_projection_delivery'); END;
CREATE TRIGGER assistant_projection_delivery_no_replace BEFORE INSERT ON assistant_projection_deliveries WHEN EXISTS(SELECT 1 FROM assistant_projection_deliveries WHERE (projection_id=NEW.projection_id AND display_session_id=NEW.display_session_id) OR message_id=NEW.message_id) BEGIN SELECT RAISE(ABORT,'immutable_projection_delivery'); END;

CREATE TABLE assistant_active_routers (assistant_id TEXT PRIMARY KEY REFERENCES logical_assistants(assistant_id),epoch_id TEXT NOT NULL UNIQUE REFERENCES router_epochs(epoch_id));
INSERT INTO assistant_active_routers SELECT assistant_id,epoch_id FROM (SELECT o.assistant_id,e.epoch_id,row_number() OVER(PARTITION BY o.assistant_id ORDER BY (e.source_session_id=(SELECT assistant_session_id FROM mcp_session_authority WHERE singleton=1)) DESC,e.created_at DESC,e.epoch_id) n FROM router_epochs e JOIN assistant_router_owners o ON o.router_id=e.epoch_id WHERE e.state='active') WHERE n=1;
UPDATE router_epochs SET state='closed',closed_at=COALESCE(closed_at,0) WHERE state='active' AND epoch_id NOT IN (SELECT epoch_id FROM assistant_active_routers);
CREATE TRIGGER assistant_router_single_active AFTER INSERT ON assistant_router_owners WHEN (SELECT state FROM router_epochs WHERE epoch_id=NEW.router_id)='active' BEGIN INSERT INTO assistant_active_routers VALUES(NEW.assistant_id,NEW.router_id); END;
CREATE TRIGGER assistant_router_active_closed AFTER UPDATE OF state ON router_epochs WHEN NEW.state<>'active' AND OLD.state='active' BEGIN DELETE FROM assistant_active_routers WHERE epoch_id=NEW.epoch_id; END;
CREATE TRIGGER assistant_task_source_fixed BEFORE UPDATE OF session_id ON tasks WHEN NEW.session_id IS NOT OLD.session_id AND EXISTS(SELECT 1 FROM assistant_task_owners WHERE task_id=OLD.id) BEGIN SELECT RAISE(ABORT,'immutable_assistant_task_source'); END;
CREATE TRIGGER assistant_material_source_fixed BEFORE UPDATE OF session_id ON materials WHEN NEW.session_id IS NOT OLD.session_id AND EXISTS(SELECT 1 FROM assistant_material_owners WHERE material_id=OLD.material_id) BEGIN SELECT RAISE(ABORT,'immutable_assistant_material_source'); END;
CREATE TRIGGER assistant_input_source_fixed BEFORE UPDATE OF session_id,trigger_id ON assistant_inputs WHEN (NEW.session_id IS NOT OLD.session_id OR NEW.trigger_id IS NOT OLD.trigger_id) AND EXISTS(SELECT 1 FROM assistant_input_owners WHERE input_id=OLD.input_id) BEGIN SELECT RAISE(ABORT,'immutable_assistant_input_source'); END;
CREATE TRIGGER assistant_thread_source_fixed BEFORE UPDATE OF source_id,task_id ON assistant_threads WHEN NEW.source_id IS NOT OLD.source_id OR NEW.task_id IS NOT OLD.task_id BEGIN SELECT RAISE(ABORT,'immutable_assistant_thread_source'); END;
CREATE TRIGGER logical_assistant_immutable BEFORE UPDATE ON logical_assistants BEGIN SELECT RAISE(ABORT,'immutable_logical_assistant'); END;
CREATE TRIGGER logical_assistant_retained BEFORE DELETE ON logical_assistants BEGIN SELECT RAISE(ABORT,'retained_logical_assistant'); END;
CREATE TRIGGER logical_assistant_no_replace BEFORE INSERT ON logical_assistants WHEN EXISTS(SELECT 1 FROM logical_assistants WHERE assistant_id=NEW.assistant_id) BEGIN SELECT RAISE(ABORT,'immutable_logical_assistant'); END;

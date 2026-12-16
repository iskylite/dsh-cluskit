-- Round 5 config management closure: gate recheck audit, global default stage switches, per-asset template choice
ALTER TABLE config_update_gates ADD COLUMN last_check_at INTEGER;
ALTER TABLE config_update_gates ADD COLUMN last_check_reason TEXT;

CREATE TABLE config_global_stage_switches (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  outband INTEGER NOT NULL DEFAULT 1 CHECK(outband IN (0,1)),
  inband INTEGER NOT NULL DEFAULT 1 CHECK(inband IN (0,1)),
  benchmark INTEGER NOT NULL DEFAULT 1 CHECK(benchmark IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  updated_at INTEGER NOT NULL
) STRICT;
INSERT INTO config_global_stage_switches(singleton,outband,inband,benchmark,revision,updated_at) VALUES(1,1,1,1,1,0);

CREATE TABLE config_asset_template_choices (
  object_ref TEXT PRIMARY KEY REFERENCES ops_assets(object_ref) ON DELETE CASCADE,
  template_id TEXT NOT NULL,
  template_version INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'intake.template',
  chosen_at INTEGER NOT NULL,
  FOREIGN KEY(template_id,template_version) REFERENCES debug_bundle_templates(template_id,version)
) STRICT;

CREATE TABLE assistant_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
ALTER TABLE ops_assets ADD COLUMN manual_owner TEXT;
ALTER TABLE ops_assets ADD COLUMN manual_note TEXT;

-- The edition exists before a first network attempt, even in backups made
-- before evaluation. Restoring an old backup must never imply "never sent".
CREATE TABLE rsi_replay_editions (
 edition_id TEXT NOT NULL PRIMARY KEY,
 proposal_id TEXT NOT NULL REFERENCES skill_proposals(proposal_id),
 revision INTEGER NOT NULL CHECK(revision>0),
 generation INTEGER CHECK(generation>0),
 basis TEXT CHECK(length(basis)=64),
 total INTEGER CHECK(total BETWEEN 3 AND 72 AND total%3=0),
 started_at INTEGER,
 UNIQUE(proposal_id,revision),
 CHECK((basis IS NULL)=(started_at IS NULL) AND (total IS NULL)=(basis IS NULL))
);
-- An interrupted pre-39 replay did not leave per-arm evidence. Keep prior
-- reports and signatures intact but do not infer a safe retry from their absence.
INSERT INTO rsi_replay_editions(edition_id,proposal_id,revision)
 SELECT lower(hex(randomblob(16))),proposal_id,revision FROM skill_proposals
 WHERE status IN ('pending_eval','ready_to_sign','rejected');
CREATE TRIGGER rsi_replay_begin AFTER INSERT ON skill_proposals
 WHEN NEW.status='pending_eval'
 BEGIN
  INSERT INTO rsi_replay_editions(edition_id,proposal_id,revision,generation)
   SELECT lower(hex(randomblob(16))),NEW.proposal_id,NEW.revision,recovery_generation FROM runtime_state WHERE singleton=1;
 END;
CREATE TRIGGER rsi_replay_next AFTER UPDATE ON skill_proposals
 WHEN NEW.status IN ('ready_to_sign','rejected')
 BEGIN
  INSERT INTO rsi_replay_editions(edition_id,proposal_id,revision,generation)
   SELECT lower(hex(randomblob(16))),NEW.proposal_id,NEW.revision,recovery_generation FROM runtime_state WHERE singleton=1;
 END;
CREATE TRIGGER rsi_replay_freeze BEFORE UPDATE ON rsi_replay_editions
 WHEN OLD.basis IS NOT NULL OR NEW.basis IS NULL OR OLD.generation IS NULL
 OR OLD.edition_id IS NOT NEW.edition_id OR OLD.proposal_id IS NOT NEW.proposal_id
 OR OLD.revision IS NOT NEW.revision OR OLD.generation IS NOT NEW.generation
 BEGIN SELECT RAISE(ABORT,'rsi_replay_basis_changed'); END;
CREATE TRIGGER rsi_replay_retain BEFORE DELETE ON rsi_replay_editions
 BEGIN SELECT RAISE(ABORT,'retained_replay_edition'); END;
CREATE TRIGGER rsi_replay_no_replace BEFORE INSERT ON rsi_replay_editions
 WHEN EXISTS(SELECT 1 FROM rsi_replay_editions WHERE edition_id=NEW.edition_id OR (proposal_id=NEW.proposal_id AND revision=NEW.revision))
 BEGIN SELECT RAISE(ABORT,'retained_replay_edition'); END;

-- Local attempt IDs are not provider idempotency keys. No raw input/output.
-- A committed reservation without a score is unresolved, never a retry lease.
CREATE TABLE rsi_replay_arms (
 attempt_id TEXT NOT NULL PRIMARY KEY,
 edition_id TEXT NOT NULL REFERENCES rsi_replay_editions(edition_id),
 case_index INTEGER NOT NULL CHECK(case_index BETWEEN 0 AND 23),
 arm TEXT NOT NULL CHECK(arm IN ('A','B','C')),
 prompt_sha256 TEXT NOT NULL CHECK(length(prompt_sha256)=64),
 controls_sha256 TEXT NOT NULL CHECK(length(controls_sha256)=64),
 reserved_at INTEGER NOT NULL,
 score_json TEXT CHECK(json_valid(score_json)),
 UNIQUE(edition_id,case_index,arm)
);
CREATE TRIGGER rsi_replay_score_once BEFORE UPDATE ON rsi_replay_arms
 WHEN OLD.score_json IS NOT NULL OR NEW.score_json IS NULL OR OLD.attempt_id IS NOT NEW.attempt_id
 OR OLD.edition_id IS NOT NEW.edition_id OR OLD.case_index IS NOT NEW.case_index
 OR OLD.arm IS NOT NEW.arm OR OLD.prompt_sha256 IS NOT NEW.prompt_sha256
 OR OLD.controls_sha256 IS NOT NEW.controls_sha256 OR OLD.reserved_at IS NOT NEW.reserved_at
 BEGIN SELECT RAISE(ABORT,'immutable_replay_attempt'); END;
CREATE TRIGGER rsi_replay_attempt_retain BEFORE DELETE ON rsi_replay_arms
 BEGIN SELECT RAISE(ABORT,'retained_replay_attempt'); END;
CREATE TRIGGER rsi_replay_attempt_once BEFORE INSERT ON rsi_replay_arms
 WHEN NEW.score_json IS NOT NULL OR EXISTS(SELECT 1 FROM rsi_replay_arms WHERE attempt_id=NEW.attempt_id
   OR (edition_id=NEW.edition_id AND (controls_sha256<>NEW.controls_sha256 OR score_json IS NULL OR (case_index=NEW.case_index AND arm=NEW.arm))))
 BEGIN SELECT RAISE(ABORT,'rsi_replay_unresolved'); END;

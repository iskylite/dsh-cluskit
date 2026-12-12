-- Permit an exact, current read-only stability refresh for an already activated incident recovery.
DROP TRIGGER incident_advance_guard;
CREATE TRIGGER incident_advance_guard
BEFORE UPDATE ON incidents
WHEN NOT EXISTS(SELECT 1 FROM incident_qualification WHERE incident_id=OLD.incident_id)
  OR OLD.incident_id IS NOT NEW.incident_id OR OLD.task_id IS NOT NEW.task_id OR OLD.target_ref IS NOT NEW.target_ref
  OR OLD.created_at IS NOT NEW.created_at OR OLD.status='closed' OR OLD.parts_replaced>NEW.parts_replaced
  OR NEW.revision<>OLD.revision+1
  OR NOT (
    (OLD.current_step=1 AND NEW.current_step IN (1,2) AND NEW.status='open')
    OR (OLD.current_step=2 AND ((NEW.current_step=2 AND NEW.status='open') OR (NEW.current_step=3 AND NEW.status='maintenance')))
    OR (OLD.current_step=3 AND ((NEW.current_step=3 AND NEW.status='maintenance') OR (NEW.current_step=4 AND NEW.status='recheck_pending')))
    OR (OLD.current_step=4 AND ((NEW.current_step=4 AND NEW.status='recheck_pending') OR (NEW.current_step=5 AND NEW.status='recheck_pending')))
    OR (OLD.current_step=5 AND ((NEW.current_step=4 AND NEW.status='recheck_pending') OR (NEW.current_step=5 AND NEW.status='closed')))
    OR (OLD.current_step IN (4,5) AND NEW.current_step=3 AND NEW.status='maintenance' AND NEW.parts_replaced=1
     AND EXISTS(SELECT 1 FROM incident_commands c JOIN runtime_state s ON s.singleton=1
       WHERE c.incident_id=NEW.incident_id AND c.revision=NEW.revision AND c.action='replace'
         AND c.generation=s.recovery_generation AND s.recovery_quarantine=0))
  )
  OR (NEW.parts_replaced<>OLD.parts_replaced AND NEW.current_step<>3)
  OR (NEW.current_step<5 AND NEW.nhc_evidence_id IS NOT NULL)
  OR (NEW.current_step=5 AND NOT EXISTS(
    SELECT 1 FROM incident_qualification q JOIN incident_rechecks r ON r.attempt_id=q.recheck_attempt_id
    JOIN nhc_evidences n ON r.evidence_id=n.evidence_id
    JOIN nhc_evidence_bindings b ON b.evidence_id=n.evidence_id AND b.generation=r.generation AND b.wire_digest=n.evidence_sha256
    JOIN nhc_checks k ON k.check_id=b.check_id AND k.request_key=r.request_key AND k.generation=r.generation
      AND k.target_ref=n.target_ref AND k.evidence_id=n.evidence_id
    JOIN mcp_connection_calls m ON m.call_id=k.check_id AND m.call_id=n.evidence_call_id AND m.connection_id=k.connection_id
      AND m.connection_revision=k.connection_revision AND m.status='ok' AND m.outcome_unknown=0
      AND m.tool_name='nhc' AND m.session_id='@independent-nhc'
    JOIN runtime_state s ON s.singleton=1
    WHERE q.incident_id=NEW.incident_id AND r.incident_id=NEW.incident_id AND n.evidence_id=NEW.nhc_evidence_id
      AND r.outcome='healthy' AND n.health='healthy' AND n.target_ref=NEW.target_ref
      AND r.generation=s.recovery_generation AND s.recovery_quarantine=0
      AND n.checked_at>=r.started_at AND n.checked_at<=NEW.updated_at
      AND (n.expires_at>NEW.updated_at OR (NEW.status='closed' AND OLD.current_step=5 AND q.previous_state='in_service' AND EXISTS(
       SELECT 1 FROM incident_commands c
       JOIN serving_plans p ON p.serving_plan_id=json_extract(c.detail_json,'$.recovery.servingPlanId')
       JOIN serving_owner_receipts h ON h.kind='incident_requalification_handoff'
        AND h.request_key=json_extract(p.plan_json,'$.incidentRecovery.handoffKey')
       JOIN pod_deliveries pd ON pd.delivery_id=p.delivery_id AND pd.stage='activated'
       JOIN asset_lifecycle_receipts l ON l.evidence_ref='serving-plan:'||p.serving_plan_id
        AND l.object_ref=p.target_ref AND l.to_state='in_service' AND l.created_at=pd.activated_at
       JOIN ops_assets a ON a.object_ref=p.target_ref AND a.lifecycle_state='in_service'
       JOIN serving_steps ss ON ss.serving_plan_id=p.serving_plan_id AND ss.object_ref=p.target_ref AND ss.kind='online' AND ss.state='completed'
       JOIN serving_verifications v ON v.step_id=ss.step_id AND v.object_ref=p.target_ref AND v.serving_plan_id=p.serving_plan_id
       JOIN ops_operations o ON o.operation_id=ss.operation_id AND o.generation=s.recovery_generation AND o.effect_state='completed'
       JOIN ops_effect_receipts e ON e.operation_id=o.operation_id AND e.generation=o.generation AND e.provider_id=o.provider_id
        AND e.request_key=o.request_key AND e.remote_job_id=o.remote_job_id AND e.remote_exit_verified=1
        AND e.remote_execution_state='EXITED' AND e.outcome='completed'
       WHERE c.incident_id=NEW.incident_id AND c.revision=NEW.revision AND c.action='close' AND c.generation=s.recovery_generation
        AND json_extract(c.detail_json,'$.recovery.lifecycleReceiptId')=l.receipt_id
        AND EXISTS(SELECT 1 FROM json_each(c.detail_json,'$.recovery.evidenceRefs') WHERE value='serving-verification:'||v.verification_id)
        AND EXISTS(SELECT 1 FROM json_each(c.detail_json,'$.recovery.evidenceRefs') WHERE value='ops-effect-receipt:'||e.receipt_id)
        AND p.scope_kind='node' AND p.target_ref=NEW.target_ref AND p.state='activated' AND p.generation=s.recovery_generation
        AND json_extract(h.result_json,'$.incidentId')=OLD.incident_id
        AND json_extract(h.result_json,'$.incidentRevision')=OLD.revision
        AND json_extract(h.result_json,'$.incidentTaskId')=OLD.task_id
        AND json_extract(h.result_json,'$.recheckAttemptId')=r.attempt_id
        AND json_extract(h.result_json,'$.evidenceId')=n.evidence_id
        AND json_extract(h.result_json,'$.generation')=s.recovery_generation
        AND json_extract(h.result_json,'$.targetRef')=a.object_ref
        AND json_extract(h.result_json,'$.physicalKey')=a.physical_key
        AND n.checked_at<=h.created_at AND h.created_at<n.expires_at AND h.created_at<p.created_at
        AND e.received_at>=p.created_at AND v.window_started_at>=e.received_at
        AND pd.activated_at<=NEW.updated_at AND v.window_completed_at<=NEW.updated_at
        AND ((
         v.window_completed_at<=pd.activated_at AND v.recorded_at<=pd.activated_at
         AND NOT EXISTS(SELECT 1 FROM serving_owner_receipts rq WHERE rq.kind='incident_recovery_probe_request' AND json_extract(rq.result_json,'$.servingPlanId')=p.serving_plan_id)
        ) OR EXISTS(
         SELECT 1 FROM serving_owner_receipts rq JOIN serving_owner_receipts rs ON rs.request_key='probe-result:'||rq.request_key
         WHERE rq.kind='incident_recovery_probe_request' AND rs.kind='incident_recovery_probe_result'
          AND json_extract(rq.result_json,'$.servingPlanId')=p.serving_plan_id AND json_extract(rq.result_json,'$.incidentId')=NEW.incident_id
          AND rq.created_at>=pd.activated_at AND v.window_started_at>=rq.created_at
          AND json_extract(rs.result_json,'$.state')='verified' AND json_extract(rs.result_json,'$.verificationId')=v.verification_id
          AND v.recorded_at<=rs.created_at AND rs.created_at<=NEW.updated_at
          AND EXISTS(SELECT 1 FROM serving_verifications a WHERE a.step_id=ss.step_id AND a.serving_plan_id=p.serving_plan_id
           AND a.window_started_at>=e.received_at AND a.window_completed_at<=pd.activated_at AND a.recorded_at<=pd.activated_at
           AND a.window_completed_at-a.window_started_at>=json_extract(p.plan_json,'$.profile.stabilityWindowMs'))
          AND NOT EXISTS(SELECT 1 FROM serving_owner_receipts newer WHERE newer.kind=rq.kind AND newer.rowid>rq.rowid
           AND json_extract(newer.result_json,'$.servingPlanId')=p.serving_plan_id)
        ))
        AND NEW.updated_at-v.window_completed_at<=json_extract(p.plan_json,'$.profile.maxSampleAgeMs')
        AND v.window_completed_at-v.window_started_at>=json_extract(p.plan_json,'$.profile.stabilityWindowMs')
        AND NOT EXISTS(SELECT 1 FROM physical_holds ph WHERE ph.released_at IS NULL AND (ph.object_ref=a.object_ref OR ph.physical_key=a.physical_key))
      )))
      AND (NEW.status<>'closed' OR EXISTS(SELECT 1 FROM incident_commands c
        WHERE c.incident_id=NEW.incident_id AND c.action='close' AND c.revision=NEW.revision AND c.generation=s.recovery_generation))
  ))
BEGIN SELECT RAISE(ABORT,'invalid_incident_transition'); END;

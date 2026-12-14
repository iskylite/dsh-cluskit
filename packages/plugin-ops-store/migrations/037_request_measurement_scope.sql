-- Earlier records cannot reliably distinguish native bodies from Pi envelopes.
ALTER TABLE rsi_transport_proofs ADD COLUMN measurement_scope TEXT NOT NULL DEFAULT 'legacy'
 CHECK(measurement_scope IN ('legacy','native-base','dsh-envelope','native-body'));

CREATE TABLE xcenter_native_handoffs (
 id uuid PRIMARY KEY,
 verifier_hash text NOT NULL,
 opened boolean NOT NULL DEFAULT false,
 expires_at timestamptz NOT NULL
);
CREATE INDEX xcenter_handoff_expiry ON xcenter_native_handoffs(expires_at);
ALTER TABLE xcenter_login_attempts ADD COLUMN native_handoff uuid
 REFERENCES xcenter_native_handoffs ON DELETE CASCADE;

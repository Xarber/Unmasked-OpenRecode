ALTER TABLE sessions ADD COLUMN persistent boolean NOT NULL DEFAULT true;
CREATE TABLE xcenter_session_grants (
 session_id uuid PRIMARY KEY REFERENCES sessions ON DELETE CASCADE,
 credentials text NOT NULL,
 access_expires_at timestamptz NOT NULL,
 claimed_at timestamptz
);

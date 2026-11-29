-- Enterprise session security: stable sessions, known devices, a security
-- audit trail and single-use emailed security links.
-- Additive only. Existing refresh_tokens rows keep working; every active
-- refresh-token family is backfilled as a session whose id is the family id.

CREATE TABLE IF NOT EXISTS user_devices (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id           uuid NOT NULL,
    device_hash       text NOT NULL,
    browser           text,
    os                text,
    device_type       text,
    last_ip_address   text,
    city              text,
    country           text,
    mfa_trusted_until timestamptz(6),
    first_seen_at     timestamptz(6) NOT NULL DEFAULT now(),
    last_seen_at      timestamptz(6) NOT NULL DEFAULT now(),
    CONSTRAINT user_devices_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_devices_user_hash ON user_devices (user_id, device_hash);
CREATE INDEX IF NOT EXISTS idx_user_devices_user_seen ON user_devices (user_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS user_sessions (
    id               uuid PRIMARY KEY,
    user_id          uuid NOT NULL,
    device_id        uuid,
    auth_method      text NOT NULL DEFAULT 'password',
    mfa_verified     boolean NOT NULL DEFAULT false,
    user_agent       text,
    browser          text,
    browser_version  text,
    os               text,
    os_version       text,
    device_type      text,
    ip_address       text,
    last_ip_address  text,
    city             text,
    region           text,
    country          text,
    country_code     text,
    created_at       timestamptz(6) NOT NULL DEFAULT now(),
    last_seen_at     timestamptz(6) NOT NULL DEFAULT now(),
    expires_at       timestamptz(6) NOT NULL,
    revoked_at       timestamptz(6),
    revoked_reason   text,
    revoked_by       uuid,
    CONSTRAINT user_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT user_sessions_device_id_fkey FOREIGN KEY (device_id) REFERENCES user_devices(id) ON DELETE SET NULL ON UPDATE NO ACTION
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active ON user_sessions (user_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_user_sessions_device ON user_sessions (device_id);

CREATE TABLE IF NOT EXISTS security_events (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL,
    session_id   uuid,
    type         text NOT NULL,
    ip_address   text,
    user_agent   text,
    browser      text,
    os           text,
    device_type  text,
    city         text,
    country      text,
    metadata     jsonb,
    created_at   timestamptz(6) NOT NULL DEFAULT now(),
    CONSTRAINT security_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE INDEX IF NOT EXISTS idx_security_events_user_time ON security_events (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_security_events_time ON security_events (created_at);

CREATE TABLE IF NOT EXISTS security_action_tokens (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL,
    session_id  uuid,
    purpose     text NOT NULL,
    token_hash  text NOT NULL,
    expires_at  timestamptz(6) NOT NULL,
    used_at     timestamptz(6),
    created_at  timestamptz(6) NOT NULL DEFAULT now(),
    CONSTRAINT security_action_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX IF NOT EXISTS security_action_tokens_token_hash_key ON security_action_tokens (token_hash);
CREATE INDEX IF NOT EXISTS idx_security_action_tokens_user ON security_action_tokens (user_id, purpose);
CREATE INDEX IF NOT EXISTS idx_security_action_tokens_expires ON security_action_tokens (expires_at);

-- Backfill: one session per refresh-token family that still has a live token.
-- The absolute lifetime starts from the family's first sign-in (30 days) but
-- never ends before its live refresh token does, so nobody is signed out by
-- this deploy.
INSERT INTO user_sessions (id, user_id, user_agent, ip_address, last_ip_address, created_at, last_seen_at, expires_at)
SELECT f.family_id, f.user_id, latest.device_hint, first_tok.ip_address, latest.ip_address,
       f.first_created, f.last_seen, GREATEST(f.first_created + interval '30 days', f.live_expires)
FROM (
    SELECT family_id, user_id,
           COALESCE(MIN(created_at), now()) AS first_created,
           COALESCE(MAX(COALESCE(last_used_at, created_at)), now()) AS last_seen,
           MAX(expires_at) FILTER (WHERE is_revoked = false) AS live_expires
    FROM refresh_tokens
    GROUP BY family_id, user_id
    HAVING bool_or(is_revoked = false AND expires_at > now())
) f
JOIN LATERAL (
    SELECT device_hint, ip_address FROM refresh_tokens r
    WHERE r.family_id = f.family_id AND r.is_revoked = false
    ORDER BY COALESCE(r.last_used_at, r.created_at) DESC NULLS LAST LIMIT 1
) latest ON true
JOIN LATERAL (
    SELECT ip_address FROM refresh_tokens r
    WHERE r.family_id = f.family_id
    ORDER BY r.created_at ASC NULLS LAST LIMIT 1
) first_tok ON true
ON CONFLICT (id) DO NOTHING;

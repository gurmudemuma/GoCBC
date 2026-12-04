-- Refresh Tokens Table
-- Stores refresh tokens for JWT token refresh mechanism
-- Enables secure token rotation and revocation per device/session

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id SERIAL PRIMARY KEY,
  token_id VARCHAR(100) UNIQUE NOT NULL, -- JTI (JWT ID) for the refresh token
  user_id INTEGER NOT NULL,
  token_hash VARCHAR(255) NOT NULL, -- SHA-256 hash of the refresh token
  expires_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  revoked_at TIMESTAMP, -- NULL if active, timestamp if revoked
  device_info JSONB, -- Browser, OS, IP address for session fingerprinting
  last_used_at TIMESTAMP, -- Track when this refresh token was last used
  
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Create indexes separately (PostgreSQL syntax)
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_token_id ON refresh_tokens(token_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_expires ON refresh_tokens(expires_at);

-- Partial index for active tokens only (PostgreSQL partial index syntax)
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_active ON refresh_tokens(user_id, revoked_at) WHERE revoked_at IS NULL;

-- Migration audit (create table if it doesn't exist)
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  description TEXT NOT NULL,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO schema_migrations (version, description) 
VALUES (24, 'Create refresh_tokens table for secure token rotation')
ON CONFLICT (version) DO NOTHING;

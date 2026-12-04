# HttpOnly Cookie Authentication Implementation Guide

## Overview

The GoCBC system now supports **dual authentication modes**:

1. **Legacy JWT Mode** (Default) - Bearer tokens in Authorization headers
2. **Cookie Mode** (Enhanced Security) - HttpOnly cookies with refresh tokens

## Security Benefits of Cookie Mode

### HttpOnly Cookies
- **XSS Protection**: Tokens stored in HttpOnly cookies cannot be accessed by JavaScript
- **CSRF Protection**: SameSite=strict prevents cross-site request forgery
- **Automatic Management**: Browser handles cookie lifecycle automatically

### Token Refresh Mechanism
- **Short-lived Access Tokens**: 15 minutes (reduces window of token theft)
- **Long-lived Refresh Tokens**: 7 days (reduces frequent re-authentication)
- **Automatic Rotation**: Each refresh generates new tokens and revokes old ones
- **Device Tracking**: Each refresh token is linked to device/browser info

---

## Configuration

### Environment Variables

Add these to your `/home/guda/Proj/GoCBC/api/.env` file:

```bash
# Cookie Authentication (set to 'true' to enable)
USE_COOKIE_AUTH=false

# Token Expiry Configuration
ACCESS_TOKEN_EXPIRY=15m          # Short-lived access token
REFRESH_TOKEN_EXPIRY=7d          # Long-lived refresh token
JWT_EXPIRY=8h                    # Legacy mode token expiry (backward compatibility)

# Cookie Security Settings
COOKIE_SECURE=true               # HTTPS only (set to false for local development)
COOKIE_DOMAIN=                   # Optional: .cecbs.et for subdomain sharing
NODE_ENV=production              # Required for secure cookies in production
```

### Mode Selection

#### **Option 1: Legacy JWT Mode** (Current Default)
```bash
USE_COOKIE_AUTH=false
JWT_EXPIRY=8h
```

**Behavior:**
- Tokens sent in `Authorization: Bearer <token>` header
- Stored in localStorage
- 8-hour expiry (configurable)
- UI manages token lifecycle

**Use When:**
- Backward compatibility required
- Mobile apps or non-browser clients
- Testing/development

#### **Option 2: Cookie Mode** (Enhanced Security)
```bash
USE_COOKIE_AUTH=true
ACCESS_TOKEN_EXPIRY=15m
REFRESH_TOKEN_EXPIRY=7d
COOKIE_SECURE=true
NODE_ENV=production
```

**Behavior:**
- Tokens sent automatically in HttpOnly cookies
- Access token expires in 15 minutes
- Refresh token automatically rotates access token
- Server revokes tokens on logout

**Use When:**
- Production deployment
- Maximum security required
- Browser-only access

---

## How It Works

### Cookie Mode Flow

```
┌─────────────┐          ┌─────────────┐          ┌──────────────┐
│   Browser   │          │  API Server │          │  PostgreSQL  │
└──────┬──────┘          └──────┬──────┘          └──────┬───────┘
       │                        │                        │
       │  POST /auth/login      │                        │
       ├───────────────────────>│                        │
       │  {username, password}  │                        │
       │                        │  Validate credentials  │
       │                        ├───────────────────────>│
       │                        │                        │
       │                        │  Generate Token Pair:  │
       │                        │  - Access Token (15m)  │
       │                        │  - Refresh Token (7d)  │
       │                        │                        │
       │                        │  Store Refresh Token   │
       │                        ├───────────────────────>│
       │                        │                        │
       │  Set-Cookie Headers:   │                        │
       │  ✓ cecbs_access_token  │                        │
       │  ✓ cecbs_refresh_token │                        │
       │<───────────────────────┤                        │
       │                        │                        │
       │  GET /api/v1/contracts │                        │
       │  Cookie: cecbs_access  │                        │
       ├───────────────────────>│                        │
       │                        │  Verify Access Token   │
       │                        │  (15min not expired)   │
       │                        │                        │
       │  Response with data    │                        │
       │<───────────────────────┤                        │
       │                        │                        │
       │  [15 minutes pass]     │                        │
       │                        │                        │
       │  GET /api/v1/shipments │                        │
       │  Cookie: cecbs_access  │                        │
       ├───────────────────────>│                        │
       │                        │  Access Token Expired! │
       │  401 Unauthorized      │                        │
       │<───────────────────────┤                        │
       │                        │                        │
       │  POST /auth/refresh    │                        │
       │  Cookie: refresh_token │                        │
       ├───────────────────────>│                        │
       │                        │  Validate Refresh Token│
       │                        ├───────────────────────>│
       │                        │                        │
       │                        │  Generate New Pair     │
       │                        │  Revoke Old Refresh    │
       │                        ├───────────────────────>│
       │                        │                        │
       │  New Set-Cookie Headers│                        │
       │<───────────────────────┤                        │
       │                        │                        │
       │  Retry GET /shipments  │                        │
       ├───────────────────────>│                        │
       │  Response with data    │                        │
       │<───────────────────────┤                        │
```

### Legacy JWT Mode Flow

```
┌─────────────┐          ┌─────────────┐
│   Browser   │          │  API Server │
└──────┬──────┘          └──────┬──────┘
       │                        │
       │  POST /auth/login      │
       ├───────────────────────>│
       │                        │
       │  Response:             │
       │  { token: "jwt..." }   │
       │<───────────────────────┤
       │                        │
       │  Store in localStorage │
       │                        │
       │  GET /api/v1/contracts │
       │  Authorization: Bearer │
       ├───────────────────────>│
       │                        │
       │  Response with data    │
       │<───────────────────────┤
```

---

## Database Schema

The `refresh_tokens` table stores refresh tokens securely:

```sql
CREATE TABLE refresh_tokens (
  id SERIAL PRIMARY KEY,
  token_id VARCHAR(100) UNIQUE NOT NULL,     -- JWT ID (jti)
  user_id INTEGER NOT NULL,                   -- Foreign key to users
  token_hash VARCHAR(255) NOT NULL,           -- SHA-256 hash of token
  expires_at TIMESTAMP NOT NULL,              -- Token expiry
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  revoked_at TIMESTAMP,                       -- NULL if active
  device_info JSONB,                          -- Browser, OS, IP
  last_used_at TIMESTAMP,                     -- Last refresh time
  
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
```

**Security Notes:**
- Only the **hash** of the refresh token is stored, not the token itself
- Tokens are automatically revoked on logout
- All user tokens can be revoked at once (force logout from all devices)
- Expired tokens are cleaned up automatically

---

## API Endpoints

### POST /api/v1/auth/login

**Cookie Mode Response:**
```json
{
  "success": true,
  "data": {
    "user": { ... },
    "cookieAuth": true
  }
}
```

**Set-Cookie Headers:**
```
Set-Cookie: cecbs_access_token=<jwt>; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=900
Set-Cookie: cecbs_refresh_token=<jwt>; HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth; Max-Age=604800
```

**Legacy Mode Response:**
```json
{
  "success": true,
  "data": {
    "token": "<jwt>",
    "user": { ... }
  }
}
```

### POST /api/v1/auth/refresh

**Request (Cookie Mode):**
```
POST /api/v1/auth/refresh
Cookie: cecbs_refresh_token=<refresh_jwt>
```

**Response (Cookie Mode):**
```json
{
  "success": true,
  "data": {
    "cookieAuth": true,
    "refreshed": true
  }
}
```

**Request (Legacy Mode):**
```
POST /api/v1/auth/refresh
Authorization: Bearer <access_jwt>
```

**Response (Legacy Mode):**
```json
{
  "success": true,
  "data": {
    "token": "<new_jwt>"
  }
}
```

### POST /api/v1/auth/logout

**Cookie Mode:**
- Revokes access token (via JTI)
- Revokes refresh token from database
- Clears both cookies

**Legacy Mode:**
- Revokes access token (via JTI)
- Client removes token from localStorage

---

## Frontend Implementation

### AuthContext Changes

The UI automatically detects cookie mode and adjusts behavior:

```typescript
// Login - supports both modes
const login = async (username, password) => {
  const response = await api.post('/auth/login', 
    { username, password },
    { withCredentials: true }
  );
  
  if (response.data.data.cookieAuth) {
    // Cookie mode - token is in HttpOnly cookie
    // Only store user data
    localStorage.setItem('user', JSON.stringify(user));
  } else {
    // Legacy mode - token in response
    localStorage.setItem('authToken', token);
    localStorage.setItem('user', JSON.stringify(user));
  }
};

// Automatic token refresh (every 10 minutes)
useEffect(() => {
  const interval = setInterval(() => {
    refreshToken();
  }, 10 * 60 * 1000); // 10 minutes
  
  return () => clearInterval(interval);
}, []);

// Refresh token - supports both modes
const refreshToken = async () => {
  const response = await api.post('/auth/refresh', {}, {
    withCredentials: true,
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  
  // Cookie mode: no action needed, cookies updated automatically
  // Legacy mode: update token in localStorage
};
```

### Axios Configuration

```typescript
axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true, // Important: send cookies
  headers: {
    'Content-Type': 'application/json',
  },
});
```

---

## Migration Path

### Step 1: Test Cookie Mode Locally

```bash
# In api/.env
USE_COOKIE_AUTH=true
COOKIE_SECURE=false  # Allow cookies over HTTP for testing
NODE_ENV=development

# Restart API
docker-compose restart cecbs-api

# Test login
curl -c cookies.txt -X POST http://localhost:3001/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser","password":"password"}'

# Check cookies were set
cat cookies.txt

# Test authenticated request
curl -b cookies.txt http://localhost:3001/api/v1/contracts
```

### Step 2: Deploy to Staging

```bash
# In production .env
USE_COOKIE_AUTH=true
COOKIE_SECURE=true
NODE_ENV=production
DATABASE_URL=postgresql://...
```

### Step 3: Monitor Token Refresh

```sql
-- Check active refresh tokens
SELECT 
  rt.token_id,
  u.username,
  rt.device_info->>'browser' as browser,
  rt.created_at,
  rt.last_used_at,
  rt.expires_at
FROM refresh_tokens rt
JOIN users u ON rt.user_id = u.id
WHERE rt.revoked_at IS NULL
ORDER BY rt.last_used_at DESC;

-- Count tokens per user
SELECT 
  u.username,
  COUNT(*) as active_tokens
FROM refresh_tokens rt
JOIN users u ON rt.user_id = u.id
WHERE rt.revoked_at IS NULL
GROUP BY u.username
ORDER BY active_tokens DESC;
```

### Step 4: Clean Up Expired Tokens

A cleanup function runs automatically, but you can also trigger manually:

```typescript
import { cleanupExpiredRefreshTokens } from '@/utils/jwtUtils';

// In a cron job or scheduled task
await cleanupExpiredRefreshTokens();
```

---

## Troubleshooting

### Cookies Not Being Set

**Issue:** Login succeeds but cookies don't appear in browser

**Solutions:**
1. Check `USE_COOKIE_AUTH=true` in `.env`
2. Verify `withCredentials: true` in axios config
3. Check CORS allows credentials: `credentials: true`
4. For HTTPS, ensure `COOKIE_SECURE=true`
5. For localhost, set `COOKIE_SECURE=false`

### 401 After Token Refresh

**Issue:** Token refresh returns 401

**Causes:**
- Refresh token expired (> 7 days)
- Refresh token was revoked
- Database migration not run
- Clock skew between client/server

**Solutions:**
```bash
# Check refresh token exists
docker exec cecbs-postgres psql -U cecbs -d cecbs -c "SELECT COUNT(*) FROM refresh_tokens WHERE revoked_at IS NULL;"

# Check for expired tokens
docker exec cecbs-postgres psql -U cecbs -d cecbs -c "SELECT COUNT(*) FROM refresh_tokens WHERE expires_at < NOW();"

# Force re-login
localStorage.clear();
```

### CORS Errors

**Issue:** CORS policy blocking cookies

**Solution:**
Ensure API CORS config allows credentials:

```typescript
cors({
  origin: ['http://localhost:3000', 'https://cecbs.et'],
  credentials: true, // Required for cookies
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
})
```

---

## Security Considerations

### Cookie Attributes

| Attribute | Value | Purpose |
|-----------|-------|---------|
| `HttpOnly` | true | Prevents JavaScript access (XSS protection) |
| `Secure` | true (prod) | HTTPS only |
| `SameSite` | Strict | Prevents CSRF attacks |
| `Path` | `/` (access), `/api/v1/auth` (refresh) | Refresh cookie is sent to refresh and logout routes |
| `Domain` | Optional | Allows subdomain sharing |

### Token Storage

| Mode | Storage | Security |
|------|---------|----------|
| Legacy | localStorage | ⚠️ Vulnerable to XSS |
| Cookie | HttpOnly Cookie | ✅ Protected from XSS |

### Token Lifetime

| Token Type | Expiry | Purpose |
|------------|--------|---------|
| Access Token | 15 minutes | Short window for theft |
| Refresh Token | 7 days | Balance security/UX |
| Legacy JWT | 8 hours | Backward compatibility |

### Revocation

| Event | Action |
|-------|--------|
| User logout | Revoke access + refresh tokens |
| Token refresh | Revoke old refresh token (rotation) |
| Password change | Revoke all user tokens |
| Account suspension | Block at middleware level |

---

## Performance Impact

### Cookie Mode
- **Network**: +100 bytes per request (cookie header)
- **Database**: +1 query per refresh (every 15 minutes)
- **Storage**: ~1KB per active session in `refresh_tokens`

### Legacy Mode
- **Network**: Same (token in header)
- **Database**: 0 additional queries
- **Storage**: 0 (tokens not stored server-side)

**Recommendation:** Cookie mode overhead is negligible for the security benefits.

---

## Rollback Plan

If cookie mode causes issues:

1. **Disable cookie auth:**
   ```bash
   USE_COOKIE_AUTH=false
   ```

2. **Restart API:**
   ```bash
   docker-compose restart cecbs-api
   ```

3. **Clear client cookies:**
   ```javascript
   document.cookie.split(";").forEach(c => {
     document.cookie = c.trim().split("=")[0] + '=;expires=Thu, 01 Jan 1970 00:00:00 UTC;path=/';
   });
   ```

4. **Users re-login with legacy mode**

The system supports both modes simultaneously, so existing sessions continue to work.

---

## Maintenance

### Cleanup Expired Tokens

Run this periodically (e.g., daily cron):

```sql
DELETE FROM refresh_tokens WHERE expires_at < NOW();
```

Or use the built-in cleanup:

```typescript
import { cleanupExpiredRefreshTokens } from '@/utils/jwtUtils';
setInterval(cleanupExpiredRefreshTokens, 24 * 60 * 60 * 1000); // Daily
```

### Revoke All User Sessions

For security incidents:

```typescript
import { revokeAllUserRefreshTokens } from '@/utils/jwtUtils';
await revokeAllUserRefreshTokens(userId);
```

### Monitor Active Sessions

```sql
-- Sessions per organization
SELECT 
  u.organization,
  COUNT(DISTINCT rt.user_id) as active_users,
  COUNT(*) as active_sessions
FROM refresh_tokens rt
JOIN users u ON rt.user_id = u.id
WHERE rt.revoked_at IS NULL
GROUP BY u.organization
ORDER BY active_users DESC;

-- Most active users
SELECT 
  u.username,
  u.organization,
  COUNT(*) as session_count,
  MAX(rt.last_used_at) as last_activity
FROM refresh_tokens rt
JOIN users u ON rt.user_id = u.id
WHERE rt.revoked_at IS NULL
GROUP BY u.id, u.username, u.organization
ORDER BY session_count DESC
LIMIT 10;
```

---

## References

- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [HttpOnly Cookie Specification](https://developer.mozilla.org/en-US/docs/Web/HTTP/Cookies)
- [JWT Best Practices](https://tools.ietf.org/html/rfc8725)
- [SameSite Cookie Attribute](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Set-Cookie/SameSite)

---

## Summary

✅ **Cookie mode implemented** with HttpOnly cookies and token refresh
✅ **Backward compatible** - legacy JWT mode still works
✅ **Database migration** applied (024_refresh_tokens.sql)
✅ **UI updated** to support both modes automatically
✅ **Configurable** via environment variables
✅ **Production ready** with security best practices

**Next Steps:**
1. Test cookie mode in development (`USE_COOKIE_AUTH=true`, `COOKIE_SECURE=false`)
2. Monitor token refresh behavior
3. Enable in production with `COOKIE_SECURE=true`, `NODE_ENV=production`
4. Consider implementing 2FA for additional security layer

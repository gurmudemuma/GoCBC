# Session and Cookie Security Analysis

## Overview
Analysis of session management and cookie security in the GoCBC system, with recommendations for enhancement.

**Date:** December 4, 2026  
**Current Implementation:** JWT Bearer Token Authentication

---

## Current Implementation

### Authentication Method: JWT (JSON Web Tokens)

✅ **What's Currently Implemented:**

1. **Bearer Token Authentication**
   - Tokens sent in `Authorization: Bearer <token>` header
   - Not stored in cookies
   - Stored in browser localStorage/sessionStorage by frontend

2. **JWT Configuration** (`/api/src/routes/auth.ts`)
   ```typescript
   const token = jwt.sign(
     { ...payload, jti: crypto.randomUUID() },
     getJwtSecret(),
     { expiresIn: getJwtExpiry() }  // Default: 8 hours
   );
   ```

3. **Token Security Features:**
   - ✅ Strong secret key validation (32+ characters, non-published)
   - ✅ Expiration time (default 8 hours, configurable)
   - ✅ Unique token ID (jti) for revocation
   - ✅ Token revocation system
   - ✅ Account status checking on each request

4. **Session Management**
   - User sessions tracked in database (`user_sessions` table)
   - Multi-device session support
   - Session revocation API
   - IP address and user agent logging

---

## Security Analysis

### ✅ Strengths

1. **No XSS Token Theft via Cookies**
   - Tokens not in cookies = not vulnerable to cookie theft
   - CSRF attacks are not applicable (no cookies)

2. **Stateless Authentication**
   - Scales horizontally without session storage
   - No server-side session memory required

3. **Token Revocation System**
   - Revoked tokens tracked in database
   - Per-device session management
   - Admin can revoke specific sessions

4. **Strong Secret Management**
   - JWT_SECRET validated at startup
   - Minimum 32 characters enforced
   - Published values rejected

### ⚠️ Weaknesses & Risks

1. **LocalStorage XSS Vulnerability**
   - **Risk:** If XSS vulnerability exists, attacker can steal token from localStorage
   - **Impact:** HIGH - Full account access until token expires
   - **Mitigation:** Need comprehensive XSS prevention (already added)

2. **No Token Rotation**
   - **Risk:** Stolen tokens valid until expiration
   - **Impact:** MEDIUM - 8-hour window of compromise
   - **Recommendation:** Implement token refresh mechanism

3. **No Secure Cookie Option**
   - **Risk:** Less secure than HttpOnly, Secure, SameSite cookies
   - **Impact:** MEDIUM - More vulnerable to XSS than HttpOnly cookies
   - **Recommendation:** Optionally support cookie-based JWT storage

4. **CORS Credentials**
   - **Status:** ✅ Properly configured
   ```typescript
   cors({
     origin: process.env.ALLOWED_ORIGINS?.split(','),
     credentials: true,  // ✅ Allows cookies if implemented
   })
   ```

---

## Recommendations

### 1. Add Secure Cookie Option (High Priority)

**Implementation:**

```typescript
// api/src/routes/auth.ts - Login endpoint
router.post('/login', loginLimiter, async (req: Request, res: Response) => {
  // ... existing authentication logic ...
  
  const token = signToken({ /* payload */ });
  
  // Option 1: Send token in response body (current)
  // Option 2: Set secure HTTP-only cookie (recommended)
  
  if (process.env.USE_COOKIE_AUTH === 'true') {
    res.cookie('auth_token', token, {
      httpOnly: true,      // ✅ Prevents JavaScript access
      secure: process.env.NODE_ENV === 'production',  // ✅ HTTPS only in production
      sameSite: 'strict',  // ✅ CSRF protection
      maxAge: 8 * 60 * 60 * 1000,  // 8 hours
      path: '/',
      domain: process.env.COOKIE_DOMAIN,  // e.g., '.cecbs.et'
    });
  }
  
  res.json({
    success: true,
    data: {
      token,  // Also send in response for clients that prefer headers
      user: userResponse,
    },
  });
});
```

**Middleware Update:**

```typescript
// api/src/middleware/auth.ts
export const authMiddleware = async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Support both header and cookie authentication
    let token = req.headers.authorization?.replace('Bearer ', '');
    
    // If no header token, check cookie
    if (!token && req.cookies?.auth_token) {
      token = req.cookies.auth_token;
    }
    
    if (!token) {
      return res.status(401).json({
        success: false,
        error: { code: 'NO_TOKEN', message: 'Authentication required' },
      });
    }
    
    // ... rest of validation ...
  } catch (error) {
    // ... error handling ...
  }
};
```

**Required Package:**
```bash
npm install cookie-parser
```

**Server Configuration:**
```typescript
// api/src/server.ts
import cookieParser from 'cookie-parser';

class CECBSServer {
  private setupMiddleware(): void {
    // ... existing middleware ...
    this.app.use(cookieParser());  // Add cookie parser
    // ... rest of middleware ...
  }
}
```

---

### 2. Implement Token Refresh (High Priority)

**Refresh Token Strategy:**

```typescript
// api/src/routes/auth.ts
router.post('/refresh', async (req: Request, res: Response) => {
  try {
    const refreshToken = req.body.refreshToken || req.cookies?.refresh_token;
    
    if (!refreshToken) {
      return res.status(401).json({
        success: false,
        error: { code: 'NO_REFRESH_TOKEN', message: 'Refresh token required' },
      });
    }
    
    // Verify refresh token
    const decoded: any = jwt.verify(refreshToken, getJwtSecret());
    
    // Check if refresh token is revoked
    if (await isTokenRevoked(decoded.jti)) {
      return res.status(401).json({
        success: false,
        error: { code: 'TOKEN_REVOKED', message: 'Refresh token has been revoked' },
      });
    }
    
    // Generate new access token
    const newAccessToken = signToken({
      sub: decoded.sub,
      userId: decoded.userId,
      username: decoded.username,
      role: decoded.role,
      organization: decoded.organization,
      permissions: decoded.permissions,
    });
    
    // Optionally rotate refresh token
    const newRefreshToken = signToken(
      { sub: decoded.sub, type: 'refresh' },
      { expiresIn: '7d' }
    );
    
    res.json({
      success: true,
      data: {
        accessToken: newAccessToken,
        refreshToken: newRefreshToken,
      },
    });
  } catch (error) {
    res.status(401).json({
      success: false,
      error: { code: 'INVALID_REFRESH_TOKEN', message: 'Invalid refresh token' },
    });
  }
});
```

**Token Separation:**
- **Access Token:** Short-lived (15 minutes - 1 hour)
- **Refresh Token:** Long-lived (7 days)
- Refresh token stored securely (HttpOnly cookie or secure storage)

---

### 3. Add Session Fingerprinting (Medium Priority)

**Purpose:** Detect token theft by binding tokens to specific devices

```typescript
// api/src/utils/sessionFingerprint.ts
import crypto from 'crypto';

export function generateSessionFingerprint(req: Request): string {
  const components = [
    req.headers['user-agent'] || '',
    req.ip || req.socket.remoteAddress || '',
    // Don't include Accept-Language (changes too often)
  ];
  
  return crypto
    .createHash('sha256')
    .update(components.join('|'))
    .digest('hex');
}

export function validateSessionFingerprint(
  storedFingerprint: string,
  req: Request
): boolean {
  const currentFingerprint = generateSessionFingerprint(req);
  return storedFingerprint === currentFingerprint;
}
```

**Usage in JWT:**
```typescript
// Include fingerprint in token
const fingerprint = generateSessionFingerprint(req);
const token = signToken({
  // ... existing payload ...
  fp: fingerprint,  // Session fingerprint
});

// Validate on each request
export const authMiddleware = async (req: Request, res: Response, next: NextFunction) => {
  // ... token verification ...
  
  if (decoded.fp && !validateSessionFingerprint(decoded.fp, req)) {
    logger.warn('Session fingerprint mismatch', {
      userId: decoded.userId,
      expected: decoded.fp,
      actual: generateSessionFingerprint(req),
    });
    
    return res.status(401).json({
      success: false,
      error: {
        code: 'SESSION_HIJACK_DETECTED',
        message: 'Session security violation detected. Please log in again.',
      },
    });
  }
  
  // ... continue ...
};
```

---

### 4. Implement Rate Limiting on Auth Endpoints (Already Done ✅)

**Current Implementation:**
```typescript
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,  // 10 attempts per 15 minutes
  keyGenerator: (req) =>
    `${req.socket?.remoteAddress}:${req.body?.username}`,
});

router.post('/login', loginLimiter, ...);
```

✅ **Status:** Already implemented and working

---

### 5. Add Security Headers (Already Done ✅)

**Current Implementation:**
```typescript
this.app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "https:"],
    },
  },
  frameguard: { action: 'sameorigin' },
}));
```

✅ **Status:** Helmet configured with CSP

**Recommendations:**
- ✅ CSP configured
- ✅ Frame guard enabled
- ⚠️ Consider adding `Strict-Transport-Security` for HTTPS enforcement
- ⚠️ Consider adding `X-Content-Type-Options: nosniff`

---

### 6. Add Logout Endpoint Enhancement

**Current logout should also:**

```typescript
router.post('/logout', authMiddleware, async (req: Request, res: Response) => {
  try {
    const token = req.headers.authorization?.replace('Bearer ', '');
    const decoded: any = jwt.verify(token!, getJwtSecret());
    
    // Revoke token
    if (decoded.jti) {
      await revokeToken(decoded.jti);
    }
    
    // Revoke database session
    await db.run(
      'UPDATE user_sessions SET is_active = false, revoked_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND is_current = true',
      [decoded.userId]
    );
    
    // Clear cookie if using cookie auth
    if (req.cookies?.auth_token) {
      res.clearCookie('auth_token', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
      });
    }
    
    // Clear refresh token cookie
    if (req.cookies?.refresh_token) {
      res.clearCookie('refresh_token', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
      });
    }
    
    res.json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: { code: 'LOGOUT_ERROR', message: 'Logout failed' },
    });
  }
});
```

---

## Implementation Priority

### High Priority (Implement First)
1. ✅ **Secure Cookie Option** - Add HttpOnly cookie support
2. ✅ **Token Refresh Mechanism** - Reduce access token lifetime
3. ✅ **Enhanced Logout** - Clear all tokens and cookies

### Medium Priority (Implement Next)
4. ⚠️ **Session Fingerprinting** - Detect token theft
5. ⚠️ **Token Rotation** - Rotate refresh tokens
6. ⚠️ **Suspicious Activity Alerts** - Email on unusual login

### Low Priority (Nice to Have)
7. ⚠️ **Remember Me Option** - Extended refresh tokens
8. ⚠️ **Device Management UI** - User can see/revoke sessions
9. ⚠️ **Geolocation Tracking** - Track login locations

---

## Cookie Security Best Practices Checklist

### If Implementing Cookie-Based Auth:

- [ ] **httpOnly:** ✅ MUST be true (prevents JavaScript access)
- [ ] **secure:** ✅ MUST be true in production (HTTPS only)
- [ ] **sameSite:** ✅ MUST be 'strict' or 'lax' (CSRF protection)
- [ ] **domain:** ✅ Set appropriately for subdomains
- [ ] **path:** ✅ Restrict to API paths (/api/v1)
- [ ] **maxAge:** ✅ Match JWT expiration
- [ ] **signed:** ⚠️ Consider signing cookies for integrity

### Cookie Configuration Example:

```typescript
const cookieOptions = {
  httpOnly: true,                    // ✅ XSS protection
  secure: process.env.NODE_ENV === 'production',  // ✅ HTTPS only in prod
  sameSite: 'strict' as const,       // ✅ CSRF protection
  maxAge: 8 * 60 * 60 * 1000,       // 8 hours
  path: '/api/v1',                   // ✅ Restrict to API
  domain: process.env.COOKIE_DOMAIN || undefined,
  signed: true,                      // ⚠️ Optional: cookie signing
};
```

---

## Testing Recommendations

### Security Tests to Perform:

1. **Token Expiration**
   - [ ] Expired tokens are rejected
   - [ ] Refresh tokens can generate new access tokens
   - [ ] Revoked tokens are rejected

2. **Cookie Security** (if implemented)
   - [ ] Cookies have HttpOnly flag
   - [ ] Cookies have Secure flag in production
   - [ ] Cookies have SameSite=strict
   - [ ] JavaScript cannot access auth cookies

3. **Session Management**
   - [ ] Multiple devices can be logged in
   - [ ] Revoking one session doesn't affect others
   - [ ] Logout clears all tokens and cookies
   - [ ] Admin can revoke user sessions

4. **Attack Scenarios**
   - [ ] XSS cannot steal tokens (if HttpOnly cookies)
   - [ ] CSRF attacks are prevented (SameSite cookies)
   - [ ] Token replay attacks are mitigated
   - [ ] Brute force login is rate-limited

---

## Environment Variables

### Required for Enhanced Security:

```bash
# JWT Configuration
JWT_SECRET=<strong-secret-32+-chars>
JWT_EXPIRY=15m                    # Short-lived access tokens
REFRESH_TOKEN_EXPIRY=7d           # Long-lived refresh tokens

# Cookie Configuration
USE_COOKIE_AUTH=true              # Enable cookie-based auth
COOKIE_DOMAIN=.cecbs.et          # Your domain
COOKIE_SECURE=true               # HTTPS only in production

# Session Security
SESSION_SECRET=<strong-secret>
SESSION_TIMEOUT_MS=900000        # 15 minutes inactive timeout
MAX_SESSIONS_PER_USER=5          # Limit concurrent sessions
```

---

## Conclusion

**Current Status:** ✅ Good baseline security with JWT Bearer tokens

**Recommendations:**
1. ✅ Add HttpOnly cookie option for enhanced XSS protection
2. ✅ Implement refresh token mechanism
3. ✅ Add session fingerprinting
4. ✅ Enhance logout to clear all tokens

**Security Level:**
- **Current:** MEDIUM-HIGH (Bearer tokens with revocation)
- **With Cookies:** HIGH (HttpOnly, Secure, SameSite protection)
- **With Refresh:** VERY HIGH (Short-lived tokens, rotation)

---

*Document Version: 1.0*  
*Last Updated: December 4, 2026*  
*Next Review: Quarterly security audit*

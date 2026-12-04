# Cookie Security Implementation Guide

## Quick Start: Add Secure Cookies to GoCBC

This guide provides step-by-step instructions to implement secure HTTP-only cookie authentication as an enhancement to the existing JWT Bearer token system.

---

## Step 1: Install Dependencies

```bash
cd /home/guda/Proj/GoCBC/api
npm install cookie-parser
npm install --save-dev @types/cookie-parser
```

---

## Step 2: Update Environment Variables

Add to `/api/.env`:

```bash
# Cookie Authentication (optional enhancement)
USE_COOKIE_AUTH=true
COOKIE_DOMAIN=localhost
COOKIE_SECURE=false  # Set to true in production with HTTPS

# Token Configuration
JWT_EXPIRY=15m          # Short-lived access tokens (15 minutes)
REFRESH_TOKEN_EXPIRY=7d # Long-lived refresh tokens (7 days)
```

---

## Step 3: Update Server Configuration

Edit `/api/src/server.ts`:

```typescript
// Add import
import cookieParser from 'cookie-parser';

// In setupMiddleware() method, add after other middleware:
private setupMiddleware(): void {
  // ... existing middleware ...
  
  // Add cookie parser (before routes)
  this.app.use(cookieParser(process.env.SESSION_SECRET));
  
  // ... rest of middleware ...
}
```

---

## Step 4: Update Auth Middleware

Edit `/api/src/middleware/auth.ts` to support both header and cookie tokens:

```typescript
export const authMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Support both Authorization header and cookie
    let token = req.headers.authorization?.replace('Bearer ', '');
    
    // If no header token, check cookie
    if (!token && req.cookies?.auth_token) {
      token = req.cookies.auth_token;
      logger.debug('Using cookie authentication');
    }
    
    if (!token) {
      res.status(401).json({
        success: false,
        error: {
          code: 'NO_TOKEN',
          message: 'Authentication required',
        },
      });
      return;
    }
    
    // ... rest of existing validation logic ...
  } catch (error) {
    // ... existing error handling ...
  }
};
```

---

## Step 5: Update Login Endpoint

Edit `/api/src/routes/auth.ts` to set cookies on login:

```typescript
router.post('/login', loginLimiter, async (req: Request, res: Response) => {
  try {
    // ... existing authentication logic ...
    
    const token = signToken({
      sub: user.id,
      userId: user.id,
      username: user.username,
      role: user.role,
      organization: user.organization,
      permissions,
    });
    
    // Set secure HTTP-only cookie if enabled
    if (process.env.USE_COOKIE_AUTH === 'true') {
      const isProduction = process.env.NODE_ENV === 'production';
      const cookieOptions = {
        httpOnly: true,                    // Prevents JavaScript access
        secure: isProduction,              // HTTPS only in production
        sameSite: 'strict' as const,       // CSRF protection
        maxAge: 8 * 60 * 60 * 1000,       // 8 hours in milliseconds
        path: '/',
        domain: process.env.COOKIE_DOMAIN || undefined,
      };
      
      res.cookie('auth_token', token, cookieOptions);
      
      logger.info(`Set auth cookie for user: ${username}`);
    }
    
    // ... rest of existing response logic ...
    res.json({
      success: true,
      data: {
        token,  // Still send in response for clients using headers
        user: userResponse,
      },
    });
  } catch (error) {
    // ... existing error handling ...
  }
});
```

---

## Step 6: Update Logout Endpoint

Edit `/api/src/routes/auth.ts` to clear cookies on logout:

```typescript
router.post('/logout', authMiddleware, async (req: Request, res: Response) => {
  try {
    const token = req.headers.authorization?.replace('Bearer ', '') || req.cookies?.auth_token;
    
    if (token) {
      const decoded: any = jwt.verify(token, getJwtSecret());
      
      // Revoke token
      if (decoded.jti) {
        await revokeToken(decoded.jti);
      }
      
      // Revoke database session
      await db.run(
        'UPDATE user_sessions SET is_active = false, revoked_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND is_current = true',
        [decoded.userId]
      );
    }
    
    // Clear cookies if using cookie auth
    if (process.env.USE_COOKIE_AUTH === 'true') {
      const isProduction = process.env.NODE_ENV === 'production';
      
      res.clearCookie('auth_token', {
        httpOnly: true,
        secure: isProduction,
        sameSite: 'strict',
        path: '/',
        domain: process.env.COOKIE_DOMAIN || undefined,
      });
      
      logger.info('Cleared auth cookie');
    }
    
    res.json({
      success: true,
      message: 'Logged out successfully',
    });
  } catch (error) {
    logger.error('Logout error:', error);
    res.status(500).json({
      success: false,
      error: { code: 'LOGOUT_ERROR', message: 'Logout failed' },
    });
  }
});
```

---

## Step 7: Update UI to Support Cookies

No changes needed! The UI can continue using `Authorization: Bearer` headers, and cookies will work automatically for browser-based requests.

**Optional:** Update UI to use `credentials: 'include'` for fetch requests:

```typescript
// ui/src/utils/api.ts or similar
const response = await fetch('/api/v1/endpoint', {
  method: 'GET',
  credentials: 'include',  // Send cookies with requests
  headers: {
    'Content-Type': 'application/json',
    // Authorization header still works
    'Authorization': `Bearer ${token}`,
  },
});
```

---

## Step 8: Test the Implementation

### Manual Testing:

**1. Test Login with Cookie:**
```bash
curl -X POST http://localhost:3001/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin123"}' \
  -c cookies.txt
```

**2. Test Authenticated Request with Cookie:**
```bash
curl http://localhost:3001/api/v1/auth/me \
  -b cookies.txt
```

**3. Test Logout:**
```bash
curl -X POST http://localhost:3001/api/v1/auth/logout \
  -b cookies.txt \
  -c cookies.txt
```

**4. Verify Cookie Attributes:**
```bash
# Check cookies.txt file should show:
# HttpOnly flag
# Secure flag (if production)
# SameSite=Strict
```

---

## Step 9: Production Deployment Checklist

Before deploying to production:

- [ ] Set `NODE_ENV=production`
- [ ] Set `COOKIE_SECURE=true`
- [ ] Configure proper `COOKIE_DOMAIN`
- [ ] Ensure HTTPS is enabled
- [ ] Test cookie behavior in production environment
- [ ] Verify CORS configuration allows credentials
- [ ] Test logout clears cookies correctly
- [ ] Verify cookies are not accessible via JavaScript (HttpOnly)

---

## Security Benefits

✅ **XSS Protection:** HttpOnly cookies cannot be accessed by JavaScript  
✅ **CSRF Protection:** SameSite=strict prevents cross-site requests  
✅ **Secure Transport:** Secure flag ensures HTTPS-only transmission  
✅ **Automatic Cookie Management:** Browser handles cookie storage securely  
✅ **Backward Compatible:** Existing Bearer token auth still works  

---

## Troubleshooting

### Cookies Not Being Set

**Check:**
1. CORS is configured with `credentials: true`
2. Frontend uses `credentials: 'include'` in fetch
3. `USE_COOKIE_AUTH=true` in environment
4. Cookie domain matches request domain

### Cookies Not Being Sent

**Check:**
1. `credentials: 'include'` in fetch requests
2. SameSite attribute allows the request
3. Cookie hasn't expired
4. Domain and path match the request

### Authentication Fails with Cookies

**Check:**
1. Cookie parser middleware is added
2. Auth middleware checks `req.cookies.auth_token`
3. Cookie name matches exactly: `auth_token`
4. Token in cookie is valid JWT

---

## Rollback Plan

If issues arise, disable cookie auth:

```bash
# In .env
USE_COOKIE_AUTH=false
```

The system will continue working with Bearer tokens as before. No code removal needed.

---

## Next Steps

After implementing secure cookies, consider:

1. **Token Refresh:** Implement refresh token mechanism
2. **Session Fingerprinting:** Detect token theft
3. **Device Management:** UI for users to manage sessions
4. **Security Monitoring:** Log suspicious authentication attempts

---

*Implementation Time: ~30 minutes*  
*Testing Time: ~15 minutes*  
*Total Time: ~45 minutes*

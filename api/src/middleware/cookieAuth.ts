// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Cookie Authentication Middleware - HttpOnly Cookie Management

import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';

// Cookie configuration based on environment
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const COOKIE_DOMAIN = process.env.COOKIE_DOMAIN; // Optional: .cecbs.et for subdomain sharing
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true' || IS_PRODUCTION;

// Cookie names
export const ACCESS_TOKEN_COOKIE = 'cecbs_access_token';
export const REFRESH_TOKEN_COOKIE = 'cecbs_refresh_token';

/**
 * Cookie options for access token (short-lived, HttpOnly)
 */
export function getAccessTokenCookieOptions(maxAge?: number) {
  return {
    httpOnly: true, // Prevents XSS attacks
    secure: COOKIE_SECURE, // HTTPS only in production
    sameSite: 'strict' as const, // CSRF protection
    maxAge: maxAge || 15 * 60 * 1000, // 15 minutes in milliseconds
    path: '/',
    domain: COOKIE_DOMAIN,
  };
}

/**
 * Cookie options for refresh token (long-lived, HttpOnly)
 */
export function getRefreshTokenCookieOptions(maxAge?: number) {
  return {
    httpOnly: true, // Prevents XSS attacks
    secure: COOKIE_SECURE, // HTTPS only in production
    sameSite: 'strict' as const, // CSRF protection
    maxAge: maxAge || 7 * 24 * 60 * 60 * 1000, // 7 days in milliseconds
    path: '/api/v1/auth', // Sent to refresh and logout endpoints
    domain: COOKIE_DOMAIN,
  };
}

/**
 * Set access token cookie
 */
export function setAccessTokenCookie(
  res: Response,
  token: string,
  expiresAt?: Date
): void {
  const maxAge = expiresAt 
    ? Math.max(0, expiresAt.getTime() - Date.now())
    : undefined;
    
  res.cookie(ACCESS_TOKEN_COOKIE, token, getAccessTokenCookieOptions(maxAge));
  
  logger.debug('Access token cookie set');
}

/**
 * Set refresh token cookie
 */
export function setRefreshTokenCookie(
  res: Response,
  token: string,
  expiresAt?: Date
): void {
  const maxAge = expiresAt 
    ? Math.max(0, expiresAt.getTime() - Date.now())
    : undefined;

  // Remove refresh cookies issued by the previous refresh-only path.
  res.clearCookie(REFRESH_TOKEN_COOKIE, {
    path: '/api/v1/auth/refresh',
    domain: COOKIE_DOMAIN,
  });
  res.cookie(REFRESH_TOKEN_COOKIE, token, getRefreshTokenCookieOptions(maxAge));
  
  logger.debug('Refresh token cookie set');
}

/**
 * Set both access and refresh token cookies
 */
export function setAuthCookies(
  res: Response,
  accessToken: string,
  refreshToken: string,
  accessTokenExpiry?: Date,
  refreshTokenExpiry?: Date
): void {
  setAccessTokenCookie(res, accessToken, accessTokenExpiry);
  setRefreshTokenCookie(res, refreshToken, refreshTokenExpiry);
  
  logger.info('Authentication cookies set');
}

/**
 * Clear access token cookie
 */
export function clearAccessTokenCookie(res: Response): void {
  res.clearCookie(ACCESS_TOKEN_COOKIE, {
    path: '/',
    domain: COOKIE_DOMAIN,
  });
  
  logger.debug('Access token cookie cleared');
}

/**
 * Clear refresh token cookie
 */
export function clearRefreshTokenCookie(res: Response): void {
  res.clearCookie(REFRESH_TOKEN_COOKIE, {
    path: '/api/v1/auth',
    domain: COOKIE_DOMAIN,
  });

  // Also expire cookies issued before the cookie path was widened to cover
  // logout, so stale duplicate cookies cannot shadow the current token.
  res.clearCookie(REFRESH_TOKEN_COOKIE, {
    path: '/api/v1/auth/refresh',
    domain: COOKIE_DOMAIN,
  });
  
  logger.debug('Refresh token cookie cleared');
}

/**
 * Clear all authentication cookies
 */
export function clearAuthCookies(res: Response): void {
  clearAccessTokenCookie(res);
  clearRefreshTokenCookie(res);
  
  logger.info('All authentication cookies cleared');
}

/**
 * Get access token from cookie or Authorization header
 */
export function getAccessToken(req: Request): string | null {
  // Check cookie first (if cookie auth is enabled)
  if (req.cookies && req.cookies[ACCESS_TOKEN_COOKIE]) {
    return req.cookies[ACCESS_TOKEN_COOKIE];
  }
  
  // Fall back to Authorization header (backward compatibility)
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.substring(7);
  }
  
  return null;
}

/**
 * Get refresh token from cookie
 */
export function getRefreshToken(req: Request): string | null {
  if (req.cookies && req.cookies[REFRESH_TOKEN_COOKIE]) {
    return req.cookies[REFRESH_TOKEN_COOKIE];
  }
  
  return null;
}

/**
 * Middleware to extract token from cookie or header
 * Sets req.token for downstream middleware
 */
export function extractToken(req: Request, res: Response, next: NextFunction): void {
  const token = getAccessToken(req);
  
  if (token) {
    // Set token on request for downstream middleware
    (req as any).token = token;
  }
  
  next();
}

/**
 * Check if cookie authentication is enabled
 */
export function isCookieAuthEnabled(): boolean {
  return process.env.USE_COOKIE_AUTH === 'true';
}

/**
 * Middleware to enforce cookie-only authentication (no header fallback)
 * Use this for sensitive operations where you want to ensure CSRF protection
 */
export function requireCookieAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.cookies || !req.cookies[ACCESS_TOKEN_COOKIE]) {
    res.status(401).json({
      success: false,
      error: {
        code: 'COOKIE_AUTH_REQUIRED',
        message: 'This endpoint requires cookie-based authentication',
      },
    });
    return;
  }
  
  next();
}

/**
 * Security headers middleware for cookie authentication
 */
export function setCookieSecurityHeaders(req: Request, res: Response, next: NextFunction): void {
  // Prevent clickjacking
  res.setHeader('X-Frame-Options', 'DENY');
  
  // Prevent MIME sniffing
  res.setHeader('X-Content-Type-Options', 'nosniff');
  
  // XSS protection (legacy, but still useful for older browsers)
  res.setHeader('X-XSS-Protection', '1; mode=block');
  
  // Referrer policy
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  
  next();
}

/**
 * CSRF token middleware (optional - for double-submit cookie pattern)
 * Can be enhanced later with actual CSRF token validation
 */
export function validateCsrfToken(req: Request, res: Response, next: NextFunction): void {
  // Skip CSRF check for GET, HEAD, OPTIONS requests
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }
  
  // For cookie-based auth on state-changing requests, you might want
  // to implement CSRF token validation here in the future
  // For now, SameSite=strict provides good protection
  
  next();
}

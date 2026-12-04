// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// JWT Token Utilities - Dual Token System (Access + Refresh)

import * as jwt from 'jsonwebtoken';
import { SignOptions } from 'jsonwebtoken';
import * as crypto from 'crypto';
import { logger } from './logger';
import { DatabaseService } from '../services/databaseService';
import { getJwtSecret, getJwtExpiry } from '../config/env.validation';

const db = DatabaseService.getInstance();

// Token expiry configuration
const ACCESS_TOKEN_EXPIRY = process.env.ACCESS_TOKEN_EXPIRY || '15m'; // Short-lived access token
const REFRESH_TOKEN_EXPIRY = process.env.REFRESH_TOKEN_EXPIRY || '7d'; // Long-lived refresh token

export interface TokenPayload {
  sub: number;
  userId: number;
  username: string;
  role: string;
  org?: string;
  organization?: string;
  exporterId?: string;
  ectaLicense?: string;
  permissions: string[];
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiry: Date;
  refreshTokenExpiry: Date;
}

export interface DeviceInfo {
  userAgent?: string;
  ipAddress?: string;
  browser?: string;
  os?: string;
  platform?: string;
}

/**
 * Generate access token (short-lived)
 */
export function generateAccessToken(payload: TokenPayload): string {
  const options: SignOptions = { expiresIn: ACCESS_TOKEN_EXPIRY as any };
  return jwt.sign(
    { 
      ...payload, 
      jti: crypto.randomUUID(),
      type: 'access'
    },
    getJwtSecret(),
    options
  ) as string;
}

/**
 * Generate refresh token (long-lived)
 */
export function generateRefreshToken(payload: Omit<TokenPayload, 'permissions'>): string {
  const options: SignOptions = { expiresIn: REFRESH_TOKEN_EXPIRY as any };
  return jwt.sign(
    { 
      sub: payload.sub,
      userId: payload.userId,
      username: payload.username,
      role: payload.role,
      jti: crypto.randomUUID(),
      type: 'refresh'
    },
    getJwtSecret(),
    options
  ) as string;
}

/**
 * Generate legacy token (backward compatibility)
 * Uses configured JWT_EXPIRY (default 8h)
 */
export function generateLegacyToken(payload: TokenPayload): string {
  const options: SignOptions = { expiresIn: getJwtExpiry() as any };
  return jwt.sign(
    { 
      ...payload, 
      jti: crypto.randomUUID()
    },
    getJwtSecret(),
    options
  ) as string;
}

/**
 * Generate both access and refresh tokens
 */
export async function generateTokenPair(
  payload: TokenPayload,
  deviceInfo?: DeviceInfo
): Promise<TokenPair> {
  const accessToken = generateAccessToken(payload);
  const refreshToken = generateRefreshToken(payload);
  
  // Decode to get expiry times
  const accessDecoded: any = jwt.decode(accessToken);
  const refreshDecoded: any = jwt.decode(refreshToken);
  
  const accessTokenExpiry = new Date(accessDecoded.exp * 1000);
  const refreshTokenExpiry = new Date(refreshDecoded.exp * 1000);
  
  // Store refresh token in database
  try {
    const tokenHash = hashToken(refreshToken);
    await db.run(
      `INSERT INTO refresh_tokens 
       (token_id, user_id, token_hash, expires_at, device_info, last_used_at) 
       VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)`,
      [
        refreshDecoded.jti,
        payload.userId,
        tokenHash,
        refreshTokenExpiry,
        deviceInfo ? JSON.stringify(deviceInfo) : null
      ]
    );
    
    logger.info(`Refresh token stored for user ${payload.userId} (${payload.username})`);
  } catch (error) {
    logger.error('Failed to store refresh token:', error);
    throw new Error('Token generation failed');
  }
  
  return {
    accessToken,
    refreshToken,
    accessTokenExpiry,
    refreshTokenExpiry
  };
}

/**
 * Verify and decode access token
 */
export function verifyAccessToken(token: string): TokenPayload {
  try {
    const decoded: any = jwt.verify(token, getJwtSecret());
    
    if (decoded.type !== 'access') {
      throw new Error('Invalid token type - expected access token');
    }
    
    return decoded as TokenPayload;
  } catch (error) {
    throw new Error(`Access token verification failed: ${(error as Error).message}`);
  }
}

/**
 * Verify and decode refresh token
 */
export function verifyRefreshToken(token: string): any {
  try {
    const decoded: any = jwt.verify(token, getJwtSecret());
    
    if (decoded.type !== 'refresh') {
      throw new Error('Invalid token type - expected refresh token');
    }
    
    return decoded;
  } catch (error) {
    throw new Error(`Refresh token verification failed: ${(error as Error).message}`);
  }
}

/**
 * Verify refresh token and check database validity
 */
export async function validateRefreshToken(token: string): Promise<{
  valid: boolean;
  userId?: number;
  username?: string;
  role?: string;
  error?: string;
}> {
  try {
    // Verify JWT signature and expiry
    const decoded = verifyRefreshToken(token);
    
    // Check if token exists and is not revoked in database
    const tokenHash = hashToken(token);
    const dbToken = await db.get(
      `SELECT token_id, user_id, expires_at, revoked_at 
       FROM refresh_tokens 
       WHERE token_id = $1 AND token_hash = $2`,
      [decoded.jti, tokenHash]
    );
    
    if (!dbToken) {
      return { valid: false, error: 'Refresh token not found' };
    }
    
    if (dbToken.revoked_at) {
      return { valid: false, error: 'Refresh token has been revoked' };
    }
    
    if (new Date(dbToken.expires_at) < new Date()) {
      return { valid: false, error: 'Refresh token has expired' };
    }
    
    // Update last used timestamp
    await db.run(
      'UPDATE refresh_tokens SET last_used_at = CURRENT_TIMESTAMP WHERE token_id = $1',
      [decoded.jti]
    );
    
    return {
      valid: true,
      userId: decoded.userId,
      username: decoded.username,
      role: decoded.role
    };
  } catch (error) {
    logger.error('Refresh token validation error:', error);
    return { 
      valid: false, 
      error: (error as Error).message 
    };
  }
}

/**
 * Revoke a specific refresh token
 */
export async function revokeRefreshToken(tokenId: string): Promise<void> {
  try {
    await db.run(
      'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE token_id = $1',
      [tokenId]
    );
    logger.info(`Refresh token revoked: ${tokenId}`);
  } catch (error) {
    logger.error('Failed to revoke refresh token:', error);
    throw error;
  }
}

/**
 * Revoke all refresh tokens for a user
 */
export async function revokeAllUserRefreshTokens(userId: number): Promise<void> {
  try {
    const result = await db.run(
      'UPDATE refresh_tokens SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = $1 AND revoked_at IS NULL',
      [userId]
    );
    logger.info(`All refresh tokens revoked for user ${userId} (${result.rowCount || 0} tokens)`);
  } catch (error) {
    logger.error('Failed to revoke user refresh tokens:', error);
    throw error;
  }
}

/**
 * Clean up expired refresh tokens
 */
export async function cleanupExpiredRefreshTokens(): Promise<number> {
  try {
    const result = await db.run(
      'DELETE FROM refresh_tokens WHERE expires_at < CURRENT_TIMESTAMP'
    );
    const count = result.rowCount || 0;
    if (count > 0) {
      logger.info(`Cleaned up ${count} expired refresh tokens`);
    }
    return count;
  } catch (error) {
    logger.error('Failed to cleanup expired refresh tokens:', error);
    return 0;
  }
}

/**
 * Get active refresh tokens for a user
 */
export async function getUserRefreshTokens(userId: number): Promise<any[]> {
  try {
    const tokens = await db.query(
      `SELECT token_id, device_info, created_at, last_used_at, expires_at
       FROM refresh_tokens 
       WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > CURRENT_TIMESTAMP
       ORDER BY last_used_at DESC`,
      [userId]
    );
    return tokens.rows;
  } catch (error) {
    logger.error('Failed to get user refresh tokens:', error);
    return [];
  }
}

/**
 * Hash token for secure storage
 */
function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Parse device info from request
 */
export function parseDeviceInfo(userAgent?: string, ipAddress?: string): DeviceInfo {
  const deviceInfo: DeviceInfo = {
    userAgent: userAgent || 'Unknown',
    ipAddress: ipAddress || 'Unknown'
  };
  
  if (userAgent) {
    // Simple browser detection
    if (userAgent.includes('Chrome')) deviceInfo.browser = 'Chrome';
    else if (userAgent.includes('Firefox')) deviceInfo.browser = 'Firefox';
    else if (userAgent.includes('Safari')) deviceInfo.browser = 'Safari';
    else if (userAgent.includes('Edge')) deviceInfo.browser = 'Edge';
    else deviceInfo.browser = 'Other';
    
    // Simple OS detection
    if (userAgent.includes('Windows')) deviceInfo.os = 'Windows';
    else if (userAgent.includes('Mac')) deviceInfo.os = 'macOS';
    else if (userAgent.includes('Linux')) deviceInfo.os = 'Linux';
    else if (userAgent.includes('Android')) deviceInfo.os = 'Android';
    else if (userAgent.includes('iOS')) deviceInfo.os = 'iOS';
    else deviceInfo.os = 'Other';
  }
  
  return deviceInfo;
}

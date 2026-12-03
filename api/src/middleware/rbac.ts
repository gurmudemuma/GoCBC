// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Role-Based Access Control (RBAC) Enforcement Middleware

import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './auth';
import { logger } from '../utils/logger';

/**
 * Enforce organization-scoped data access
 * Ensures users can only access data from their own organization (unless ADMIN)
 */
export const enforceOrganizationScope = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      error: {
        code: 'AUTHENTICATION_ERROR',
        message: 'User not authenticated',
      },
      timestamp: new Date().toISOString(),
    });
  }

  // ADMIN can access all organizations - bypass scope
  if (req.user.role === 'ADMIN') {
    logger.info(`🔓 ADMIN bypass: ${req.user.username} accessing all organizations`);
    next();
    return;
  }

  // For non-admin users, inject organization filter into request
  // This will be used by the route handler to filter data
  (req as any).organizationScope = req.user.org;
  logger.info(`🔒 Organization scope enforced: ${req.user.username} (${req.user.org})`);
  
  next();
};

/**
 * Validate user can only modify users from their own organization
 */
export const enforceOrganizationModification = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      error: {
        code: 'AUTHENTICATION_ERROR',
        message: 'User not authenticated',
      },
      timestamp: new Date().toISOString(),
    });
  }

  // ADMIN can modify users from any organization
  if (req.user.role === 'ADMIN') {
    next();
    return;
  }

  // For non-admin users, check if they're trying to modify a user from their org
  const targetUserId = req.params.id || req.body.userId;
  
  if (!targetUserId) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'User ID required',
      },
      timestamp: new Date().toISOString(),
    });
  }

  // We'll validate organization ownership in the route handler
  // Store the validation requirement
  (req as any).requireOrganizationOwnership = true;
  
  next();
};

/**
 * Role hierarchy - determines which roles can manage other roles
 */
const ROLE_HIERARCHY: Record<string, string[]> = {
  ADMIN: [
    'ADMIN',
    'ECTA', 'ECTA_ADMIN', 'ECTA_OFFICER', 'ECTA_APPROVER',
    'ECX', 'ECX_ADMIN', 'ECX_OPERATOR', 'ECX_APPROVER',
    'NBE', 'NBE_ADMIN', 'NBE_ANALYST', 'NBE_APPROVER', 'NBE OFFICER',
    'BANK', 'BANKS', 'BANK_ADMIN', 'BANK_MAKER', 'BANK_CHECKER', 'BANK_APPROVER', 'BANK OFFICER', 'FOREX OFFICER',
    'CUSTOMS', 'CUSTOMS_ADMIN', 'CUSTOMS_INSPECTOR', 'CUSTOMS_APPROVER',
    'SHIPPING', 'SHIPPING_ADMIN', 'SHIPPING_OPERATOR', 'SHIPPING_APPROVER',
    'EXPORTER', 'APPLICANT'
  ],
  ECTA: ['EXPORTER', 'ECTA_OFFICER', 'ECTA_APPROVER'],
  ECTA_ADMIN: ['EXPORTER', 'ECTA_OFFICER', 'ECTA_APPROVER'],
  ECX: ['EXPORTER', 'ECX_OPERATOR', 'ECX_APPROVER'],
  ECX_ADMIN: ['EXPORTER', 'ECX_OPERATOR', 'ECX_APPROVER'],
  NBE: ['NBE_ANALYST', 'NBE_APPROVER', 'NBE OFFICER'],
  NBE_ADMIN: ['NBE_ANALYST', 'NBE_APPROVER', 'NBE OFFICER'],
  BANKS: ['BANK_MAKER', 'BANK_CHECKER', 'BANK_APPROVER', 'BANK OFFICER', 'FOREX OFFICER'],
  BANK_ADMIN: ['BANK_MAKER', 'BANK_CHECKER', 'BANK_APPROVER', 'BANK OFFICER', 'FOREX OFFICER'],
  CUSTOMS: ['CUSTOMS_INSPECTOR', 'CUSTOMS_APPROVER'],
  CUSTOMS_ADMIN: ['CUSTOMS_INSPECTOR', 'CUSTOMS_APPROVER'],
  SHIPPING: ['SHIPPING_OPERATOR', 'SHIPPING_APPROVER'],
  SHIPPING_ADMIN: ['SHIPPING_OPERATOR', 'SHIPPING_APPROVER'],
  EXPORTER: [],
};

/**
 * Check if user can create/manage users of a specific role
 */
export const canManageRole = (userRole: string, targetRole: string): boolean => {
  const normalizedUserRole = String(userRole || '').toUpperCase();
  const normalizedTargetRole = String(targetRole || '').toUpperCase();
  const manageableRoles = ROLE_HIERARCHY[normalizedUserRole] || [];
  return manageableRoles.includes(normalizedTargetRole) || normalizedUserRole === 'ADMIN';
};

/**
 * Enforce role management permissions
 */
export const enforceRoleManagement = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      error: {
        code: 'AUTHENTICATION_ERROR',
        message: 'User not authenticated',
      },
      timestamp: new Date().toISOString(),
    });
  }

  const targetRole = req.body.role;
  
  if (!targetRole) {
    // No role specified, continue (will be validated elsewhere)
    next();
    return;
  }

  if (!canManageRole(req.user.role, targetRole)) {
    logger.warn(`⚠️ Role management denied: ${req.user.username} (${req.user.role}) cannot manage ${targetRole}`);
    return res.status(403).json({
      success: false,
      error: {
        code: 'AUTHORIZATION_ERROR',
        message: `You do not have permission to manage users with role: ${targetRole}`,
        userRole: req.user.role,
        targetRole,
      },
      timestamp: new Date().toISOString(),
    });
  }

  next();
};

/**
 * Permission checker helper
 */
export const hasPermission = (
  user: NonNullable<AuthenticatedRequest['user']>,
  permission: string
): boolean => {
  return (
    user.permissions.includes(permission) ||
    user.permissions.includes('admin:system')
  );
};

/**
 * Check multiple permissions (requires ALL)
 */
export const hasAllPermissions = (
  user: NonNullable<AuthenticatedRequest['user']>,
  permissions: string[]
): boolean => {
  if (user.permissions.includes('admin:system')) {
    return true;
  }
  return permissions.every(permission => user.permissions.includes(permission));
};

/**
 * Check multiple permissions (requires ANY)
 */
export const hasAnyPermission = (
  user: NonNullable<AuthenticatedRequest['user']>,
  permissions: string[]
): boolean => {
  if (user.permissions.includes('admin:system')) {
    return true;
  }
  return permissions.some(permission => user.permissions.includes(permission));
};

/**
 * Middleware to require specific role(s) for access
 * Usage: requireRole(['EXPORTER']) or requireRole(['BANKS', 'BANK_ADMIN'])
 */
export const requireRole = (allowedRoles: string[]) => {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'AUTHENTICATION_ERROR',
          message: 'User not authenticated',
        },
        timestamp: new Date().toISOString(),
      });
    }

    // ADMIN can access everything
    if (req.user.role === 'ADMIN') {
      logger.info(`🔓 ADMIN bypass: ${req.user.username} accessing ${req.method} ${req.path}`);
      next();
      return;
    }

    // Check if user's role is in allowed roles
    const userRole = req.user.role.toUpperCase();
    const allowed = allowedRoles.map(r => r.toUpperCase()).includes(userRole);

    if (!allowed) {
      logger.warn(`❌ RBAC: ${req.user.username} (${req.user.role}) denied access to ${req.method} ${req.path}. Required: ${allowedRoles.join(' or ')}`);
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: `Access denied. Required role: ${allowedRoles.join(' or ')}. Your role: ${req.user.role}`,
        },
        timestamp: new Date().toISOString(),
      });
    }

    logger.info(`✅ RBAC: ${req.user.username} (${req.user.role}) allowed access to ${req.method} ${req.path}`);
    next();
  };
};

/**
 * Middleware to log all access attempts for security audit
 */
export const auditAccess = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  if (req.user) {
    logger.info(`🔐 Access: ${req.user.username} (${req.user.role}) -> ${req.method} ${req.path}`, {
      userId: req.user.userId,
      organization: req.user.org,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }
  next();
};

export default {
  enforceOrganizationScope,
  enforceOrganizationModification,
  enforceRoleManagement,
  canManageRole,
  hasPermission,
  hasAllPermissions,
  hasAnyPermission,
  requireRole,
  auditAccess,
};

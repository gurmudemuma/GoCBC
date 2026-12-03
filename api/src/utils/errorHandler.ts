// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Centralized Error Handling Utilities

/**
 * Base application error class with HTTP status code support.
 * All custom errors should extend this class.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly isOperational: boolean;

  constructor(message: string, statusCode: number = 500, code: string = 'INTERNAL_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
    
    // Maintains proper stack trace for where error was thrown (only in V8)
    Error.captureStackTrace(this, this.constructor);
    
    // Set the prototype explicitly for proper instanceof checks
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

/**
 * 400 Bad Request - Validation errors, malformed requests
 */
export class ValidationError extends AppError {
  constructor(message: string, code: string = 'VALIDATION_ERROR') {
    super(message, 400, code);
    Object.setPrototypeOf(this, ValidationError.prototype);
  }
}

/**
 * 401 Unauthorized - Authentication required or failed
 */
export class UnauthorizedError extends AppError {
  constructor(message: string = 'Authentication required', code: string = 'UNAUTHORIZED') {
    super(message, 401, code);
    Object.setPrototypeOf(this, UnauthorizedError.prototype);
  }
}

/**
 * 403 Forbidden - Authenticated but insufficient permissions
 */
export class ForbiddenError extends AppError {
  constructor(message: string = 'Insufficient permissions', code: string = 'FORBIDDEN') {
    super(message, 403, code);
    Object.setPrototypeOf(this, ForbiddenError.prototype);
  }
}

/**
 * 404 Not Found - Resource does not exist
 */
export class NotFoundError extends AppError {
  constructor(resource: string, code: string = 'NOT_FOUND') {
    super(`${resource} not found`, 404, code);
    Object.setPrototypeOf(this, NotFoundError.prototype);
  }
}

/**
 * 409 Conflict - Resource already exists or state conflict
 */
export class ConflictError extends AppError {
  constructor(message: string, code: string = 'CONFLICT') {
    super(message, 409, code);
    Object.setPrototypeOf(this, ConflictError.prototype);
  }
}

/**
 * 422 Unprocessable Entity - Business logic validation failure
 */
export class BusinessLogicError extends AppError {
  constructor(message: string, code: string = 'BUSINESS_LOGIC_ERROR') {
    super(message, 422, code);
    Object.setPrototypeOf(this, BusinessLogicError.prototype);
  }
}

/**
 * 502 Bad Gateway - Hyperledger Fabric chaincode errors
 * Used when blockchain operations fail
 */
export class ChaincodeError extends AppError {
  public readonly chaincodeMessage?: string;
  public readonly functionName?: string;

  constructor(
    message: string, 
    code: string = 'CHAINCODE_ERROR',
    chaincodeMessage?: string,
    functionName?: string
  ) {
    super(message, 502, code);
    this.chaincodeMessage = chaincodeMessage;
    this.functionName = functionName;
    Object.setPrototypeOf(this, ChaincodeError.prototype);
  }
}

/**
 * 503 Service Unavailable - External service errors (IPFS, Database, etc.)
 */
export class ServiceUnavailableError extends AppError {
  constructor(service: string, code: string = 'SERVICE_UNAVAILABLE') {
    super(`${service} is currently unavailable`, 503, code);
    Object.setPrototypeOf(this, ServiceUnavailableError.prototype);
  }
}

/**
 * Error code constants for consistent error codes across the application
 */
export const ErrorCodes = {
  // General
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  
  // Authentication & Authorization
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  TOKEN_INVALID: 'TOKEN_INVALID',
  INSUFFICIENT_PERMISSIONS: 'INSUFFICIENT_PERMISSIONS',
  
  // Business Logic
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  BUSINESS_RULE_VIOLATION: 'BUSINESS_RULE_VIOLATION',
  DUPLICATE_ENTRY: 'DUPLICATE_ENTRY',
  
  // Blockchain
  CHAINCODE_ERROR: 'CHAINCODE_ERROR',
  CHAINCODE_INVOKE_FAILED: 'CHAINCODE_INVOKE_FAILED',
  CHAINCODE_QUERY_FAILED: 'CHAINCODE_QUERY_FAILED',
  LEDGER_READ_FAILED: 'LEDGER_READ_FAILED',
  LEDGER_WRITE_FAILED: 'LEDGER_WRITE_FAILED',
  
  // External Services
  DATABASE_ERROR: 'DATABASE_ERROR',
  IPFS_ERROR: 'IPFS_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  
  // Document Management
  DOCUMENT_UPLOAD_FAILED: 'DOCUMENT_UPLOAD_FAILED',
  DOCUMENT_NOT_FOUND: 'DOCUMENT_NOT_FOUND',
  DOCUMENT_VERIFICATION_FAILED: 'DOCUMENT_VERIFICATION_FAILED',
  
  // Payment & Banking
  PAYMENT_FAILED: 'PAYMENT_FAILED',
  LC_OPERATION_FAILED: 'LC_OPERATION_FAILED',
  FOREX_ALLOCATION_FAILED: 'FOREX_ALLOCATION_FAILED',
  SETTLEMENT_FAILED: 'SETTLEMENT_FAILED',
  
  // Shipping & Customs
  SHIPMENT_OPERATION_FAILED: 'SHIPMENT_OPERATION_FAILED',
  CUSTOMS_OPERATION_FAILED: 'CUSTOMS_OPERATION_FAILED',
  BOOKING_FAILED: 'BOOKING_FAILED',
  
  // Quality & Compliance
  INSPECTION_FAILED: 'INSPECTION_FAILED',
  QUALITY_CHECK_FAILED: 'QUALITY_CHECK_FAILED',
  COMPLIANCE_VIOLATION: 'COMPLIANCE_VIOLATION',
} as const;

/**
 * Type guard to check if an error is an operational error (expected)
 */
export function isOperationalError(error: Error): boolean {
  if (error instanceof AppError) {
    return error.isOperational;
  }
  return false;
}

/**
 * Extract error details from various error types
 */
export function extractErrorDetails(error: unknown): {
  message: string;
  code: string;
  statusCode: number;
  stack?: string;
} {
  // AppError instances
  if (error instanceof AppError) {
    return {
      message: error.message,
      code: error.code,
      statusCode: error.statusCode,
      stack: error.stack,
    };
  }
  
  // Standard Error instances
  if (error instanceof Error) {
    return {
      message: error.message,
      code: ErrorCodes.INTERNAL_ERROR,
      statusCode: 500,
      stack: error.stack,
    };
  }
  
  // String errors
  if (typeof error === 'string') {
    return {
      message: error,
      code: ErrorCodes.INTERNAL_ERROR,
      statusCode: 500,
    };
  }
  
  // Unknown error types
  return {
    message: 'An unknown error occurred',
    code: ErrorCodes.INTERNAL_ERROR,
    statusCode: 500,
  };
}

/**
 * Error factory functions for common scenarios
 */
export const ErrorFactory = {
  notFound: (resource: string) => new NotFoundError(resource),
  
  unauthorized: (message?: string) => new UnauthorizedError(message),
  
  forbidden: (message?: string) => new ForbiddenError(message),
  
  validation: (message: string, code?: string) => new ValidationError(message, code),
  
  conflict: (message: string, code?: string) => new ConflictError(message, code),
  
  chaincode: (message: string, functionName?: string) => 
    new ChaincodeError(message, ErrorCodes.CHAINCODE_ERROR, undefined, functionName),
  
  businessLogic: (message: string, code?: string) => 
    new BusinessLogicError(message, code),
  
  serviceUnavailable: (service: string) => new ServiceUnavailableError(service),
  
  invalidStateTransition: (currentState: string, attemptedAction: string) =>
    new BusinessLogicError(
      `Cannot ${attemptedAction} from state ${currentState}`,
      ErrorCodes.INVALID_STATE_TRANSITION
    ),
};

/**
 * Wrap async route handlers to catch errors and pass to error middleware
 * Usage: router.get('/path', asyncHandler(async (req, res) => { ... }))
 */
export function asyncHandler(
  fn: (req: any, res: any, next: any) => Promise<any>
) {
  return (req: any, res: any, next: any) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

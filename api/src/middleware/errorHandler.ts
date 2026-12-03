// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Global Error Handling Middleware

import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';
import { AppError, isOperationalError, extractErrorDetails, ErrorCodes } from '../utils/errorHandler';

/**
 * Global error handling middleware for Express
 * This middleware should be registered AFTER all routes in server.ts
 * 
 * Features:
 * - Maps error types to appropriate HTTP status codes
 * - Logs errors with appropriate severity levels
 * - Returns consistent error response format
 * - Handles special cases: validation errors, JWT errors, chaincode errors
 * - Prevents stack trace exposure in production
 * 
 * @param error Error object (can be any type)
 * @param req Express request object
 * @param res Express response object
 * @param next Express next function
 */
export function errorHandler(
  error: Error | AppError | any,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // If response already sent, delegate to default Express error handler
  if (res.headersSent) {
    return next(error);
  }

  // Extract error details
  const errorDetails = extractErrorDetails(error);
  const { message, code, statusCode, stack } = errorDetails;

  // Determine log level based on status code
  const logLevel = statusCode >= 500 ? 'error' : 'warn';
  
  // Log the error with context
  const logMessage = `[${req.method}] ${req.path} - ${code}: ${message}`;
  const logContext = {
    method: req.method,
    path: req.path,
    statusCode,
    code,
    message,
    userId: (req as any).user?.userId,
    organization: (req as any).user?.org,
    ip: req.ip,
  };

  if (logLevel === 'error') {
    logger.error(logMessage, { ...logContext, stack });
  } else {
    logger.warn(logMessage, logContext);
  }

  // Build error response
  const errorResponse: any = {
    success: false,
    error: {
      code,
      message,
    },
    timestamp: new Date().toISOString(),
  };

  // Include stack trace in development mode only
  if (process.env.NODE_ENV !== 'production' && stack) {
    errorResponse.stack = stack;
  }

  // Add additional error details for specific error types
  if (error instanceof AppError) {
    // For ChaincodeError, include chaincode-specific details
    if ((error as any).chaincodeMessage) {
      errorResponse.error.details = (error as any).chaincodeMessage;
    }
    if ((error as any).functionName) {
      errorResponse.error.functionName = (error as any).functionName;
    }
  }

  // Handle express-validator validation errors
  if (error.name === 'ValidationError' || error.errors) {
    errorResponse.error.code = ErrorCodes.VALIDATION_ERROR;
    if (error.errors && Array.isArray(error.errors)) {
      errorResponse.error.validationErrors = error.errors;
    }
  }

  // Handle JWT errors
  if (error.name === 'JsonWebTokenError') {
    errorResponse.error.code = ErrorCodes.TOKEN_INVALID;
    errorResponse.error.message = 'Invalid authentication token';
    res.status(401).json(errorResponse);
    return;
  }

  if (error.name === 'TokenExpiredError') {
    errorResponse.error.code = ErrorCodes.TOKEN_EXPIRED;
    errorResponse.error.message = 'Authentication token has expired';
    res.status(401).json(errorResponse);
    return;
  }

  // Handle Multer file upload errors
  if (error.name === 'MulterError') {
    errorResponse.error.code = ErrorCodes.DOCUMENT_UPLOAD_FAILED;
    errorResponse.error.message = `File upload error: ${error.message}`;
    res.status(400).json(errorResponse);
    return;
  }

  // Handle database errors (PostgreSQL)
  if (error.code && typeof error.code === 'string' && error.code.startsWith('23')) {
    // PostgreSQL constraint violation errors (23xxx)
    if (error.code === '23505') {
      // Unique constraint violation
      errorResponse.error.code = ErrorCodes.DUPLICATE_ENTRY;
      errorResponse.error.message = 'Resource already exists';
      res.status(409).json(errorResponse);
      return;
    }
    errorResponse.error.code = ErrorCodes.DATABASE_ERROR;
    errorResponse.error.message = 'Database constraint violation';
    res.status(400).json(errorResponse);
    return;
  }

  // Send error response
  res.status(statusCode).json(errorResponse);
}

/**
 * Handle 404 Not Found errors for undefined routes
 * This middleware should be registered BEFORE the global error handler
 * but AFTER all defined routes
 * 
 * @param req Express request object
 * @param res Express response object
 * @param next Express next function
 */
export function notFoundHandler(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const error = new AppError(
    `Route ${req.method} ${req.path} not found`,
    404,
    ErrorCodes.NOT_FOUND
  );
  next(error);
}

/**
 * Async error wrapper for route handlers
 * Automatically catches async errors and passes them to error middleware
 * 
 * Usage:
 * router.get('/path', asyncErrorHandler(async (req, res) => {
 *   // async code that might throw
 * }));
 * 
 * @param fn Async route handler function
 */
export function asyncErrorHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<any>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * Operational error handler (expected errors)
 * Logs and continues operation
 * 
 * @param error Error object
 * @param context Error context for logging
 */
export function handleOperationalError(error: Error, context?: string): void {
  const details = extractErrorDetails(error);
  logger.warn(`Operational error${context ? ` in ${context}` : ''}: ${details.message}`, {
    code: details.code,
    context,
  });
}

/**
 * Programmer error handler (unexpected errors)
 * Logs critical error - in production should trigger alerts
 * 
 * @param error Error object
 * @param context Error context for logging
 */
export function handleProgrammerError(error: Error, context?: string): void {
  const details = extractErrorDetails(error);
  logger.error(`Programmer error${context ? ` in ${context}` : ''}: ${details.message}`, {
    code: details.code,
    stack: details.stack,
    context,
  });
  
  // In production, this should trigger monitoring alerts
  // For now, we just log it critically
}

/**
 * Middleware to log all requests
 * Useful for debugging and monitoring
 * 
 * @param req Express request object
 * @param res Express response object
 * @param next Express next function
 */
export function requestLogger(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const start = Date.now();
  
  res.on('finish', () => {
    const duration = Date.now() - start;
    const logLevel = res.statusCode >= 400 ? 'warn' : 'info';
    
    logger[logLevel](`[${req.method}] ${req.path} - ${res.statusCode} (${duration}ms)`, {
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      duration,
      userId: (req as any).user?.userId,
      organization: (req as any).user?.org,
    });
  });
  
  next();
}

export default errorHandler;

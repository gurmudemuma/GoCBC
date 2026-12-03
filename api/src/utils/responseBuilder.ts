// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Response Builder Utilities - Consistent API Response Format

import { Response } from 'express';
import { AppError, extractErrorDetails } from './errorHandler';

/**
 * Standard success response format
 * Maintains backward compatibility with existing API responses
 * 
 * @param res Express response object
 * @param data Response data payload
 * @param statusCode HTTP status code (default: 200)
 * @param meta Optional metadata (pagination, etc.)
 */
export function successResponse<T>(
  res: Response,
  data: T,
  statusCode: number = 200,
  meta?: Record<string, any>
): Response {
  const response: any = {
    success: true,
    data,
    timestamp: new Date().toISOString(),
  };

  // Add metadata if provided (for pagination, etc.)
  if (meta) {
    response.meta = meta;
  }

  return res.status(statusCode).json(response);
}

/**
 * Standard error response format
 * Maintains backward compatibility with existing error responses
 * 
 * @param res Express response object
 * @param error Error object (AppError, Error, or unknown)
 * @param statusCode Optional HTTP status code override
 */
export function errorResponse(
  res: Response,
  error: unknown,
  statusCode?: number
): Response {
  const errorDetails = extractErrorDetails(error);
  
  // Use provided status code or extract from error
  const finalStatusCode = statusCode || errorDetails.statusCode;

  const response = {
    success: false,
    error: {
      code: errorDetails.code,
      message: errorDetails.message,
    },
    timestamp: new Date().toISOString(),
  };

  // Include stack trace in development mode only
  if (process.env.NODE_ENV !== 'production' && errorDetails.stack) {
    (response as any).stack = errorDetails.stack;
  }

  return res.status(finalStatusCode).json(response);
}

/**
 * Paginated response format
 * For list endpoints with pagination support
 * 
 * @param res Express response object
 * @param data Array of data items
 * @param page Current page number (1-indexed)
 * @param limit Items per page
 * @param total Total number of items
 */
export function paginatedResponse<T>(
  res: Response,
  data: T[],
  page: number,
  limit: number,
  total: number
): Response {
  const totalPages = Math.ceil(total / limit);
  
  return successResponse(
    res,
    data,
    200,
    {
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    }
  );
}

/**
 * Created resource response (HTTP 201)
 * Used when a new resource is successfully created
 * 
 * @param res Express response object
 * @param data Created resource data
 * @param resourceId Optional resource ID or location
 */
export function createdResponse<T>(
  res: Response,
  data: T,
  resourceId?: string
): Response {
  const response = successResponse(res, data, 201);
  
  // Add Location header if resource ID provided
  if (resourceId) {
    res.setHeader('Location', resourceId);
  }
  
  return response;
}

/**
 * No content response (HTTP 204)
 * Used for successful operations that don't return data (e.g., DELETE)
 * 
 * @param res Express response object
 */
export function noContentResponse(res: Response): Response {
  return res.status(204).send();
}

/**
 * Accepted response (HTTP 202)
 * Used for asynchronous operations that have been accepted for processing
 * 
 * @param res Express response object
 * @param message Optional status message
 * @param taskId Optional task/job ID for tracking
 */
export function acceptedResponse(
  res: Response,
  message: string = 'Request accepted for processing',
  taskId?: string
): Response {
  const data: any = { message };
  if (taskId) {
    data.taskId = taskId;
  }
  return successResponse(res, data, 202);
}

/**
 * Convert legacy error response format to new format
 * Useful during migration period
 * 
 * @param error Any error object
 * @returns Standardized error object
 */
export function normalizeError(error: unknown): {
  code: string;
  message: string;
  statusCode: number;
} {
  const details = extractErrorDetails(error);
  return {
    code: details.code,
    message: details.message,
    statusCode: details.statusCode,
  };
}

/**
 * Helper to send consistent validation error responses
 * Used with express-validator results
 * 
 * @param res Express response object
 * @param errors Validation errors array
 */
export function validationErrorResponse(
  res: Response,
  errors: Array<{ field?: string; message: string }>
): Response {
  const errorMessages = errors.map(err => 
    err.field ? `${err.field}: ${err.message}` : err.message
  ).join(', ');

  return errorResponse(
    res,
    {
      message: `Validation failed: ${errorMessages}`,
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    },
    400
  );
}

/**
 * Helper to send consistent chaincode error responses
 * Used when Fabric operations fail
 * 
 * @param res Express response object
 * @param functionName Chaincode function that failed
 * @param error Original error
 */
export function chaincodeErrorResponse(
  res: Response,
  functionName: string,
  error: unknown
): Response {
  const errorDetails = extractErrorDetails(error);
  
  return errorResponse(
    res,
    {
      message: `Chaincode operation failed: ${functionName}`,
      code: 'CHAINCODE_ERROR',
      statusCode: 502,
      details: errorDetails.message,
    },
    502
  );
}

/**
 * Response builder object with all helper methods
 * Can be used as a namespace: ResponseBuilder.success(res, data)
 */
export const ResponseBuilder = {
  success: successResponse,
  error: errorResponse,
  paginated: paginatedResponse,
  created: createdResponse,
  noContent: noContentResponse,
  accepted: acceptedResponse,
  validationError: validationErrorResponse,
  chaincodeError: chaincodeErrorResponse,
  normalize: normalizeError,
};

export default ResponseBuilder;

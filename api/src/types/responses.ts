// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Common Response Type Definitions

/**
 * Base API response interface
 * All API responses should conform to this structure
 */
export interface ApiResponse<T = any> {
  success: boolean;
  timestamp: string;
  data?: T;
  error?: ErrorDetails;
  meta?: ResponseMeta;
}

/**
 * Success response type
 * Used when operation completes successfully
 */
export interface SuccessResponse<T = any> {
  success: true;
  data: T;
  timestamp: string;
  meta?: ResponseMeta;
}

/**
 * Error response type
 * Used when operation fails
 */
export interface ErrorResponse {
  success: false;
  error: ErrorDetails;
  timestamp: string;
  stack?: string; // Only in development mode
}

/**
 * Error details structure
 * Consistent error information across all error responses
 */
export interface ErrorDetails {
  code: string;
  message: string;
  details?: string;
  validationErrors?: ValidationError[];
  functionName?: string; // For chaincode errors
}

/**
 * Validation error details
 * Used in validation error responses
 */
export interface ValidationError {
  field?: string;
  message: string;
  value?: any;
}

/**
 * Paginated response type
 * Used for list endpoints with pagination
 */
export interface PaginatedResponse<T = any> {
  success: true;
  data: T[];
  timestamp: string;
  meta: PaginationMeta;
}

/**
 * Pagination metadata
 */
export interface PaginationMeta {
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}

/**
 * Generic response metadata
 * Can include pagination, filters, sorting, etc.
 */
export interface ResponseMeta {
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
  filters?: Record<string, any>;
  sorting?: {
    field: string;
    order: 'asc' | 'desc';
  };
  [key: string]: any;
}

/**
 * Async operation response (HTTP 202)
 * Used when operation is accepted for async processing
 */
export interface AcceptedResponse {
  success: true;
  data: {
    message: string;
    taskId?: string;
    estimatedCompletion?: string;
  };
  timestamp: string;
}

/**
 * Blockchain transaction response
 * Used for chaincode invoke operations
 */
export interface BlockchainTransactionResponse<T = any> {
  success: true;
  data: T;
  timestamp: string;
  meta: {
    transactionId: string;
    blockNumber?: number;
    chaincodeName?: string;
    functionName?: string;
  };
}

/**
 * Type guard to check if response is successful
 */
export function isSuccessResponse<T>(
  response: ApiResponse<T>
): response is SuccessResponse<T> {
  return response.success === true;
}

/**
 * Type guard to check if response is an error
 */
export function isErrorResponse(
  response: ApiResponse<any>
): response is ErrorResponse {
  return response.success === false;
}

/**
 * Type guard to check if response is paginated
 */
export function isPaginatedResponse<T>(
  response: ApiResponse<T[]>
): response is PaginatedResponse<T> {
  return (
    response.success === true &&
    'meta' in response &&
    response.meta !== undefined &&
    'pagination' in response.meta
  );
}

/**
 * HTTP status code types for type safety
 */
export type SuccessStatusCode = 200 | 201 | 202 | 204;
export type ClientErrorStatusCode = 400 | 401 | 403 | 404 | 409 | 422;
export type ServerErrorStatusCode = 500 | 502 | 503;
export type StatusCode = SuccessStatusCode | ClientErrorStatusCode | ServerErrorStatusCode;

/**
 * Common error codes as types for autocomplete
 */
export type ErrorCode = 
  | 'INTERNAL_ERROR'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_CREDENTIALS'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_INVALID'
  | 'INSUFFICIENT_PERMISSIONS'
  | 'INVALID_STATE_TRANSITION'
  | 'BUSINESS_RULE_VIOLATION'
  | 'DUPLICATE_ENTRY'
  | 'CHAINCODE_ERROR'
  | 'CHAINCODE_INVOKE_FAILED'
  | 'CHAINCODE_QUERY_FAILED'
  | 'LEDGER_READ_FAILED'
  | 'LEDGER_WRITE_FAILED'
  | 'DATABASE_ERROR'
  | 'IPFS_ERROR'
  | 'SERVICE_UNAVAILABLE'
  | 'DOCUMENT_UPLOAD_FAILED'
  | 'DOCUMENT_NOT_FOUND'
  | 'DOCUMENT_VERIFICATION_FAILED'
  | 'PAYMENT_FAILED'
  | 'LC_OPERATION_FAILED'
  | 'FOREX_ALLOCATION_FAILED'
  | 'SETTLEMENT_FAILED'
  | 'SHIPMENT_OPERATION_FAILED'
  | 'CUSTOMS_OPERATION_FAILED'
  | 'BOOKING_FAILED'
  | 'INSPECTION_FAILED'
  | 'QUALITY_CHECK_FAILED'
  | 'COMPLIANCE_VIOLATION';

/**
 * Request filter parameters for list endpoints
 */
export interface ListRequestFilters {
  page?: number;
  limit?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  search?: string;
  status?: string;
  [key: string]: any;
}

/**
 * Common list response options
 */
export interface ListResponseOptions {
  includeMetadata?: boolean;
  includeFilters?: boolean;
  includeCount?: boolean;
}

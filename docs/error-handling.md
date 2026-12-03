# Error Handling Guide

This document describes the centralized error handling system implemented in the CECBS API.

## Overview

The API uses a **three-layer error handling architecture** that provides:

- **Consistent error responses** across all endpoints
- **Type-safe error handling** with TypeScript
- **Centralized error logging** with appropriate severity levels
- **Backward compatibility** with existing API contracts

## Architecture

```
┌─────────────────────────────────────────────────┐
│  Route Handlers                                  │
│  - Throw typed errors (ValidationError, etc.)   │
│  - Use response builders for success cases      │
└──────────────────┬──────────────────────────────┘
                   │
┌──────────────────▼──────────────────────────────┐
│  Error Handling Middleware                       │
│  - Catches all thrown errors                     │
│  - Maps to HTTP status codes                     │
│  - Logs appropriately                            │
│  - Returns standardized responses                │
└──────────────────┬──────────────────────────────┘
                   │
┌──────────────────▼──────────────────────────────┐
│  Utilities & Types                               │
│  - Custom error classes                          │
│  - Response builders                             │
│  - TypeScript interfaces                         │
└──────────────────────────────────────────────────┘
```

## Key Components

### 1. Error Classes (`api/src/utils/errorHandler.ts`)

#### Base Error Class

```typescript
class AppError extends Error {
  statusCode: number;
  code: string;
  isOperational: boolean;
}
```

#### Specific Error Classes

- **ValidationError** (400) - Validation failures, malformed requests
- **UnauthorizedError** (401) - Authentication required or failed
- **ForbiddenError** (403) - Insufficient permissions
- **NotFoundError** (404) - Resource does not exist
- **ConflictError** (409) - Resource already exists or state conflict
- **BusinessLogicError** (422) - Business rule violations
- **ChaincodeError** (502) - Hyperledger Fabric chaincode errors
- **ServiceUnavailableError** (503) - External service failures

### 2. Response Builders (`api/src/utils/responseBuilder.ts`)

#### Success Responses

```typescript
// Standard success (200)
successResponse(res, data, statusCode?, meta?)

// Created resource (201)
createdResponse(res, data, resourceId?)

// No content (204)
noContentResponse(res)

// Accepted for async processing (202)
acceptedResponse(res, message, taskId?)

// Paginated data
paginatedResponse(res, data, page, limit, total)
```

#### Error Responses

```typescript
// Standard error response
errorResponse(res, error, statusCode?)

// Validation errors
validationErrorResponse(res, errors)

// Chaincode errors
chaincodeErrorResponse(res, functionName, error)
```

### 3. Global Error Middleware (`api/src/middleware/errorHandler.ts`)

Catches all errors thrown in route handlers and:

- Maps error types to appropriate HTTP status codes
- Logs errors with context (method, path, user, org)
- Returns consistent error response format
- Hides stack traces in production
- Handles special cases (JWT errors, validation errors, database errors)

### 4. TypeScript Types (`api/src/types/responses.ts`)

Provides type definitions for:

- `ApiResponse<T>` - Base response interface
- `SuccessResponse<T>` - Success response type
- `ErrorResponse` - Error response type
- `PaginatedResponse<T>` - Paginated data response
- `ErrorDetails` - Error object structure

## Response Format

### Success Response

```json
{
  "success": true,
  "data": { ... },
  "timestamp": "2026-12-03T10:30:00.000Z",
  "meta": { ... }  // Optional
}
```

### Error Response

```json
{
  "success": false,
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-readable error message"
  },
  "timestamp": "2026-12-03T10:30:00.000Z",
  "stack": "..."  // Only in development
}
```

## Usage Guide

### Before (Old Pattern)

```typescript
router.get('/resource/:id', async (req, res) => {
  try {
    const result = await someService.getData(req.params.id);
    
    res.json({
      success: true,
      data: result,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error('Error fetching resource:', error);
    res.status(500).json({
      success: false,
      error: { code: 'FETCH_FAILED', message: 'Failed to fetch resource' },
      timestamp: new Date().toISOString(),
    });
  }
});
```

### After (New Pattern)

```typescript
import { successResponse } from '../utils/responseBuilder';
import { NotFoundError } from '../utils/errorHandler';

router.get('/resource/:id', async (req, res, next) => {
  try {
    const result = await someService.getData(req.params.id);
    
    if (!result) {
      throw new NotFoundError('Resource');
    }
    
    return successResponse(res, result);
  } catch (error: any) {
    next(error);  // Pass to error middleware
  }
});
```

**Benefits:**
- 50% less code
- No duplicate error handling logic
- Type-safe errors
- Consistent responses
- Better error logging

## Common Patterns

### 1. Not Found Resources

```typescript
const resource = await db.get('SELECT * FROM table WHERE id = $1', [id]);
if (!resource) {
  throw new NotFoundError('Resource');
}
```

### 2. Validation Errors

```typescript
if (!isValidEmail(email)) {
  throw new ValidationError('Invalid email format', ErrorCodes.VALIDATION_ERROR);
}
```

### 3. Business Logic Errors

```typescript
if (currentStatus !== 'PENDING') {
  throw new BusinessLogicError(
    `Cannot approve when status is ${currentStatus}`,
    ErrorCodes.INVALID_STATE_TRANSITION
  );
}
```

### 4. Chaincode Errors

```typescript
const result = await fabricService.invokeChaincode('UpdateLC', params);
if (!result.success) {
  throw new ChaincodeError(
    'Failed to update LC on blockchain',
    ErrorCodes.CHAINCODE_INVOKE_FAILED,
    result.error,
    'UpdateLC'
  );
}
```

### 5. Unauthorized Access

```typescript
if (!user || user.role !== 'ADMIN') {
  throw new ForbiddenError('Admin access required');
}
```

### 6. Paginated Responses

```typescript
const items = await db.all('SELECT * FROM table LIMIT $1 OFFSET $2', [limit, offset]);
const total = await db.get('SELECT COUNT(*) as count FROM table');

return paginatedResponse(res, items, page, limit, total.count);
```

## Error Codes

Standard error codes are defined in `ErrorCodes` constant:

### General
- `INTERNAL_ERROR` - Unexpected server error
- `VALIDATION_ERROR` - Input validation failed
- `UNAUTHORIZED` - Authentication required
- `FORBIDDEN` - Insufficient permissions
- `NOT_FOUND` - Resource not found
- `CONFLICT` - Resource conflict

### Authentication
- `INVALID_CREDENTIALS` - Wrong username/password
- `TOKEN_EXPIRED` - JWT token expired
- `TOKEN_INVALID` - Invalid JWT token

### Business Logic
- `INVALID_STATE_TRANSITION` - Illegal state change
- `BUSINESS_RULE_VIOLATION` - Business rule violation
- `DUPLICATE_ENTRY` - Resource already exists

### Blockchain
- `CHAINCODE_ERROR` - General chaincode error
- `CHAINCODE_INVOKE_FAILED` - Chaincode invoke failed
- `CHAINCODE_QUERY_FAILED` - Chaincode query failed
- `LEDGER_READ_FAILED` - Failed to read from ledger
- `LEDGER_WRITE_FAILED` - Failed to write to ledger

### External Services
- `DATABASE_ERROR` - Database operation failed
- `IPFS_ERROR` - IPFS operation failed
- `SERVICE_UNAVAILABLE` - External service unavailable

### Domain-Specific
- `DOCUMENT_UPLOAD_FAILED` - Document upload failed
- `PAYMENT_FAILED` - Payment processing failed
- `LC_OPERATION_FAILED` - LC operation failed
- `FOREX_ALLOCATION_FAILED` - Forex allocation failed
- `SHIPMENT_OPERATION_FAILED` - Shipment operation failed
- `CUSTOMS_OPERATION_FAILED` - Customs operation failed
- `INSPECTION_FAILED` - Quality inspection failed

## Migration Guide

### Step 1: Add Imports

```typescript
import { successResponse, errorResponse } from '../utils/responseBuilder';
import { 
  AppError, 
  NotFoundError, 
  ValidationError, 
  ErrorCodes 
} from '../utils/errorHandler';
```

### Step 2: Update Handler Signature

Change `async (req, res)` to `async (req, res, next)` to pass errors to middleware.

### Step 3: Replace Success Responses

```typescript
// Before
res.json({
  success: true,
  data: result,
  timestamp: new Date().toISOString(),
});

// After
return successResponse(res, result);
```

### Step 4: Replace Error Handling

```typescript
// Before
catch (error) {
  logger.error('Error:', error);
  res.status(500).json({
    success: false,
    error: { code: 'ERROR_CODE', message: 'Error message' },
    timestamp: new Date().toISOString(),
  });
}

// After
catch (error: any) {
  next(error);  // Let middleware handle it
}
```

### Step 5: Throw Typed Errors

```typescript
// Instead of returning error responses
if (!resource) {
  return res.status(404).json({ ... });
}

// Throw typed errors
if (!resource) {
  throw new NotFoundError('Resource');
}
```

## Best Practices

### ✅ DO

- Use typed error classes for all errors
- Let the global error middleware handle errors
- Use `next(error)` to pass errors up
- Add proper error types in catch blocks: `catch (error: any)`
- Use response builders for all success responses
- Log errors before throwing when you need context
- Use specific error codes from `ErrorCodes`

### ❌ DON'T

- Don't use generic `catch (error)` without types
- Don't return error responses directly in routes
- Don't use `res.status().json()` for errors
- Don't duplicate error handling logic
- Don't expose stack traces in production
- Don't swallow errors silently
- Don't use hard-coded error codes (use ErrorCodes constant)

## Testing Error Handling

### Unit Testing

```typescript
import { NotFoundError, ValidationError } from '../utils/errorHandler';

it('should throw NotFoundError when resource not found', async () => {
  await expect(handler(req, res, next)).rejects.toThrow(NotFoundError);
});

it('should throw ValidationError for invalid input', async () => {
  await expect(handler(req, res, next)).rejects.toThrow(ValidationError);
});
```

### Integration Testing

```typescript
it('should return 404 error response', async () => {
  const response = await request(app)
    .get('/api/v1/resource/invalid-id')
    .expect(404);
  
  expect(response.body).toMatchObject({
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: expect.any(String)
    },
    timestamp: expect.any(String)
  });
});
```

## Troubleshooting

### Error Middleware Not Catching Errors

**Problem:** Errors are not being caught by the global error middleware.

**Solution:** Ensure the error middleware is registered AFTER all routes in `server.ts`:

```typescript
// Register routes first
app.use('/api/v1/users', usersRouter);
app.use('/api/v1/contracts', contractsRouter);
// ... all routes

// Then register error middleware
app.use(notFoundHandler);  // 404 handler
app.use(errorHandler);     // Global error handler
```

### Errors Not Being Logged

**Problem:** Errors are caught but not appearing in logs.

**Solution:** Check logger configuration and ensure error middleware is logging:

```typescript
logger.error(`[${req.method}] ${req.path} - ${code}: ${message}`, {
  statusCode,
  code,
  userId: (req as any).user?.userId,
  stack
});
```

### Response Format Mismatch

**Problem:** API responses don't match expected format.

**Solution:** Always use response builders:

```typescript
// Don't do this
res.json({ data: result });

// Do this
successResponse(res, result);
```

### TypeScript Errors in Catch Blocks

**Problem:** TypeScript complains about error types in catch blocks.

**Solution:** Use `catch (error: any)` or specific error types:

```typescript
catch (error: any) {
  // TypeScript knows error properties
  logger.error('Error:', error.message);
  next(error);
}
```

## References

- Error handler utilities: `api/src/utils/errorHandler.ts`
- Response builders: `api/src/utils/responseBuilder.ts`
- Error middleware: `api/src/middleware/errorHandler.ts`
- Response types: `api/src/types/responses.ts`
- Example refactored routes: `api/src/routes/lc-amendments.ts`, `api/src/routes/retention.ts`

## Summary

The new error handling system provides:

1. **Consistency** - All errors follow the same format
2. **Type Safety** - TypeScript catches errors at compile time
3. **Maintainability** - No duplicate error handling code
4. **Debuggability** - Better logging with context
5. **Reliability** - Centralized error handling prevents missed errors
6. **Backward Compatibility** - Existing API contracts unchanged

For questions or issues, refer to the implementation examples in recently refactored route files.

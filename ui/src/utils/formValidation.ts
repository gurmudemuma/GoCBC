/**
 * Form Validation Utilities
 * Provides client-side validation functions for GoCBC forms
 */

export interface ValidationResult {
  isValid: boolean;
  error?: string;
}

/**
 * Email validation
 */
export function validateEmail(email: string): ValidationResult {
  if (!email || email.trim() === '') {
    return { isValid: false, error: 'Email is required' };
  }
  
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return { isValid: false, error: 'Invalid email format' };
  }
  
  if (email.length > 254) {
    return { isValid: false, error: 'Email is too long' };
  }
  
  return { isValid: true };
}

/**
 * Phone number validation (Ethiopian format)
 */
export function validatePhone(phone: string): ValidationResult {
  if (!phone || phone.trim() === '') {
    return { isValid: false, error: 'Phone number is required' };
  }
  
  // Ethiopian phone format: +251XXXXXXXXX or 0XXXXXXXXX
  const phoneRegex = /^(\+251|0)[79]\d{8}$/;
  if (!phoneRegex.test(phone.replace(/\s/g, ''))) {
    return { isValid: false, error: 'Invalid Ethiopian phone number format' };
  }
  
  return { isValid: true };
}

/**
 * Amount validation (monetary values)
 */
export function validateAmount(amount: string | number, min: number = 0, max?: number): ValidationResult {
  if (amount === '' || amount === null || amount === undefined) {
    return { isValid: false, error: 'Amount is required' };
  }
  
  const numAmount = typeof amount === 'string' ? parseFloat(amount) : amount;
  
  if (isNaN(numAmount)) {
    return { isValid: false, error: 'Amount must be a valid number' };
  }
  
  if (numAmount < min) {
    return { isValid: false, error: `Amount must be at least ${min}` };
  }
  
  if (max !== undefined && numAmount > max) {
    return { isValid: false, error: `Amount cannot exceed ${max}` };
  }
  
  // Check for reasonable decimal places (2 for currency)
  const decimalPlaces = (numAmount.toString().split('.')[1] || '').length;
  if (decimalPlaces > 2) {
    return { isValid: false, error: 'Amount can have at most 2 decimal places' };
  }
  
  return { isValid: true };
}

/**
 * Text field validation (generic)
 */
export function validateTextField(
  value: string,
  fieldName: string,
  minLength: number = 1,
  maxLength: number = 1000
): ValidationResult {
  if (!value || value.trim() === '') {
    return { isValid: false, error: `${fieldName} is required` };
  }
  
  if (value.length < minLength) {
    return { isValid: false, error: `${fieldName} must be at least ${minLength} characters` };
  }
  
  if (value.length > maxLength) {
    return { isValid: false, error: `${fieldName} cannot exceed ${maxLength} characters` };
  }
  
  // Check for dangerous HTML/script content
  const dangerousPattern = /<script|javascript:|onerror=|onload=|<iframe/i;
  if (dangerousPattern.test(value)) {
    return { isValid: false, error: `${fieldName} contains invalid content` };
  }
  
  return { isValid: true };
}

/**
 * Date validation
 */
export function validateDate(date: string | Date, fieldName: string = 'Date'): ValidationResult {
  if (!date) {
    return { isValid: false, error: `${fieldName} is required` };
  }
  
  const dateObj = typeof date === 'string' ? new Date(date) : date;
  
  if (isNaN(dateObj.getTime())) {
    return { isValid: false, error: `${fieldName} must be a valid date` };
  }
  
  return { isValid: true };
}

/**
 * Date range validation
 */
export function validateDateRange(
  startDate: string | Date,
  endDate: string | Date
): ValidationResult {
  const startValidation = validateDate(startDate, 'Start date');
  if (!startValidation.isValid) return startValidation;
  
  const endValidation = validateDate(endDate, 'End date');
  if (!endValidation.isValid) return endValidation;
  
  const start = new Date(startDate);
  const end = new Date(endDate);
  
  if (end <= start) {
    return { isValid: false, error: 'End date must be after start date' };
  }
  
  return { isValid: true };
}

/**
 * TIN (Tax Identification Number) validation
 */
export function validateTIN(tin: string): ValidationResult {
  if (!tin || tin.trim() === '') {
    return { isValid: false, error: 'TIN is required' };
  }
  
  // Ethiopian TIN format: 10 digits
  const tinRegex = /^\d{10}$/;
  if (!tinRegex.test(tin)) {
    return { isValid: false, error: 'TIN must be 10 digits' };
  }
  
  return { isValid: true };
}

/**
 * License number validation
 */
export function validateLicenseNumber(license: string): ValidationResult {
  if (!license || license.trim() === '') {
    return { isValid: false, error: 'License number is required' };
  }
  
  if (license.length < 5 || license.length > 50) {
    return { isValid: false, error: 'License number must be between 5 and 50 characters' };
  }
  
  // Allow alphanumeric, hyphens, and underscores only
  const licenseRegex = /^[A-Z0-9\-_]+$/;
  if (!licenseRegex.test(license)) {
    return { isValid: false, error: 'License number can only contain letters, numbers, hyphens, and underscores' };
  }
  
  return { isValid: true };
}

/**
 * BIC/SWIFT code validation
 */
export function validateBIC(bic: string): ValidationResult {
  if (!bic || bic.trim() === '') {
    return { isValid: false, error: 'BIC/SWIFT code is required' };
  }
  
  // BIC format: 8 or 11 characters (AAAA BB CC DDD)
  const bicRegex = /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
  if (!bicRegex.test(bic.toUpperCase())) {
    return { isValid: false, error: 'Invalid BIC/SWIFT code format' };
  }
  
  return { isValid: true };
}

/**
 * IBAN validation (basic)
 */
export function validateIBAN(iban: string): ValidationResult {
  if (!iban || iban.trim() === '') {
    return { isValid: false, error: 'IBAN is required' };
  }
  
  // Remove spaces
  const cleanIBAN = iban.replace(/\s/g, '').toUpperCase();
  
  // Basic IBAN format check (15-34 characters)
  const ibanRegex = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
  if (!ibanRegex.test(cleanIBAN)) {
    return { isValid: false, error: 'Invalid IBAN format' };
  }
  
  return { isValid: true };
}

/**
 * Contract ID validation
 */
export function validateContractID(contractId: string): ValidationResult {
  if (!contractId || contractId.trim() === '') {
    return { isValid: false, error: 'Contract ID is required' };
  }
  
  if (contractId.length < 5 || contractId.length > 100) {
    return { isValid: false, error: 'Contract ID must be between 5 and 100 characters' };
  }
  
  return { isValid: true };
}

/**
 * Quantity validation
 */
export function validateQuantity(quantity: string | number, unit: string = 'kg'): ValidationResult {
  if (quantity === '' || quantity === null || quantity === undefined) {
    return { isValid: false, error: 'Quantity is required' };
  }
  
  const numQuantity = typeof quantity === 'string' ? parseFloat(quantity) : quantity;
  
  if (isNaN(numQuantity)) {
    return { isValid: false, error: 'Quantity must be a valid number' };
  }
  
  if (numQuantity <= 0) {
    return { isValid: false, error: 'Quantity must be greater than 0' };
  }
  
  // Maximum quantity: 1 million kg
  if (numQuantity > 1000000) {
    return { isValid: false, error: 'Quantity exceeds maximum allowed value' };
  }
  
  return { isValid: true };
}

/**
 * File validation
 */
export function validateFile(
  file: File,
  allowedTypes: string[] = ['application/pdf', 'image/jpeg', 'image/png'],
  maxSizeMB: number = 10
): ValidationResult {
  if (!file) {
    return { isValid: false, error: 'File is required' };
  }
  
  // Check file type
  if (!allowedTypes.includes(file.type)) {
    return {
      isValid: false,
      error: `File type must be one of: ${allowedTypes.join(', ')}`
    };
  }
  
  // Check file size
  const maxSizeBytes = maxSizeMB * 1024 * 1024;
  if (file.size > maxSizeBytes) {
    return {
      isValid: false,
      error: `File size must not exceed ${maxSizeMB}MB`
    };
  }
  
  // Check filename for dangerous characters
  if (file.name.includes('..') || /[<>:"|?*]/.test(file.name)) {
    return { isValid: false, error: 'Invalid filename' };
  }
  
  return { isValid: true };
}

/**
 * Password validation
 */
export function validatePassword(password: string): ValidationResult {
  if (!password || password.trim() === '') {
    return { isValid: false, error: 'Password is required' };
  }
  
  if (password.length < 8) {
    return { isValid: false, error: 'Password must be at least 8 characters' };
  }
  
  if (password.length > 128) {
    return { isValid: false, error: 'Password is too long' };
  }
  
  // Check for at least one uppercase, one lowercase, one number
  if (!/[A-Z]/.test(password)) {
    return { isValid: false, error: 'Password must contain at least one uppercase letter' };
  }
  
  if (!/[a-z]/.test(password)) {
    return { isValid: false, error: 'Password must contain at least one lowercase letter' };
  }
  
  if (!/\d/.test(password)) {
    return { isValid: false, error: 'Password must contain at least one number' };
  }
  
  return { isValid: true };
}

/**
 * Sanitize string input (remove dangerous characters)
 */
export function sanitizeInput(input: string): string {
  if (!input) return '';
  
  return input
    .replace(/<script[^>]*>.*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+\s*=/gi, '')
    .trim();
}

/**
 * Validate form object
 */
export function validateForm<T extends Record<string, any>>(
  formData: T,
  rules: Record<keyof T, (value: any) => ValidationResult>
): { isValid: boolean; errors: Partial<Record<keyof T, string>> } {
  const errors: Partial<Record<keyof T, string>> = {};
  let isValid = true;
  
  for (const field in rules) {
    const result = rules[field](formData[field]);
    if (!result.isValid) {
      errors[field] = result.error;
      isValid = false;
    }
  }
  
  return { isValid, errors };
}

export default {
  validateEmail,
  validatePhone,
  validateAmount,
  validateTextField,
  validateDate,
  validateDateRange,
  validateTIN,
  validateLicenseNumber,
  validateBIC,
  validateIBAN,
  validateContractID,
  validateQuantity,
  validateFile,
  validatePassword,
  sanitizeInput,
  validateForm
};

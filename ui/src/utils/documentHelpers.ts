import logger from '@/utils/logger';

/**
 * Document Helpers
 * Standardized document viewing and downloading functions for all portals
 */

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:3001/api/v1';

function appendToken(url: string, token?: string | null): string {
  return token ? `${url}${url.includes('?') ? '&' : '?'}token=${token}` : url;
}

function resolveDocumentActionUrl(
  documentRef: string,
  action: 'view' | 'download',
  token?: string | null
): string {
  const ref = String(documentRef || '').trim();
  if (!ref) return '';

  // Absolute URL: keep as-is, only append token when available.
  if (/^https?:\/\//i.test(ref)) {
    return appendToken(ref, token);
  }

  // Remove API prefix variants to normalize routing:
  // /api/v1/documents/:id, /api/v1/documents/:id/view, /documents/:id, etc.
  const normalized = ref
    .replace(/^\/?api\/v1\//i, '/')
    .replace(/^\/+/, '/');

  const match = normalized.match(/^\/documents\/([^/?#]+)(?:\/(view|download))?(?:[?#].*)?$/i);
  if (match?.[1]) {
    return appendToken(`${API_BASE_URL}/documents/${match[1]}/${action}`, token);
  }

  // Fallback: treat as bare document ID.
  return appendToken(`${API_BASE_URL}/documents/${ref}/${action}`, token);
}

/**
 * View a document in a new browser tab
 * @param documentId - The document ID or full document URL
 * @param authToken - Optional auth token (defaults to localStorage)
 */
export function viewDocument(documentId: string, authToken?: string): void {
  const token = authToken || localStorage.getItem('authToken');
  const viewUrl = resolveDocumentActionUrl(documentId, 'view', token);
  if (!viewUrl) return;

  logger.debug('[DOC-VIEW] Opening document:', documentId, token ? '(token mode)' : '(cookie mode)');
  window.open(viewUrl, '_blank');
}

/**
 * Download a document
 * @param documentId - The document ID or full document URL
 * @param authToken - Optional auth token (defaults to localStorage)
 */
export function downloadDocument(documentId: string, authToken?: string): void {
  const token = authToken || localStorage.getItem('authToken');
  const downloadUrl = resolveDocumentActionUrl(documentId, 'download', token);
  if (!downloadUrl) return;

  logger.debug('[DOC-DOWNLOAD] Downloading document:', documentId, token ? '(token mode)' : '(cookie mode)');
  window.open(downloadUrl, '_blank');
}

/**
 * Get document metadata
 * @param documentId - The document ID
 * @param authToken - Optional auth token (defaults to localStorage)
 * @returns Promise with document metadata
 */
export async function getDocumentMetadata(documentId: string, authToken?: string): Promise<any> {
  const token = authToken || localStorage.getItem('authToken');

  const metadataUrl = `${API_BASE_URL}/documents/${documentId}`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(metadataUrl, {
    headers,
    credentials: 'include'
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch document metadata: ${response.statusText}`);
  }

  const data = await response.json();
  return data.data;
}

/**
 * Normalize document URL by removing /api/v1/ prefix if it exists
 * @param url - The document URL
 * @returns Normalized URL
 */
export function normalizeDocumentUrl(url: string): string {
  if (typeof url === 'string' && url.startsWith('/api/v1/')) {
    return url.substring(8); // Remove '/api/v1/'
  }
  return url;
}

/**
 * Build document view URL for embedding
 * @param documentId - The document ID or URL
 * @param authToken - Optional auth token (defaults to localStorage)
 * @returns Full URL for viewing
 */
export function buildDocumentViewUrl(documentId: string, authToken?: string): string {
  const token = authToken || localStorage.getItem('authToken');
  return resolveDocumentActionUrl(documentId, 'view', token);
}

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import jwt from 'jsonwebtoken';
import { DatabaseService } from './databaseService';
import { isLocalTestSimulationMode, isStrictWorkflowMode } from '../utils/runtimeProfile';

export type SwiftTransportMode = 'manual' | 'mock' | 'alliance-cloud';
export type SwiftEnvironment = 'pilot' | 'live';

export interface SwiftAllianceConfiguration {
  mode: SwiftTransportMode;
  environment: SwiftEnvironment;
  apiBaseUrl: string;
  senderBic12: string;
  configured: boolean;
  missingSettings: string[];
  liveTransmissionEnabled: boolean;
}

export interface SwiftNetworkSubmission {
  messageID: string;
  senderReference: string;
  uetr?: string;
  distributionId?: string;
  provider: 'SWIFT_ALLIANCE_CLOUD';
  environment: SwiftEnvironment;
  state: 'SUBMITTED';
  httpStatus: number;
  requestSha256: string;
  alreadySubmitted: boolean;
}

export class SwiftAllianceCloudError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly uncertain: boolean;

  constructor(message: string, code: string, httpStatus: number, uncertain = false) {
    super(message);
    this.name = 'SwiftAllianceCloudError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.uncertain = uncertain;
  }
}

type LedgerMt103 = Record<string, any>;
type FinPayload = {
  senderReference: string;
  uetr?: string;
  sender: string;
  receiver: string;
  payload: string;
  requestBody: Record<string, unknown>;
};

const TOKEN_GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const VALID_MODES: SwiftTransportMode[] = ['manual', 'mock', 'alliance-cloud'];

const text = (value: unknown): string => String(value ?? '').trim();
const first = (record: LedgerMt103, ...keys: string[]): unknown => {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null && text(record[key]) !== '') return record[key];
  }
  return undefined;
};

function getEnvironment(): SwiftEnvironment {
  const env = text(process.env.SWIFT_ENVIRONMENT || 'pilot').toLowerCase();
  if (env !== 'pilot' && env !== 'live') {
    throw new SwiftAllianceCloudError('SWIFT_ENVIRONMENT must be pilot or live.', 'SWIFT_CONFIG_INVALID', 503);
  }
  return env;
}

function getMode(): SwiftTransportMode {
  const configured = text(process.env.SWIFT_TRANSPORT_MODE || 'manual').toLowerCase();
  if (!VALID_MODES.includes(configured as SwiftTransportMode)) {
    throw new SwiftAllianceCloudError('SWIFT_TRANSPORT_MODE must be manual, mock, or alliance-cloud.', 'SWIFT_CONFIG_INVALID', 503);
  }
  return configured as SwiftTransportMode;
}

function defaultEndpoints(environment: SwiftEnvironment): { oauthUrl: string; apiBaseUrl: string } {
  if (environment === 'live') {
    return {
      oauthUrl: 'https://api.swiftnet.sipn.swift.com/oauth2/v1/token',
      apiBaseUrl: 'https://api.swiftnet.sipn.swift.com/alliancecloud/v2',
    };
  }
  return {
    oauthUrl: 'https://api-test.swiftnet.sipn.swift.com/oauth2/v1/token',
    apiBaseUrl: 'https://api-test.swiftnet.sipn.swift.com/alliancecloud-test/v2',
  };
}

function resolveSecretSetting(inlineName: string, fileName: string): string {
  const inline = process.env[inlineName];
  if (inline && inline.trim()) return inline.trim();
  const file = process.env[fileName];
  if (!file || !file.trim()) return '';
  const resolvedPath = path.isAbsolute(file) ? file : path.resolve(process.cwd(), file);
  return fs.readFileSync(resolvedPath, 'utf8').trim();
}

function loadSettings() {
  const environment = getEnvironment();
  const defaults = defaultEndpoints(environment);
  const oauthUrl = text(process.env.SWIFT_OAUTH_TOKEN_URL || defaults.oauthUrl);
  const apiBaseUrl = text(process.env.SWIFT_ALLIANCE_API_BASE_URL || defaults.apiBaseUrl).replace(/\/$/, '');
  const required: Array<[string, string]> = [
    ['SWIFT_CONSUMER_KEY', text(process.env.SWIFT_CONSUMER_KEY)],
    ['SWIFT_CONSUMER_SECRET', text(process.env.SWIFT_CONSUMER_SECRET)],
    ['SWIFT_CERTIFICATE_DN', text(process.env.SWIFT_CERTIFICATE_DN)],
    ['SWIFT_SCOPE', text(process.env.SWIFT_SCOPE)],
    ['SWIFT_SENDER_BIC12', text(process.env.SWIFT_SENDER_BIC12)],
    ['SWIFT_RECEIVER_BIC12_MAP', text(process.env.SWIFT_RECEIVER_BIC12_MAP)],
    ['SWIFT_CHANNEL_CERTIFICATE_PATH or SWIFT_CHANNEL_CERTIFICATE_PEM', text(process.env.SWIFT_CHANNEL_CERTIFICATE_PATH || process.env.SWIFT_CHANNEL_CERTIFICATE_PEM)],
    ['SWIFT_CHANNEL_PRIVATE_KEY_PATH or SWIFT_CHANNEL_PRIVATE_KEY_PEM', text(process.env.SWIFT_CHANNEL_PRIVATE_KEY_PATH || process.env.SWIFT_CHANNEL_PRIVATE_KEY_PEM)],
  ];
  const missingSettings = required.filter(([, value]) => !value).map(([name]) => name);
  if (text(process.env.SWIFT_SENDER_BIC12) && !/^[A-Z0-9]{11}X$/.test(text(process.env.SWIFT_SENDER_BIC12).toUpperCase())) {
    missingSettings.push('SWIFT_SENDER_BIC12 (12-character BIC ending in X)');
  }
  if (text(process.env.SWIFT_RECEIVER_BIC12_MAP)) {
    try {
      if (Object.keys(decodeReceiverMap(text(process.env.SWIFT_RECEIVER_BIC12_MAP))).length === 0) {
        missingSettings.push('SWIFT_RECEIVER_BIC12_MAP (at least one explicit BIC mapping)');
      }
    } catch {
      missingSettings.push('SWIFT_RECEIVER_BIC12_MAP (valid JSON mapping)');
    }
  }
  const secureUrls = [oauthUrl, apiBaseUrl].every((value) => {
    try { return new URL(value).protocol === 'https:'; } catch { return false; }
  });
  if (!secureUrls) missingSettings.push('HTTPS SWIFT OAuth and Alliance API URLs');
  try {
    const oauthHost = new URL(oauthUrl).hostname;
    const apiHost = new URL(apiBaseUrl).hostname;
    const expectedHosts = environment === 'live'
      ? ['api.swiftnet.sipn.swift.com', 'api.swift.com']
      : ['api-test.swiftnet.sipn.swift.com', 'api-pilot.swift.com'];
    if (!expectedHosts.includes(oauthHost) || !expectedHosts.includes(apiHost)) {
      missingSettings.push(`official SWIFT ${environment} API host`);
    }
  } catch {
    // The HTTPS validation above reports malformed endpoint settings.
  }
  const liveTransmissionEnabled = process.env.SWIFT_ALLOW_LIVE_TRANSMISSION === 'true';
  if (environment === 'live' && !liveTransmissionEnabled) missingSettings.push('SWIFT_ALLOW_LIVE_TRANSMISSION=true');

  return {
    environment,
    oauthUrl,
    apiBaseUrl,
    missingSettings,
    configured: missingSettings.length === 0,
    liveTransmissionEnabled,
    consumerKey: text(process.env.SWIFT_CONSUMER_KEY),
    consumerSecret: text(process.env.SWIFT_CONSUMER_SECRET),
    certificateDn: text(process.env.SWIFT_CERTIFICATE_DN),
    scope: text(process.env.SWIFT_SCOPE),
    senderBic12: text(process.env.SWIFT_SENDER_BIC12).toUpperCase(),
    receiverBic12MapRaw: text(process.env.SWIFT_RECEIVER_BIC12_MAP),
  };
}

export function getSwiftTransportConfiguration(): SwiftAllianceConfiguration {
  const settings = loadSettings();
  const mode = getMode();
  const mockEnabled = process.env.SWIFT_MOCK_SEND_ENABLED === 'true';
  const mockProductionEnabled = process.env.SWIFT_ALLOW_MOCK_IN_PRODUCTION === 'true';
  const strictWorkflowMode = isStrictWorkflowMode();
  const localTestSimulationsEnabled = isLocalTestSimulationMode();
  return {
    mode,
    environment: settings.environment,
    apiBaseUrl: settings.apiBaseUrl,
    senderBic12: settings.senderBic12,
    configured: mode === 'alliance-cloud'
      ? settings.configured
      : mode === 'mock'
        ? mockEnabled && (!strictWorkflowMode || localTestSimulationsEnabled || mockProductionEnabled)
        : true,
    missingSettings: mode === 'alliance-cloud'
      ? settings.missingSettings
      : mode === 'mock'
        ? [
            ...(!mockEnabled ? ['SWIFT_MOCK_SEND_ENABLED=true'] : []),
            ...(strictWorkflowMode && !localTestSimulationsEnabled && !mockProductionEnabled
              ? ['SWIFT_ALLOW_MOCK_IN_PRODUCTION=true']
              : []),
          ]
        : [],
    liveTransmissionEnabled: settings.liveTransmissionEnabled,
  };
}

function readCertificateAndKey(): { certificate: string; privateKey: string; x5c: string } {
  let certificate: string;
  let privateKey: string;
  try {
    certificate = resolveSecretSetting('SWIFT_CHANNEL_CERTIFICATE_PEM', 'SWIFT_CHANNEL_CERTIFICATE_PATH');
    privateKey = resolveSecretSetting('SWIFT_CHANNEL_PRIVATE_KEY_PEM', 'SWIFT_CHANNEL_PRIVATE_KEY_PATH');
  } catch {
    throw new SwiftAllianceCloudError('Could not read the configured SWIFT certificate or private key file.', 'SWIFT_CERTIFICATE_UNAVAILABLE', 503);
  }
  if (!certificate || !privateKey) {
    throw new SwiftAllianceCloudError('A SWIFT-issued channel certificate and matching private key are required.', 'SWIFT_CERTIFICATE_REQUIRED', 503);
  }
  try {
    const cert = new crypto.X509Certificate(certificate);
    const key = crypto.createPrivateKey(privateKey);
    if (!cert.checkPrivateKey(key)) {
      throw new Error('Certificate/private key mismatch');
    }
    return { certificate, privateKey, x5c: cert.raw.toString('base64') };
  } catch {
    throw new SwiftAllianceCloudError('The SWIFT channel certificate is invalid or does not match the configured private key.', 'SWIFT_CERTIFICATE_INVALID', 503);
  }
}

let cachedToken: { value: string; expiresAt: number; configFingerprint: string } | null = null;

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 20000): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function tokenAssertion(settings: ReturnType<typeof loadSettings>, cert: { privateKey: string; x5c: string }): string {
  const now = Math.floor(Date.now() / 1000);
  const oauthAudience = text(process.env.SWIFT_OAUTH_AUDIENCE) || (() => {
    const parsed = new URL(settings.oauthUrl);
    return `${parsed.host}${parsed.pathname}`;
  })();
  return jwt.sign({
    iss: settings.consumerKey,
    aud: oauthAudience,
    sub: settings.certificateDn,
    jti: crypto.randomBytes(18).toString('base64url'),
    iat: now,
    nbf: now - 5,
    exp: now + 120,
  }, cert.privateKey, {
    algorithm: 'RS256',
    header: { alg: 'RS256', typ: 'JWT', x5c: [cert.x5c] },
  });
}

async function getAccessToken(settings: ReturnType<typeof loadSettings>, cert: { privateKey: string; x5c: string }): Promise<string> {
  const configFingerprint = crypto.createHash('sha256')
    .update(`${settings.oauthUrl}|${settings.consumerKey}|${settings.scope}|${settings.certificateDn}`)
    .digest('hex');
  if (cachedToken && cachedToken.configFingerprint === configFingerprint && cachedToken.expiresAt > Date.now() + 60000) return cachedToken.value;
  const assertion = tokenAssertion(settings, cert);
  const form = new URLSearchParams({
    grant_type: TOKEN_GRANT,
    scope: settings.scope,
    assertion,
  });
  let response: globalThis.Response;
  try {
    response = await fetchWithTimeout(settings.oauthUrl, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${settings.consumerKey}:${settings.consumerSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    });
  } catch {
    throw new SwiftAllianceCloudError('Could not connect to the SWIFT OAuth service; no FIN message was submitted.', 'SWIFT_OAUTH_UNAVAILABLE', 502);
  }
  const bodyText = await response.text();
  let body: any = {};
  try { body = bodyText ? JSON.parse(bodyText) : {}; } catch { /* sanitized error below */ }
  if (!response.ok || typeof body.access_token !== 'string') {
    throw new SwiftAllianceCloudError(`SWIFT OAuth rejected the credentials or certificate (HTTP ${response.status}).`, 'SWIFT_OAUTH_REJECTED', 502);
  }
  const expiresIn = Math.max(60, Number(body.expires_in) || 1800);
  cachedToken = { value: body.access_token, expiresAt: Date.now() + Math.max(0, expiresIn - 60) * 1000, configFingerprint };
  return body.access_token;
}

function decodeReceiverMap(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('map must be an object');
    const normalized: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const bicKey = key.toUpperCase().replace(/\s/g, '');
      const bic12 = text(value).toUpperCase();
      if (!/^[A-Z0-9]{8}(?:[A-Z0-9]{3})?$/.test(bicKey) || !/^[A-Z0-9]{11}X$/.test(bic12) || !bic12.startsWith(bicKey)) {
        throw new Error(`invalid BIC12 mapping for ${key}`);
      }
      normalized[bicKey] = bic12;
    }
    return normalized;
  } catch (error: any) {
    throw new SwiftAllianceCloudError(`SWIFT_RECEIVER_BIC12_MAP is invalid: ${error.message}`, 'SWIFT_BIC_MAPPING_INVALID', 503);
  }
}

function normalizeFinLines(value: unknown, field: string, maxLines = 4): string[] {
  const clean = text(value);
  if (!clean) throw new SwiftAllianceCloudError(`MT103 ${field} is required for FIN transmission.`, 'SWIFT_MT103_FIELD_REQUIRED', 400);
  if (!/^[A-Za-z0-9/\-?:().,'+ \r\n]+$/.test(clean)) {
    throw new SwiftAllianceCloudError(`MT103 ${field} contains characters outside the FIN X character set.`, 'SWIFT_MT103_FIELD_INVALID', 400);
  }
  const words = clean.replace(/\r/g, '').split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (word.length > 35) throw new SwiftAllianceCloudError(`MT103 ${field} contains a word longer than 35 characters.`, 'SWIFT_MT103_FIELD_INVALID', 400);
    if (line && `${line} ${word}`.length > 35) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) throw new SwiftAllianceCloudError(`MT103 ${field} exceeds ${maxLines} FIN lines.`, 'SWIFT_MT103_FIELD_INVALID', 400);
  return lines;
}

function formatFinDate(value: unknown): string {
  const raw = text(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.slice(0, 10));
  if (!match) throw new SwiftAllianceCloudError('MT103 value date must be a valid ISO date (YYYY-MM-DD) before transmission.', 'SWIFT_MT103_DATE_INVALID', 400);
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== `${match[1]}-${match[2]}-${match[3]}`) {
    throw new SwiftAllianceCloudError('MT103 value date is not a calendar date.', 'SWIFT_MT103_DATE_INVALID', 400);
  }
  return `${match[1].slice(2)}${match[2]}${match[3]}`;
}

function formatFinAmount(amountValue: unknown, currencyValue: unknown): { currency: string; amount: string } {
  const currency = text(currencyValue).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new SwiftAllianceCloudError('MT103 currency must be a three-letter ISO currency code.', 'SWIFT_MT103_CURRENCY_INVALID', 400);
  const raw = text(amountValue);
  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) throw new SwiftAllianceCloudError('MT103 amount must be a positive decimal value.', 'SWIFT_MT103_AMOUNT_INVALID', 400);
  const amountNumber = Number(raw);
  if (!Number.isFinite(amountNumber) || amountNumber <= 0) throw new SwiftAllianceCloudError('MT103 amount must be greater than zero.', 'SWIFT_MT103_AMOUNT_INVALID', 400);
  let decimals: number;
  try { decimals = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; }
  catch { throw new SwiftAllianceCloudError('MT103 currency is not recognized as an ISO currency.', 'SWIFT_MT103_CURRENCY_INVALID', 400); }
  const suppliedFraction = match[2] || '';
  if (suppliedFraction.length > decimals && /[1-9]/.test(suppliedFraction.slice(decimals))) {
    throw new SwiftAllianceCloudError(`MT103 amount has more decimal places than ${currency} supports.`, 'SWIFT_MT103_AMOUNT_PRECISION_INVALID', 400);
  }
  const fraction = suppliedFraction.slice(0, decimals).padEnd(decimals, '');
  const formatted = decimals === 0 ? match[1] : `${match[1]},${fraction.padEnd(decimals, '0')}`;
  return { currency, amount: formatted };
}

function toFinPayload(message: LedgerMt103, settings: ReturnType<typeof loadSettings>, uetr?: string): FinPayload {
  const messageID = text(first(message, 'messageId', 'MessageID', 'messageID'));
  const messageType = text(first(message, 'messageType', 'MessageType')).toUpperCase();
  if (messageType !== 'MT103') throw new SwiftAllianceCloudError('The Alliance Cloud adapter currently transmits MT103 payment messages only.', 'SWIFT_MESSAGE_TYPE_UNSUPPORTED', 501);
  if (!messageID) throw new SwiftAllianceCloudError('Fabric did not return a message ID.', 'SWIFT_MESSAGE_UNREADABLE', 502);

  const swiftReference = text(first(message, 'swiftReference', 'SWIFTReference'));
  if (!/^[A-Za-z0-9/\-?:().,'+ ]{1,16}$/.test(swiftReference)) {
    throw new SwiftAllianceCloudError('MT103 field 20 reference must be 1–16 FIN X characters.', 'SWIFT_MT103_REFERENCE_INVALID', 400);
  }
  const senderBic = text(first(message, 'senderBic', 'SenderBIC', 'senderBIC')).toUpperCase();
  const receiverBic = text(first(message, 'receiverBic', 'ReceiverBIC', 'receiverBIC')).toUpperCase();
  if (!/^[A-Z0-9]{8}(?:[A-Z0-9]{3})?$/.test(senderBic) || !/^[A-Z0-9]{11}X$/.test(settings.senderBic12) || !settings.senderBic12.startsWith(senderBic)) {
    throw new SwiftAllianceCloudError('Configured SWIFT sender BIC12 must belong to the sender BIC recorded on the approved MT103.', 'SWIFT_SENDER_BIC_MISMATCH', 400);
  }
  if (!/^[A-Z0-9]{8}(?:[A-Z0-9]{3})?$/.test(receiverBic)) {
    throw new SwiftAllianceCloudError('The approved MT103 has an invalid receiving bank BIC.', 'SWIFT_RECEIVER_BIC_INVALID', 400);
  }
  const receiverMap = decodeReceiverMap(settings.receiverBic12MapRaw);
  const receiverBic12 = receiverMap[receiverBic];
  if (!receiverBic12) throw new SwiftAllianceCloudError(`No explicit BIC12 mapping is configured for receiver ${receiverBic}.`, 'SWIFT_RECEIVER_BIC12_REQUIRED', 400);

  const paymentID = text(first(message, 'linkedPaymentId', 'LinkedPaymentID', 'linkedPaymentID'));
  const lcID = text(first(message, 'linkedLcId', 'LinkedLCID', 'linkedLCID'));
  if (!paymentID || !lcID) throw new SwiftAllianceCloudError('The approved MT103 must link to its canonical payment and Letter of Credit.', 'SWIFT_CANONICAL_LINK_REQUIRED', 400);

  const orderingCustomer = normalizeFinLines(first(message, 'orderingCustomer', 'OrderingCustomer'), 'ordering customer');
  const beneficiary = normalizeFinLines(first(message, 'beneficiary', 'Beneficiary'), 'beneficiary');
  if (beneficiary.length > 3) throw new SwiftAllianceCloudError('MT103 beneficiary exceeds the available lines after the beneficiary account.', 'SWIFT_MT103_FIELD_INVALID', 400);
  const beneficiaryAccount = text(first(message, 'beneficiaryAccount', 'BeneficiaryAccount'));
  if (!beneficiaryAccount || !/^[A-Za-z0-9/\-?:().,'+ ]{1,34}$/.test(beneficiaryAccount)) {
    throw new SwiftAllianceCloudError('A valid beneficiary account is required for MT103 field 59.', 'SWIFT_MT103_ACCOUNT_REQUIRED', 400);
  }
  const remittanceValue = first(message, 'remittanceInfo', 'RemittanceInfo');
  const remittanceInfo = text(remittanceValue) ? normalizeFinLines(remittanceValue, 'remittance information', 4) : [];
  const chargeCode = text(first(message, 'chargeCode', 'ChargeCode')).toUpperCase();
  if (!['BEN', 'OUR', 'SHA'].includes(chargeCode)) throw new SwiftAllianceCloudError('MT103 charge code must be BEN, OUR, or SHA.', 'SWIFT_MT103_CHARGE_CODE_INVALID', 400);
  const finDate = formatFinDate(first(message, 'valueDate', 'ValueDate'));
  const { currency, amount } = formatFinAmount(first(message, 'amount', 'Amount'), first(message, 'currency', 'Currency'));

  const fields = [
    `:20:${swiftReference}`,
    ':23B:CRED',
    `:32A:${finDate}${currency}${amount}`,
    `:50K:${orderingCustomer.join('\r\n')}`,
    `:57A:${receiverBic}`,
    `:59:/${beneficiaryAccount}\r\n${beneficiary.join('\r\n')}`,
    ...(remittanceInfo.length ? [`:70:${remittanceInfo.join('\r\n')}`] : []),
    `:71A:${chargeCode}`,
  ];
  const block4 = `${fields.join('\r\n')}\r\n-`;
  const senderReference = `CECBS-${messageID}`;
  if (senderReference.length > 70) throw new SwiftAllianceCloudError('The message ID cannot be represented as a SWIFT UUMID of 70 characters or less.', 'SWIFT_SENDER_REFERENCE_INVALID', 400);
  const requestBody: Record<string, unknown> = {
    sender_reference: senderReference,
    message_type: 'fin.103',
    sender: settings.senderBic12,
    receiver: receiverBic12,
    ...(uetr ? {
      network_info: {
        network_priority: 'Normal',
        uetr,
        delivery_monitoring: 'NonDeliveryAndDelivery',
        possible_duplicate: false,
      },
    } : {}),
    payload: Buffer.from(block4, 'ascii').toString('base64'),
  };
  return { senderReference, uetr, sender: settings.senderBic12, receiver: receiverBic12, payload: block4, requestBody };
}

function signatureForBody(bodyString: string, requestUrl: string, settings: ReturnType<typeof loadSettings>, cert: { privateKey: string; x5c: string }): string {
  // Swift's non-repudiation profile hashes the padded base64url of the JSON
  // body string. Keep this body serialization byte-for-byte identical to the
  // bytes sent in the POST request.
  const parsedAndReserialized = JSON.stringify(JSON.parse(bodyString));
  const base64UrlPadded = Buffer.from(parsedAndReserialized, 'utf8').toString('base64url').padEnd(
    Math.ceil(Buffer.from(parsedAndReserialized, 'utf8').toString('base64url').length / 4) * 4,
    '=',
  );
  const digest = crypto.createHash('sha256').update(base64UrlPadded, 'utf8').digest('base64');
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign({
    sub: settings.certificateDn,
    aud: requestUrl,
    iat: now,
    exp: now + 60,
    jti: crypto.randomBytes(18).toString('base64url'),
    digest,
  }, cert.privateKey, {
    algorithm: 'RS256',
    header: { alg: 'RS256', typ: 'JWT', x5c: [cert.x5c] },
  });
}

function summarizeResponse(bodyText: string, locationHeader?: string | null): { distributionId?: string; summary: string } {
  let body: any;
  // Attempt to parse response body as JSON; if malformed, treat as empty object
  try { 
    body = bodyText ? JSON.parse(bodyText) : {}; 
  } catch { 
    body = {}; // Intentionally silent: API may return non-JSON responses
  }
  let locationID: string | undefined;
  if (locationHeader) {
    try {
      const lastSegment = new URL(locationHeader, 'https://swift.invalid').pathname.split('/').filter(Boolean).pop();
      if (lastSegment && /^\d{1,20}$/.test(lastSegment)) locationID = lastSegment;
    } catch { 
      // Location header parsing is optional metadata, failure is non-critical
    }
  }
  const candidate = body?.distribution_id ?? body?.distributionId ?? body?.id ?? body?.distribution?.id ?? locationID;
  const distributionId = candidate !== undefined && candidate !== null ? String(candidate) : undefined;
  // Avoid persisting full FIN payloads or credentials from remote error bodies.
  const status = text(body?.status ?? body?.state ?? body?.message ?? body?.title);
  return { distributionId, summary: status.slice(0, 240) || 'Alliance Cloud accepted the FIN message.' };
}

async function reserveTransmission(
  messageID: string,
  senderReference: string,
  uetr: string | undefined,
  requestSha256: string,
  environment: SwiftEnvironment,
  createdBy: string,
): Promise<{ row: any; inserted: boolean }> {
  const db = DatabaseService.getInstance();
  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [messageID]);
    const existing = await client.query('SELECT * FROM swift_network_transmissions WHERE message_id = $1 FOR UPDATE', [messageID]);
    if (existing.rows.length) {
      const row = existing.rows[0];
      if (row.request_sha256 !== requestSha256) {
        await client.query('ROLLBACK');
        throw new SwiftAllianceCloudError('A prior network submission exists with different message content. Do not resend; reconcile the original with the SWIFT operator.', 'SWIFT_SUBMISSION_CONTENT_CHANGED', 409, true);
      }
      if (row.state === 'SUBMITTED') {
        await client.query('COMMIT');
        return { row, inserted: false };
      }
      await client.query('ROLLBACK');
      throw new SwiftAllianceCloudError(
        row.state === 'REJECTED'
          ? 'SWIFT previously rejected this submission. Correct the underlying message and create a new MT103 reference before trying again.'
          : 'A prior SWIFT submission is unresolved. Check the Alliance Cloud channel before any retry; automatic resend is disabled to prevent duplicate payment instructions.',
        row.state === 'REJECTED' ? 'SWIFT_SUBMISSION_REJECTED' : 'SWIFT_SUBMISSION_UNRESOLVED',
        409,
        row.state !== 'REJECTED',
      );
    }
    await client.query(
      `INSERT INTO swift_network_transmissions
        (message_id, provider, environment, sender_reference, uetr, state, request_sha256, created_by)
       VALUES ($1, 'SWIFT_ALLIANCE_CLOUD', $2, $3, $4, 'SUBMITTING', $5, $6)`,
      [messageID, environment, senderReference, uetr || null, requestSha256, createdBy],
    );
    await client.query('COMMIT');
    return { row: null, inserted: true };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* transaction may already be closed */ }
    throw error;
  } finally {
    client.release();
  }
}

export async function transmitMt103ToAllianceCloud(
  message: LedgerMt103,
  createdBy: string,
): Promise<SwiftNetworkSubmission> {
  const settings = loadSettings();
  if (!settings.configured) {
    throw new SwiftAllianceCloudError(`Alliance Cloud transport is not configured. Missing: ${settings.missingSettings.join(', ')}.`, 'SWIFT_TRANSPORT_NOT_CONFIGURED', 503);
  }
  if (settings.environment === 'live' && process.env.SWIFT_ALLOW_LIVE_TRANSMISSION !== 'true') {
    throw new SwiftAllianceCloudError('Live SWIFT transmission is disabled. Set SWIFT_ALLOW_LIVE_TRANSMISSION=true only after the bank has approved its live SWIFT connection.', 'SWIFT_LIVE_TRANSMISSION_DISABLED', 403);
  }

  const messageID = text(first(message, 'messageId', 'MessageID', 'messageID'));
  const existingSubmission = await getTransmissionRecord(messageID);
  // Reuse a stored UETR for retries so the signed request stays byte-for-byte
  // identical. Older records without a UETR retain their original payload.
  const uetr = existingSubmission
    ? (text(existingSubmission.uetr) || undefined)
    : crypto.randomUUID();
  const fin = toFinPayload(message, settings, uetr);
  const bodyString = JSON.stringify(fin.requestBody);
  const requestSha256 = crypto.createHash('sha256').update(bodyString, 'utf8').digest('hex');
  // Validate the signing material before reserving the one-shot sender
  // reference. A local certificate typo is safe to fix and must not strand
  // the record in SUBMITTING.
  const cert = readCertificateAndKey();
  const reservation = await reserveTransmission(messageID, fin.senderReference, fin.uetr, requestSha256, settings.environment, createdBy);
  if (!reservation.inserted) {
    return {
      messageID,
      senderReference: reservation.row.sender_reference,
      uetr: reservation.row.uetr || undefined,
      distributionId: reservation.row.distribution_id || undefined,
      provider: 'SWIFT_ALLIANCE_CLOUD',
      environment: reservation.row.environment,
      state: 'SUBMITTED',
      httpStatus: Number(reservation.row.response_status) || 201,
      requestSha256,
      alreadySubmitted: true,
    };
  }

  const requestUrl = `${settings.apiBaseUrl}/fin/messages`;
  let accessToken: string;
  try {
    accessToken = await getAccessToken(settings, cert);
  } catch (error: any) {
    await DatabaseService.getInstance().query(
      `DELETE FROM swift_network_transmissions WHERE message_id=$1 AND state='SUBMITTING'`,
      [messageID],
    );
    throw error;
  }

  const signature = signatureForBody(bodyString, requestUrl, settings, cert);
  let response: globalThis.Response;
  let responseText: string;
  try {
    response = await fetchWithTimeout(requestUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-SWIFT-Signature': signature,
      },
      body: bodyString,
    }, 30000);
    responseText = await response.text();
  } catch {
    await DatabaseService.getInstance().query(
      `UPDATE swift_network_transmissions SET state='UNKNOWN', response_summary=$2, updated_at=NOW() WHERE message_id=$1`,
      [messageID, 'Network outcome unknown after submitting to Alliance Cloud; verify the SWIFT channel before any retry.'],
    );
    throw new SwiftAllianceCloudError('The connection ended without a response after attempting FIN submission. The message may have been accepted; automatic retry is blocked to prevent duplicate payment instructions.', 'SWIFT_SUBMISSION_OUTCOME_UNKNOWN', 502, true);
  }

  if (response.status !== 201) {
    // A gateway/service error can occur after message acceptance. Keep all
    // non-success outcomes unresolved and never issue an automatic retry.
    const state = response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429
      ? 'REJECTED'
      : 'UNKNOWN';
    await DatabaseService.getInstance().query(
      `UPDATE swift_network_transmissions SET state=$2, response_status=$3, response_summary=$4, updated_at=NOW() WHERE message_id=$1`,
      [messageID, state, response.status, `Alliance Cloud returned HTTP ${response.status}; response body withheld from routine logs.`],
    );
    throw new SwiftAllianceCloudError(
      state === 'REJECTED'
        ? `Alliance Cloud rejected the FIN message (HTTP ${response.status}). No SENT status was written to Fabric.`
        : `Alliance Cloud returned HTTP ${response.status}; acceptance is uncertain. No SENT status was written to Fabric and automatic retry is blocked.`,
      state === 'REJECTED' ? 'SWIFT_SUBMISSION_REJECTED' : 'SWIFT_SUBMISSION_OUTCOME_UNKNOWN',
      state === 'REJECTED' ? 502 : 502,
      state === 'UNKNOWN',
    );
  }

  const parsed = summarizeResponse(responseText, response.headers.get('location'));
  let accepted;
  try {
    accepted = await DatabaseService.getInstance().query(
      `UPDATE swift_network_transmissions
         SET state='SUBMITTED', distribution_id=$2, response_status=$3, response_summary=$4,
             submitted_at=NOW(), updated_at=NOW()
       WHERE message_id=$1 AND state='SUBMITTING'
       RETURNING *`,
      [messageID, parsed.distributionId || null, response.status, parsed.summary],
    );
  } catch {
    throw new SwiftAllianceCloudError('Alliance Cloud accepted the FIN message, but the local evidence record could not be finalized. Do not resend; reconcile the sender reference in the SWIFT channel.', 'SWIFT_LOCAL_FINALIZATION_FAILED', 502, true);
  }
  if (!accepted.rows.length) {
    throw new SwiftAllianceCloudError('Alliance Cloud accepted the FIN message but the local transmission record could not be finalized. Do not resend; reconcile the SWIFT channel.', 'SWIFT_LOCAL_FINALIZATION_FAILED', 502, true);
  }
  return {
    messageID,
    senderReference: fin.senderReference,
    uetr: fin.uetr,
    distributionId: parsed.distributionId,
    provider: 'SWIFT_ALLIANCE_CLOUD',
    environment: settings.environment,
    state: 'SUBMITTED',
    httpStatus: response.status,
    requestSha256,
    alreadySubmitted: false,
  };
}

export async function getTransmissionRecord(messageID: string): Promise<any | undefined> {
  return DatabaseService.getInstance().get(
    `SELECT message_id, provider, environment, sender_reference, uetr, distribution_id, state,
            request_sha256, response_status, response_summary, transmission_report,
            created_by, created_at, updated_at, submitted_at
       FROM swift_network_transmissions WHERE message_id=$1`,
    [messageID],
  );
}

export async function getTransmissionRecords(messageIDs: string[]): Promise<any[]> {
  const ids = [...new Set(messageIDs.map((id) => text(id)).filter(Boolean))];
  if (!ids.length) return [];
  const database = DatabaseService.getInstance();
  if (!database.isConnected()) return [];
  return database.all(
    `SELECT message_id, provider, environment, sender_reference, uetr, distribution_id, state,
            response_status, response_summary, submitted_at
       FROM swift_network_transmissions WHERE message_id = ANY($1::text[])`,
    [ids],
  );
}

export async function fetchTransmissionReport(messageID: string): Promise<any> {
  const record = await getTransmissionRecord(messageID);
  if (!record) throw new SwiftAllianceCloudError('No Alliance Cloud transmission record exists for this message.', 'SWIFT_TRANSMISSION_NOT_FOUND', 404);
  if (record.state !== 'SUBMITTED') {
    return { record, report: record.transmission_report || null, reportFetched: false };
  }
  if (!record.distribution_id) {
    return { record, report: null, reportFetched: false, note: 'Alliance Cloud accepted the message, but did not return a distribution ID. Retrieve its transmission report from the SWIFT channel and reconcile it with the sender reference.' };
  }
  const settings = loadSettings();
  if (!settings.configured) throw new SwiftAllianceCloudError(`Alliance Cloud transport is not configured. Missing: ${settings.missingSettings.join(', ')}.`, 'SWIFT_TRANSPORT_NOT_CONFIGURED', 503);
  const cert = readCertificateAndKey();
  const token = await getAccessToken(settings, cert);
  const url = `${settings.apiBaseUrl}/fin/transmission-reports/${encodeURIComponent(String(record.distribution_id))}`;
  const response = await fetchWithTimeout(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  const textBody = await response.text();
  if (!response.ok) throw new SwiftAllianceCloudError(`Alliance Cloud transmission report request failed (HTTP ${response.status}).`, 'SWIFT_REPORT_FETCH_FAILED', 502);
  let report: any;
  try { report = textBody ? JSON.parse(textBody) : {}; } catch { report = { rawReport: textBody }; }
  await DatabaseService.getInstance().query(
    `UPDATE swift_network_transmissions SET transmission_report=$2::jsonb, updated_at=NOW() WHERE message_id=$1`,
    [messageID, JSON.stringify(report)],
  );
  const refreshedRecord = await getTransmissionRecord(messageID);
  return { record: refreshedRecord, report, reportFetched: true };
}

function parseFinField(finText: string, tag: string): string | undefined {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\r?\\n):${escaped}:([^\\r\\n]+)`).exec(finText);
  return match?.[1]?.trim();
}

function decodeFinPayload(payloadValue: unknown): string {
  const payload = text(payloadValue);
  if (!payload) throw new SwiftAllianceCloudError('Alliance Cloud returned a FIN distribution without a payload.', 'SWIFT_INBOX_PAYLOAD_MISSING', 502);
  if (payload.includes(':20:') || payload.includes(':21:')) return payload;
  try {
    const decoded = Buffer.from(payload, 'base64').toString('utf8');
    if (decoded.includes(':20:') || decoded.includes(':21:')) return decoded;
  } catch { /* report a safe parse error below */ }
  throw new SwiftAllianceCloudError('Alliance Cloud FIN payload could not be decoded as a FIN text block.', 'SWIFT_INBOX_PAYLOAD_INVALID', 502);
}

async function allianceReadRequest(pathname: string, settings: ReturnType<typeof loadSettings>, token: string): Promise<any> {
  const response = await fetchWithTimeout(`${settings.apiBaseUrl}${pathname}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  const bodyText = await response.text();
  if (!response.ok) throw new SwiftAllianceCloudError(`Alliance Cloud request failed (HTTP ${response.status}).`, 'SWIFT_ALLIANCE_REQUEST_FAILED', 502);
  try { return bodyText ? JSON.parse(bodyText) : {}; }
  catch { throw new SwiftAllianceCloudError('Alliance Cloud returned an unreadable response.', 'SWIFT_ALLIANCE_RESPONSE_INVALID', 502); }
}

async function allianceCloudAuthContext() {
  const settings = loadSettings();
  if (!settings.configured) {
    throw new SwiftAllianceCloudError(`Alliance Cloud transport is not configured. Missing: ${settings.missingSettings.join(', ')}.`, 'SWIFT_TRANSPORT_NOT_CONFIGURED', 503);
  }
  const cert = readCertificateAndKey();
  const token = await getAccessToken(settings, cert);
  return { settings, token };
}

async function loadFinDistribution(distributionID: string, settings: ReturnType<typeof loadSettings>, token: string): Promise<any> {
  if (!/^\d{1,20}$/.test(distributionID)) {
    throw new SwiftAllianceCloudError('SWIFT distribution ID must be numeric.', 'SWIFT_DISTRIBUTION_ID_INVALID', 400);
  }
  const distributionResult = await allianceReadRequest(`/distributions/${encodeURIComponent(distributionID)}`, settings, token);
  const distribution = distributionResult.distribution || distributionResult;
  if (String(distribution.id ?? distributionID) !== distributionID) {
    throw new SwiftAllianceCloudError('Alliance Cloud returned a different distribution than requested.', 'SWIFT_DISTRIBUTION_MISMATCH', 502);
  }
  if (String(distribution.service || '').toLowerCase() !== 'fin' || String(distribution.type || '').toLowerCase() !== 'message') {
    throw new SwiftAllianceCloudError('This Alliance Cloud distribution is not an inbound FIN message.', 'SWIFT_DISTRIBUTION_NOT_FIN_MESSAGE', 400);
  }
  const messageResult = await allianceReadRequest(`/fin/messages/${encodeURIComponent(distributionID)}`, settings, token);
  const message = messageResult.message || messageResult;
  const finText = decodeFinPayload(message.payload ?? message.fin_payload ?? message.finPayload);
  const type = text(message.message_type || message.messageType || message.type).toLowerCase();
  const senderBic = text(message.sender || message.sender_bic || message.senderBic).toUpperCase();
  const receiverBic = text(message.receiver || message.receiver_bic || message.receiverBic).toUpperCase();
  const amountField = parseFinField(finText, '32A');
  const amountMatch = amountField ? /^(\d{6})([A-Z]{3})([0-9]+(?:,[0-9]+)?)$/.exec(amountField) : null;
  return {
    distribution: {
      id: distributionID,
      service: distribution.service,
      type: distribution.type,
      messageCloudReference: distribution.message_cloud_reference || distribution.messageCloudReference || null,
    },
    messageType: type,
    senderBic,
    receiverBic,
    finText,
    fields: {
      reference: parseFinField(finText, '20') || null,
      relatedReference: parseFinField(finText, '21') || null,
      amount: amountMatch ? Number(amountMatch[3].replace(',', '.')) : null,
      currency: amountMatch?.[2] || null,
    },
  };
}

/**
 * Fetch real FIN message distributions for bank review. Reading this inbox
 * does not ACK or otherwise remove a distribution from Alliance Cloud.
 */
export async function listAllianceCloudFinInbox(limit = 25, offset = 0): Promise<any[]> {
  const boundedLimit = Math.min(10, Math.max(1, Math.floor(limit) || 10));
  const boundedOffset = Math.max(0, Math.floor(offset) || 0);
  const { settings, token } = await allianceCloudAuthContext();
  const list = await allianceReadRequest(`/distributions?limit=${boundedLimit}&offset=${boundedOffset}`, settings, token);
  const distributions = Array.isArray(list.distributions) ? list.distributions : [];
  const results: any[] = [];
  const finMessages = distributions.filter((distribution: any) =>
    text(distribution?.id) &&
    String(distribution?.service || '').toLowerCase() === 'fin' &&
    String(distribution?.type || '').toLowerCase() === 'message'
  );
  for (let offsetIndex = 0; offsetIndex < finMessages.length; offsetIndex += 5) {
    const batch = finMessages.slice(offsetIndex, offsetIndex + 5);
    const batchResults = await Promise.all(batch.map(async (distribution: any) => {
      const id = text(distribution.id);
      try {
        return await loadFinDistribution(id, settings, token);
      } catch (error: any) {
        return {
          distribution: { id, service: distribution.service, type: distribution.type },
          error: error.message || 'Could not download this FIN distribution.',
        };
      }
    }));
    results.push(...batchResults);
  }
  return results;
}

/** Load and validateable representation of one real inbox distribution. */
export async function getAllianceCloudFinDistribution(distributionID: string): Promise<any> {
  const { settings, token } = await allianceCloudAuthContext();
  return loadFinDistribution(distributionID, settings, token);
}

/** ACK a distribution only after the caller has committed its local action. */
export async function acknowledgeAllianceCloudDistribution(distributionID: string): Promise<void> {
  if (!/^\d{1,20}$/.test(distributionID)) {
    throw new SwiftAllianceCloudError('SWIFT distribution ID must be numeric.', 'SWIFT_DISTRIBUTION_ID_INVALID', 400);
  }
  const { settings, token } = await allianceCloudAuthContext();
  const response = await fetchWithTimeout(`${settings.apiBaseUrl}/distributions/${encodeURIComponent(distributionID)}/acks`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: '{}',
  });
  if (response.status !== 204 && response.status !== 404) {
    throw new SwiftAllianceCloudError(`Alliance Cloud did not ACK distribution ${distributionID} (HTTP ${response.status}).`, 'SWIFT_DISTRIBUTION_ACK_FAILED', 502, true);
  }
}

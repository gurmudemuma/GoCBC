// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Payment Service - Shared ledger-backed payment and NBE retention operations

import { FabricService } from './fabricService';
import { DatabaseService } from './databaseService';
import { AuditService } from './auditService';
import { CacheInvalidation } from './blockchainCacheService';
import { logger } from '../utils/logger';

export class PaymentService {
  private static instance: PaymentService;
  private fabricService: FabricService;
  private dbService: DatabaseService;
  private auditService: AuditService;

  private constructor() {
    this.fabricService = FabricService.getInstance();
    this.dbService = DatabaseService.getInstance();
    this.auditService = AuditService.getInstance();
  }

  public static getInstance(): PaymentService {
    if (!PaymentService.instance) {
      PaymentService.instance = new PaymentService();
    }
    return PaymentService.instance;
  }

  /** Resolve the retention policy from the active ledger forex allocation. */
  async getRetentionRateForLC(lcID: string, contractID: string, forexID?: string): Promise<number> {
    if (!lcID) throw new Error('An LC ID is required to resolve the retention rate from an allocated forex record');

    let allocations: any[];
    if (forexID) {
      const result = await this.fabricService.queryChaincode('ReadForex', [forexID]);
      if (!result.success || !result.data) {
        throw new Error(`Could not read forex allocation ${forexID} for LC ${lcID}`);
      }
      allocations = [result.data];
    } else {
      if (!contractID) throw new Error(`A contract ID is required to resolve the forex allocation for LC ${lcID}`);
      const result = await this.fabricService.queryChaincode('QueryForexByContract', [contractID]);
      if (!result.success || !Array.isArray(result.data)) {
        throw new Error(`Could not read forex allocations for contract ${contractID}`);
      }
      allocations = result.data;
    }

    const matches = allocations.filter((allocation: any) => {
      const allocationLC = String(allocation.lcId || allocation.LCID || allocation.lcID || '').trim().toLowerCase();
      const allocationContract = String(allocation.contractId || allocation.ContractID || '').trim().toLowerCase();
      const status = String(allocation.status || allocation.Status || '').toUpperCase();
      return allocationLC === lcID.trim().toLowerCase() &&
        (!contractID || !allocationContract || allocationContract === contractID.trim().toLowerCase()) &&
        ['ALLOCATED', 'UTILIZED'].includes(status);
    });
    if (matches.length !== 1) {
      throw new Error(matches.length === 0
        ? `LC ${lcID} has no active allocated forex record; payment cannot proceed`
        : `LC ${lcID} has multiple active forex allocations; resolve the duplicate records before payment`);
    }

    const rate = Number(matches[0].retentionRate ?? matches[0].RetentionRate);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 100) {
      throw new Error(`LC ${lcID} has an invalid NBE retention rate on its forex allocation`);
    }
    return rate;
  }

  /** Resolve a payment from Postgres or reconstruct its mirror from the ledger. */
  async resolvePayment(paymentID: string): Promise<any | null> {
    const pgPayment = await this.dbService.get(
      'SELECT * FROM payments WHERE payment_id = $1',
      [paymentID]
    );
    if (pgPayment) return pgPayment;

    let ledger: any;
    try {
      const read = await this.fabricService.queryChaincode('ReadPayment', [paymentID]);
      if (!read.success || !read.data) return null;
      ledger = read.data;
    } catch (readErr: any) {
      logger.warn(`[PaymentService] Could not read payment ${paymentID} from the ledger: ${readErr?.message}`);
      return null;
    }

    const total = Number(ledger.amount ?? ledger.Amount ?? 0);
    const rawRate = Number(ledger.retentionRate ?? ledger.RetentionRate ?? 0);
    const retentionRate = Number.isFinite(rawRate) && rawRate >= 0 && rawRate <= 100 ? rawRate : 0;
    const ledgerRetained = Number(ledger.retainedAmount ?? ledger.RetainedAmount);
    const retentionAmount = Number.isFinite(ledgerRetained)
      ? Math.round(ledgerRetained * 100) / 100
      : Math.round(total * retentionRate) / 100;
    const releaseAmount = Math.round((total - retentionAmount) * 100) / 100;
    const retentionReleased = Boolean(ledger.retentionReleased ?? ledger.RetentionReleased);
    const retentionConverted = Boolean(ledger.retentionConverted ?? ledger.RetentionConverted);
    const retentionStatus = retentionReleased
      ? 'RELEASED'
      : retentionConverted
        ? 'RETENTION_CONVERTED'
        : 'RECEIVED';
    const lcID = ledger.lcId ?? ledger.LCID ?? ledger.lcID ?? null;
    const reconciled: any = {
      payment_id: paymentID,
      contract_id: ledger.contractId ?? ledger.ContractID ?? null,
      shipment_id: ledger.shipmentId ?? ledger.ShipmentID ?? ledger.shipmentID ?? null,
      exporter_id: ledger.exporterId ?? ledger.ExporterID ?? null,
      lc_id: lcID,
      lc_number: lcID,
      forex_id: lcID ? `FOREX_${lcID}_REQUEST` : null,
      amount: total,
      amount_usd: total,
      currency: ledger.currency ?? ledger.Currency ?? 'USD',
      payment_method: ledger.paymentMethod ?? ledger.PaymentMethod ?? null,
      payment_date: ledger.paymentDate ?? ledger.PaymentDate ?? null,
      exchange_rate: ledger.exchangeRate ?? ledger.ExchangeRate ?? null,
      amount_birr: ledger.amountBirr ?? ledger.AmountBirr ?? null,
      retention_rate: retentionRate,
      retention_amount: retentionAmount,
      release_amount: releaseAmount,
      retention_exchange_rate: ledger.retentionExchangeRate ?? ledger.RetentionExchangeRate ?? null,
      retention_amount_birr: ledger.retentionAmountBirr ?? ledger.RetentionAmountBirr ?? null,
      retention_released: retentionReleased,
      retention_converted: retentionConverted,
      status: String(ledger.status ?? ledger.Status ?? 'PENDING'),
      retention_status: retentionStatus,
    };

    try {
      await this.dbService.run(
        `INSERT INTO payments (
          payment_id, contract_id, shipment_id, exporter_id, lc_id, lc_number, forex_id,
          amount, amount_usd, currency, payment_method, payment_date,
          retention_rate, retention_amount, release_amount,
          exchange_rate, amount_birr, retention_exchange_rate, retention_amount_birr,
          retention_released, retention_converted, status, retention_status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
        ON CONFLICT (payment_id) DO NOTHING`,
        [
          reconciled.payment_id, reconciled.contract_id, reconciled.shipment_id,
          reconciled.exporter_id, reconciled.lc_id, reconciled.lc_number,
          reconciled.forex_id, reconciled.amount, reconciled.amount_usd,
          reconciled.currency, reconciled.payment_method, reconciled.payment_date,
          reconciled.retention_rate, reconciled.retention_amount, reconciled.release_amount,
          reconciled.exchange_rate, reconciled.amount_birr,
          reconciled.retention_exchange_rate, reconciled.retention_amount_birr,
          reconciled.retention_released, reconciled.retention_converted,
          reconciled.status, reconciled.retention_status,
        ]
      );
      const stored = await this.dbService.get(
        'SELECT * FROM payments WHERE payment_id = $1',
        [paymentID]
      );
      if (stored) return stored;
    } catch (mirrorErr: any) {
      logger.warn(`[PaymentService] Could not reconcile ledger payment ${paymentID} into Postgres: ${mirrorErr?.message}`);
    }
    return reconciled;
  }

  /** Convert the exact policy retention to Birr after NBE confirmation. */
  async convertRetention(conversionData: {
    paymentID: string;
    exchangeRate: number;
    amountBirr: number;
    convertedBy: string;
    conversionRef: string;
    conversionDate: string;
    userId: string;
    userOrg: string;
  }) {
    try {
      logger.info(`[PaymentService] Converting retention for payment: ${conversionData.paymentID}`);

      const mirroredPayment = await this.resolvePayment(conversionData.paymentID);
      if (!mirroredPayment) throw new Error(`Payment not found: ${conversionData.paymentID}`);
      const ledgerResult = await this.fabricService.queryChaincode('ReadPayment', [conversionData.paymentID]);
      if (!ledgerResult.success || !ledgerResult.data) {
        throw new Error(`Payment not found: ${conversionData.paymentID}`);
      }
      const payment = ledgerResult.data as any;
      const paymentStatus = String(payment.status || payment.Status || '').toUpperCase();
      const retentionConverted = Boolean(payment.retentionConverted ?? payment.RetentionConverted);
      const retentionReleased = Boolean(payment.retentionReleased ?? payment.RetentionReleased);
      const retainedAmount = Number(payment.retainedAmount ?? payment.RetainedAmount ?? 0);
      if (retentionConverted) {
        throw new Error(`Retention already converted for payment: ${conversionData.paymentID}`);
      }
      if (paymentStatus !== 'CONFIRMED') {
        throw new Error(`Payment ${conversionData.paymentID} must be CONFIRMED by NBE before retention conversion; current status is ${paymentStatus || 'unknown'}`);
      }
      if (!retentionReleased) {
        throw new Error(`Payment ${conversionData.paymentID} must record proceeds release before retention conversion`);
      }
      if (!Number.isFinite(retainedAmount) || retainedAmount <= 0) {
        throw new Error(`Payment ${conversionData.paymentID} has no settled retention amount to convert`);
      }
      const expectedBirr = Math.round(retainedAmount * conversionData.exchangeRate * 100) / 100;
      if (!Number.isFinite(conversionData.amountBirr) || Math.abs(conversionData.amountBirr - expectedBirr) > 0.01) {
        throw new Error(`Converted amount must equal the ledger retention of ${retainedAmount.toFixed(2)} USD × ${conversionData.exchangeRate} ETB/USD (${expectedBirr.toFixed(2)} ETB)`);
      }

      // Connect as NBE MSP
      await this.fabricService.connectAsOrg('NBEMSP');

      // Submit conversion to blockchain
      const blockchainResult = await this.fabricService.submitTransaction(
        'ConvertRetention',
        conversionData.paymentID,
        conversionData.exchangeRate.toString(),
        conversionData.amountBirr.toString(),
        conversionData.convertedBy,
        conversionData.conversionRef,
        conversionData.conversionDate
      );

      // N7 (F11 pattern, mirroring releasePayment): keep the
      // ConvertRetention txId. The old code dropped it here, so the
      // convert response carried no txId, no blockchain_signatures row
      // existed for the conversion, and the chain tx had to be recovered
      // via a block scan. submitTransaction returns txId (and
      // transactionId as an alias); extract defensively, the same way
      // the audit metadata below does.
      const convertTxId =
        typeof blockchainResult === 'string'
          ? JSON.parse(blockchainResult).transactionId || null
          : (blockchainResult as any).txId || (blockchainResult as any).transactionId || null;

      // N7: signature row for the ConvertRetention call so the signer
      // and tx are findable without a block scan, exactly as
      // releasePayment records SettlePayment / RecordRetentionRelease.
      // Best-effort (recordChainSignature catches internally): the
      // ledger write already committed, so a failed PG write must not
      // turn the conversion into a 500.
      if (convertTxId) {
        await this.recordChainSignature({
          paymentID: conversionData.paymentID,
          txId: convertTxId,
          chaincodeFunction: 'ConvertRetention',
          signerOrg: 'NBEMSP',
          signerUsername: conversionData.convertedBy,
          actionType: 'RETENTION_CONVERSION',
        });
      }

      // Keep the settlement conversion figures separate from conversion
      // of the retained portion. A mirror failure must not make an already
      // committed ledger conversion look like a failed transaction.
      let pgMirrorFailed = false;
      try {
        await this.dbService.run(
          `UPDATE payments
           SET retention_status = CASE WHEN $6 THEN 'RELEASED' ELSE 'RETENTION_CONVERTED' END,
               retention_released = $6,
               retention_converted = TRUE,
               retention_exchange_rate = $1,
               retention_amount_birr = $2,
               converted_by = $3,
               conversion_ref = $4,
               conversion_date = $5,
               status = $7
           WHERE payment_id = $8`,
          [
            conversionData.exchangeRate,
            conversionData.amountBirr,
            conversionData.convertedBy,
            conversionData.conversionRef,
            conversionData.conversionDate,
            retentionReleased,
            paymentStatus,
            conversionData.paymentID
          ]
        );
      } catch (mirrorErr: any) {
        pgMirrorFailed = true;
        logger.error(`[PaymentService] Retention conversion landed on-chain but Postgres mirror failed for ${conversionData.paymentID}:`, mirrorErr);
      }
      CacheInvalidation.paymentsAll();

      // Audit log is a Postgres mirror; do not report failure after the
      // conversion has already committed to the ledger.
      try {
        await this.auditService.log({
        entityType: 'PAYMENT',
        entityId: conversionData.paymentID,
        action: 'CONVERT_RETENTION',
        performedBy: conversionData.userId,
        organization: conversionData.userOrg,
        performedByOrg: conversionData.userOrg,
        newValue: 'RETENTION_CONVERTED',
        // Shared audit contract: top-level operation txId — the
        // ConvertRetention tx (metadata already carries it).
        blockchainTxId: convertTxId ?? undefined,
        metadata: {
          retentionStatus: 'RETENTION_CONVERTED',
          exchangeRate: conversionData.exchangeRate,
          amountBirr: conversionData.amountBirr,
          retentionUSD: retainedAmount,
          blockchainTxId: convertTxId
        }
        });
      } catch (auditErr: any) {
        logger.error(`[PaymentService] Retention conversion audit mirror failed for ${conversionData.paymentID}:`, auditErr);
      }

      logger.info(`[PaymentService] Retention converted: ${retainedAmount} USD to ${conversionData.amountBirr} Birr @ ${conversionData.exchangeRate}`);

      // N7: return the chain txId(s) — the convert response used to
      // carry none, so the chain tx had to be recovered via a block
      // scan. txId/blockchainTxId is the ConvertRetention tx, mirroring
      // the release response (releasePayment returns the same pair).
      return {
        success: true,
        paymentID: conversionData.paymentID,
        status: paymentStatus,
        retentionStatus: 'RETENTION_CONVERTED',
        retentionUSD: retainedAmount,
        amountBirr: conversionData.amountBirr,
        exchangeRate: conversionData.exchangeRate,
        txId: convertTxId,
        blockchainTxId: convertTxId,
        pgMirrorFailed
      };

    } catch (error) {
      logger.error(`[PaymentService] Failed to convert retention:`, error);
      throw error;
    }
  }

  /**
   * Canonical SettlePayment invocation (TEST-STATUS-MATRIX §17 #14):
   * the bank settlement route submits SettlePayment with the 7-arg order — paymentID,
   * exchangeRate, retentionRate, payingBank, payingBankBIC,
   * swiftReference, nbeApprovalRef — from two places, a divergence
   * risk if the order ever changes. The bank route goes through here. Returns
   * the raw chain result; the caller decides the failure mode (the
   * settle route returns 400).
   */
  async settleOnChain(params: {
    paymentID: string;
    exchangeRate: string;
    retentionRate: string;
    payingBank: string;
    payingBankBIC: string;
    swiftReference: string;
    nbeApprovalRef: string;
  }) {
    return this.fabricService.invokeChaincode('SettlePayment', [
      params.paymentID,
      params.exchangeRate,
      params.retentionRate,
      params.payingBank,
      params.payingBankBIC,
      params.swiftReference,
      params.nbeApprovalRef,
    ], 'BanksMSP');
  }

  /**
   * Record the non-retained proceeds release on the ledger via
   * RecordRetentionRelease (chaincode payment.go, seq 11). The release
   * is an NBE action, so it is signed as NBEMSP, and it writes the
   * release evidence (retentionReleased=true, amount, released-by,
   * MSP, ref) WITHOUT changing Status — the same no-status-change
   * precedent as ConvertRetention. It only accepts NBE-confirmed
   * payments and refuses a second release. Throws on a chain rejection: the
   * transitional PG-only fallback was removed (N5), so a failure here
   * is a real failure. Returns the chain txId.
   */
  private async recordRetentionReleaseOnChain(params: {
    paymentID: string;
    releaseAmount: number;
    releasedBy: string;
    releaseRef: string;
    releaseDate: string;
  }): Promise<string | null> {
    await this.fabricService.connectAsOrg('NBEMSP');
    const releaseResult = await this.fabricService.invokeChaincode('RecordRetentionRelease', [
      params.paymentID,
      String(params.releaseAmount),
      params.releasedBy,
      params.releaseRef,
      params.releaseDate,
    ]);
    if (!releaseResult.success) {
      throw new Error((releaseResult as any).error || 'Fabric rejected transaction RecordRetentionRelease');
    }
    const txId = (releaseResult as any).txId || (releaseResult as any).transactionId || null;
    logger.info(`[PaymentService] Payment ${params.paymentID} proceeds release recorded on-chain (TX: ${txId})`);
    return txId;
  }

  /**
   * N7 (F11 pattern): record a payment chain call where it can be found
   * without a block scan — a blockchain_signatures row (signer + tx).
   * Used by releasePayment (RecordRetentionRelease),
   * convertRetention (ConvertRetention) and the settle route
   * (SettlePayment, via recordSettleSignature below). Best-effort: the
   * ledger write already committed, so a failed PG write must not turn
   * the operation into a 500.
   *
   * Leftover 2 dedupe: blockchain_tx_id has no UNIQUE constraint
   * (migration 046 only indexes it), and the same chain tx can reach
   * here twice — the settle route records SettlePayment and
   * releasePayment records its own SettlePayment call on the settleable
   * path — so a re-recorded tx must not leave a second row. One row
   * per chain tx, keyed on the txId itself.
   */
  private async recordChainSignature(params: {
    paymentID: string;
    txId: string | null;
    chaincodeFunction: string;
    signerOrg: string;
    signerUsername: string;
    actionType: string;
  }): Promise<void> {
    try {
      if (params.txId) {
        const existing = await this.dbService.get(
          `SELECT signature_id FROM blockchain_signatures WHERE blockchain_tx_id = $1 LIMIT 1`,
          [params.txId]
        );
        if (existing) {
          logger.info(`[PaymentService] Chain signature already recorded for tx ${params.txId} (${params.chaincodeFunction}) — skipping duplicate`);
          return;
        }
      }
      const signatureId = `SIG-${Date.now()}-${require('crypto').randomBytes(8).toString('hex')}`;
      await this.dbService.run(
        `INSERT INTO blockchain_signatures (
          signature_id, blockchain_tx_id, entity_type, entity_id,
          chaincode_function, signer_org, signer_username,
          blockchain_timestamp, action_type, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), $8, NOW())
        ON CONFLICT (signature_id) DO NOTHING`,
        [
          signatureId,
          params.txId || null,
          'PAYMENT',
          params.paymentID,
          params.chaincodeFunction,
          params.signerOrg,
          params.signerUsername,
          params.actionType,
        ]
      );
    } catch (sigErr: any) {
      logger.warn(`[PaymentService] Failed to store chain signature for ${params.paymentID} (${params.chaincodeFunction}): ${sigErr?.message}`);
    }
  }

  /**
   * Leftover 2: the settle route's SettlePayment call never left a
   * blockchain_signatures row, unlike release/convert, which record
   * theirs in-service. Public so the route can record it with the
   * route's own signer; same BanksMSP / PAYMENT_SETTLEMENT convention
   * releasePayment uses for its SettlePayment row. Best-effort
   * (recordChainSignature catches internally) and deduped by txId,
   * so a release that re-records the same settle tx cannot double it.
   */
  async recordSettleSignature(params: {
    paymentID: string;
    txId: string | null;
    signerUsername: string;
  }): Promise<void> {
    if (!params.txId) return;
    await this.recordChainSignature({
      paymentID: params.paymentID,
      txId: params.txId,
      chaincodeFunction: 'SettlePayment',
      signerOrg: 'BanksMSP',
      signerUsername: params.signerUsername,
      actionType: 'PAYMENT_SETTLEMENT',
    });
  }

  /** NBE records the settled non-retained proceeds release to exporter. */
  async releasePayment(releaseData: {
    paymentID: string;
    exporterAccount: string;
    releasedBy: string;
    releaseRef: string;
    releaseDate: string;
    userId: string;
    userOrg: string;
  }) {
    try {
      logger.info(`[PaymentService] Releasing non-retained proceeds for payment: ${releaseData.paymentID}`);

      // Create the PG mirror for legacy ledger-only LC payments, then
      // re-read the ledger because it is authoritative for workflow state.
      const mirroredPayment = await this.resolvePayment(releaseData.paymentID);
      if (!mirroredPayment) throw new Error(`Payment not found: ${releaseData.paymentID}`);
      const ledgerResult = await this.fabricService.queryChaincode('ReadPayment', [releaseData.paymentID]);
      if (!ledgerResult.success || !ledgerResult.data) {
        throw new Error(`Cannot release payment ${releaseData.paymentID}: its ledger state could not be read`);
      }
      const payment = ledgerResult.data as any;
      const onChainStatus = String(payment.status || payment.Status || '').toUpperCase();
      const retentionReleased = Boolean(payment.retentionReleased ?? payment.RetentionReleased);
      const retentionConverted = Boolean(payment.retentionConverted ?? payment.RetentionConverted);
      if (retentionReleased) throw new Error(`Payment already released: ${releaseData.paymentID}`);
      if (onChainStatus !== 'CONFIRMED') {
        throw new Error(`Cannot release payment ${releaseData.paymentID}: NBE confirmation is required after bank settlement; current ledger status is ${onChainStatus || 'unknown'}`);
      }

      const totalAmount = Number(payment.amount ?? payment.Amount ?? 0);
      const retainedAmount = Number(payment.retainedAmount ?? payment.RetainedAmount ?? 0);
      const retentionRate = Number(payment.retentionRate ?? payment.RetentionRate ?? 0);
      const releaseAmount = Math.round((totalAmount - retainedAmount) * 100) / 100;
      if (!Number.isFinite(totalAmount) || totalAmount <= 0 || !Number.isFinite(retainedAmount) || retainedAmount < 0 || retainedAmount > totalAmount || !Number.isFinite(retentionRate) || retentionRate < 0 || retentionRate > 100) {
        throw new Error(`Cannot release payment ${releaseData.paymentID}: settled retention values on the ledger are invalid`);
      }

      // NBE records the exporter release only after the bank has settled
      // the exact payment and NBE has confirmed that settlement. This
      // action never calls SettlePayment or changes the payment status.
      const releaseTxId = await this.recordRetentionReleaseOnChain({
        paymentID: releaseData.paymentID,
        releaseAmount,
        releasedBy: releaseData.releasedBy,
        releaseRef: releaseData.releaseRef,
        releaseDate: releaseData.releaseDate,
      });
      await this.recordChainSignature({
        paymentID: releaseData.paymentID,
        txId: releaseTxId,
        chaincodeFunction: 'RecordRetentionRelease',
        signerOrg: 'NBEMSP',
        signerUsername: releaseData.releasedBy,
        actionType: 'RETENTION_RELEASE',
      });

      let pgMirrorFailed = false;
      try {
        await this.dbService.run(
          `UPDATE payments
           SET status = $1,
               retention_status = 'RELEASED',
               retention_released = TRUE,
               retention_converted = $2,
               retention_rate = $3,
               retention_amount = $4,
               release_amount = $5
           WHERE payment_id = $6`,
          [onChainStatus, retentionConverted, retentionRate, retainedAmount, releaseAmount, releaseData.paymentID]
        );
      } catch (mirrorErr: any) {
        pgMirrorFailed = true;
        logger.error(`[PaymentService] Retention release landed on-chain but Postgres mirror failed for ${releaseData.paymentID}:`, mirrorErr);
      }
      CacheInvalidation.paymentsAll();

      try {
        await this.auditService.log({
          entityType: 'PAYMENT',
          entityId: releaseData.paymentID,
          action: 'RELEASE',
          performedBy: releaseData.userId,
          organization: releaseData.userOrg,
          performedByOrg: releaseData.userOrg,
          newValue: 'RELEASED',
          blockchainTxId: releaseTxId ?? undefined,
          metadata: {
            settlementStatus: onChainStatus,
            retentionStatus: 'RELEASED',
            releaseAmount,
            totalAmount,
            retainedAmount,
            exporterAccount: releaseData.exporterAccount,
            retentionReleaseTxId: releaseTxId,
          },
        });
      } catch (auditErr: any) {
        logger.error(`[PaymentService] Retention release audit mirror failed for ${releaseData.paymentID}:`, auditErr);
      }

      logger.info(`[PaymentService] Non-retained proceeds release recorded: ${releaseAmount} USD for ${releaseData.paymentID}`);
      return {
        success: true,
        paymentID: releaseData.paymentID,
        status: onChainStatus,
        retentionStatus: 'RELEASED',
        retentionReleased: true,
        retentionConverted,
        releaseAmount,
        totalAmount,
        retentionAmount: retainedAmount,
        txId: releaseTxId,
        blockchainTxId: releaseTxId,
        retentionReleaseTxId: releaseTxId,
        pgMirrorFailed,
      };
    } catch (error) {
      logger.error(`[PaymentService] Failed to release payment:`, error);
      throw error;
    }
  }

  /**
   * Get payment by ID
   */
  async getPayment(paymentID: string) {
    try {
      // Try database first
      const dbPayment = await this.dbService.get(
        'SELECT * FROM payments WHERE payment_id = $1',
        [paymentID]
      );

      if (dbPayment) {
        return dbPayment;
      }

      // Fallback to blockchain
      await this.fabricService.connectAsOrg('BanksMSP');
      const blockchainResult = await this.fabricService.queryChaincode(
        'ReadPayment',
        [paymentID]
      );

      return blockchainResult;

    } catch (error) {
      logger.error(`[PaymentService] Failed to get payment:`, error);
      throw error;
    }
  }

  /**
   * Get payments by contract
   */
  async getPaymentsByContract(contractID: string) {
    try {
      const payments = await this.dbService.all(
        'SELECT * FROM payments WHERE contract_id = $1 ORDER BY created_at DESC',
        [contractID]
      );

      return payments;

    } catch (error) {
      logger.error(`[PaymentService] Failed to get payments for contract:`, error);
      throw error;
    }
  }

  /**
   * Get payments by exporter
   */
  async getPaymentsByExporter(exporterID: string) {
    try {
      const payments = await this.dbService.all(
        'SELECT * FROM payments WHERE exporter_id = $1 ORDER BY created_at DESC',
        [exporterID]
      );

      return payments;

    } catch (error) {
      logger.error(`[PaymentService] Failed to get payments for exporter:`, error);
      throw error;
    }
  }

  /**
   * Get payment statistics for exporter (with retention breakdown)
   */
  async getPaymentStats(exporterID: string) {
    try {
      const payments = await this.getPaymentsByExporter(exporterID);

      const stats = {
        totalPayments: payments.length,
        totalAmountUSD: payments.reduce((sum, p) => sum + (p.amount_usd || 0), 0),
        totalRetentionUSD: payments.reduce((sum, p) => sum + (p.retention_amount || 0), 0),
        totalReleaseUSD: payments.reduce((sum, p) => sum + (p.release_amount || 0), 0),
        totalBirrReceived: payments.reduce((sum, p) => sum + (p.amount_birr || 0), 0),
        retentionRate: payments.length ? payments.reduce((sum, p) => sum + Number(p.retention_rate || 0), 0) / payments.length : 0,
        statusBreakdown: {
          received: payments.filter(p => p.retention_status === 'RECEIVED').length,
          retentionConverted: payments.filter(p => p.retention_converted === true || p.retention_status === 'RETENTION_CONVERTED').length,
          released: payments.filter(p => p.retention_status === 'RELEASED').length,
        },
        payments: payments
      };

      return stats;

    } catch (error) {
      logger.error(`[PaymentService] Failed to get payment stats:`, error);
      throw error;
    }
  }

  /**
   * Get all payments with optional filters
   */
  async getAllPayments(filters?: {
    exporterID?: string;
    status?: string;
    fromDate?: string;
    toDate?: string;
  }) {
    try {
      let query = 'SELECT * FROM payments WHERE 1=1';
      const params: any[] = [];
      let paramCount = 1;

      if (filters?.exporterID) {
        query += ` AND exporter_id = $${paramCount}`;
        params.push(filters.exporterID);
        paramCount++;
      }

      if (filters?.status) {
        query += ` AND status = $${paramCount}`;
        params.push(filters.status);
        paramCount++;
      }

      if (filters?.fromDate) {
        query += ` AND created_at >= $${paramCount}`;
        params.push(filters.fromDate);
        paramCount++;
      }

      if (filters?.toDate) {
        query += ` AND created_at <= $${paramCount}`;
        params.push(filters.toDate);
        paramCount++;
      }

      query += ' ORDER BY created_at DESC';

      const payments = await this.dbService.all(query, params);
      return payments;

    } catch (error) {
      logger.error(`[PaymentService] Failed to get all payments:`, error);
      throw error;
    }
  }
}

// Export singleton instance
export const paymentService = PaymentService.getInstance();

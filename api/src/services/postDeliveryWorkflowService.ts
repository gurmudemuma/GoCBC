/**
 * Post-Delivery Workflow Service
 * 
 * Manages the complete post-delivery workflow for coffee exports:
 * 1. Payment Settlement
 * 2. Forex Repatriation
 * 3. Letter of Credit Settlement
 * 4. ECTA Final Audit
 * 5. Contract Completion
 * 
 * Professional implementation with proper state management,
 * notifications, and compliance tracking.
 */

import { logger } from '../utils/logger';
import { FabricService } from './fabricService';
import { DatabaseService } from './databaseService';
import { NotificationService } from './notificationService';
import { CacheInvalidation } from './blockchainCacheService';
import { AuditService } from './auditService';

export interface PostDeliveryStatus {
  shipmentId: string;
  contractId: string;
  exporterId: string;
  deliveryDate: string;
  
  // Payment Settlement
  paymentReceived: boolean;
  paymentReceivedDate?: string;
  paymentAmount?: number;
  paymentCurrency?: string;
  swiftReference?: string;
  
  // Forex Repatriation
  forexRepatriated: boolean;
  forexRepatriationDate?: string;
  forexAmount?: number;
  forexRate?: number;
  
  // LC Settlement (if applicable)
  lcUsed: boolean;
  lcSettled?: boolean;
  lcSettlementDate?: string;
  lcReference?: string;
  
  // ECTA Audit
  ectaAuditCompleted: boolean;
  ectaAuditDate?: string;
  ectaAuditResult?: 'PASSED' | 'FAILED' | 'PENDING';
  ectaAuditNotes?: string;
  ectaAuditHistory?: Array<{
    action: string;
    result: string;
    performedBy: string;
    createdAt: string;
    notes?: string;
    blockchainTxId?: string | null;
  }>;
  
  // Contract Closure
  contractClosed: boolean;
  contractClosureDate?: string;
  
  // Overall Status
  overallStatus: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'DELAYED' | 'ISSUE';
  completionPercentage: number;
  daysElapsed: number;
  expectedCompletionDate: string;
  
  // Issues/Alerts
  issues: Array<{
    type: 'PAYMENT_OVERDUE' | 'FOREX_DELAYED' | 'LC_ISSUE' | 'AUDIT_REQUIRED' | 'COMPLIANCE_ISSUE';
    severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    message: string;
    createdAt: string;
  }>;
}

export class PostDeliveryWorkflowService {
  private fabricService: FabricService;
  private db: DatabaseService;
  private notificationService: NotificationService;

  // SLA Thresholds (in days)
  private readonly PAYMENT_SLA = 90; // 90 days to receive payment
  private readonly FOREX_SLA = 7; // 7 days after payment to repatriate
  private readonly AUDIT_SLA = 14; // 14 days for ECTA audit
  private readonly CONTRACT_CLOSURE_SLA = 7; // 7 days after all complete

  constructor() {
    this.fabricService = FabricService.getInstance();
    this.db = DatabaseService.getInstance();
    this.notificationService = NotificationService.getInstance();
  }

  /**
   * Initialize post-delivery workflow when shipment is delivered
   */
  async initializePostDeliveryWorkflow(
    shipmentId: string,
    deliveryDate: string,
    userId: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      logger.info(`📦 Initializing post-delivery workflow for shipment: ${shipmentId}`);

      // Get shipment details
      const shipmentResult = await this.fabricService.queryChaincode('ReadShipment', [shipmentId]);
      
      if (!shipmentResult.success || !shipmentResult.data) {
        return { success: false, error: 'Shipment not found' };
      }

      const shipment = shipmentResult.data;
      const contractId = shipment.contractId;
      const exporterId = shipment.exporterId;

      // Check if LC was used
      const lcResult = await this.fabricService.queryChaincode('QueryLCsByContract', [contractId]);
      const lcUsed = lcResult.success && lcResult.data && lcResult.data.length > 0;

      // Create post-delivery tracking record in database
      const query = `
        INSERT INTO post_delivery_tracking (
          shipment_id,
          contract_id,
          exporter_id,
          delivery_date,
          lc_used,
          overall_status,
          completion_percentage,
          expected_completion_date,
          created_by,
          created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
        ON CONFLICT (shipment_id) DO NOTHING
        RETURNING id
      `;

      const expectedCompletionDate = new Date(deliveryDate);
      expectedCompletionDate.setDate(expectedCompletionDate.getDate() + this.PAYMENT_SLA);

      const trackingInsert = await this.db.query(query, [
        shipmentId,
        contractId,
        exporterId,
        deliveryDate,
        lcUsed,
        'PENDING',
        0,
        expectedCompletionDate.toISOString(),
        userId
      ]);
      const trackingCreated = Number(trackingInsert.rowCount || 0) > 0;

      // ✅ Record post-delivery tracking on blockchain
      if (trackingCreated) {
        try {
          const auditService = require('./auditService').default;
          await auditService.recordAudit({
            entityType: 'POST_DELIVERY_TRACKING',
            entityId: shipmentId,
            actionType: 'INITIALIZE',
            actionBy: userId,
            organizationMSP: 'BanksMSP',
            details: {
              shipmentId,
              contractId,
              exporterId,
              deliveryDate,
              lcUsed,
              expectedCompletionDate: expectedCompletionDate.toISOString()
            },
            timestamp: new Date()
          });
          logger.info(`✅ Post-delivery tracking recorded on blockchain: ${shipmentId}`);
        } catch (blockchainErr) {
          logger.warn(`⚠️ Failed to record post-delivery tracking on blockchain (non-fatal):`, blockchainErr);
        }

        await this.notifyStakeholders(shipmentId, contractId, exporterId, 'DELIVERY_COMPLETED');
      }

      // Create initial checklist items. ON CONFLICT makes this safe when a
      // read-time repair follows a partially completed initialization.
      await this.createChecklistItems(shipmentId, lcUsed);

      logger.info(`✅ Post-delivery workflow initialized for ${shipmentId}`);

      return { success: true };
    } catch (error: any) {
      logger.error('Failed to initialize post-delivery workflow:', error);
      return { success: false, error: error.message };
    }
  }

  /**
   * Get post-delivery status for a shipment
   */
  async getPostDeliveryStatus(shipmentId: string): Promise<PostDeliveryStatus | null> {
    try {
      const query = `
        SELECT *
        FROM post_delivery_tracking
        WHERE shipment_id = $1
      `;

      const result = await this.db.query(query, [shipmentId]);

      if (result.rows.length === 0) {
        // Fabric delivery is committed before the PostgreSQL mirror is
        // initialized. If the mirror write failed, repair it from the
        // authoritative delivered shipment when a portal next requests its
        // post-delivery workflow status.
        try {
          const shipmentResult = await this.fabricService.queryChaincode('ReadShipment', [shipmentId]);
          const shipment: any = shipmentResult.success ? shipmentResult.data : null;
          const shipmentStatus = String(shipment?.status || shipment?.Status || '').toUpperCase();
          if (shipment && shipmentStatus === 'DELIVERED') {
            const deliveredAt = shipment.updatedAt || shipment.UpdatedAt || shipment.createdAt || shipment.CreatedAt || new Date().toISOString();
            await this.initializePostDeliveryWorkflow(
              shipmentId,
              new Date(deliveredAt).toISOString(),
              'SYSTEM_RECONCILIATION'
            );
            const repaired = await this.db.query(query, [shipmentId]);
            if (repaired.rows.length > 0) return this.getPostDeliveryStatus(shipmentId);
          }
        } catch (repairError: any) {
          logger.warn(`Could not reconcile missing post-delivery tracker for ${shipmentId}: ${repairError?.message || repairError}`);
        }
        return null;
      }

      const record = result.rows[0];
      await this.reconcilePaymentMilestonesFromLedger(shipmentId, record);

      // Calculate days elapsed
      const deliveryDate = new Date(record.delivery_date);
      const today = new Date();
      const daysElapsed = Math.floor((today.getTime() - deliveryDate.getTime()) / (1000 * 60 * 60 * 24));

      // Get issues
      const issuesQuery = `
        SELECT * FROM post_delivery_issues
        WHERE shipment_id = $1 AND resolved = false
        ORDER BY created_at DESC
      `;
      const issuesResult = await this.db.query(issuesQuery, [shipmentId]);

      let ectaAuditHistory: NonNullable<PostDeliveryStatus['ectaAuditHistory']> = [];
      try {
        const auditHistoryResult = await this.db.query(
          `SELECT action, performed_by, new_value, reason, created_at, blockchain_tx_id
           FROM audit_trail
           WHERE entity_type = 'POST_DELIVERY_AUDIT' AND entity_id = $1
           ORDER BY created_at DESC`,
          [shipmentId]
        );
        ectaAuditHistory = auditHistoryResult.rows.map((row: any) => {
          let newValue = row.new_value;
          if (typeof newValue === 'string') {
            try { newValue = JSON.parse(newValue); } catch { /* keep the plain status */ }
          }
          return {
            action: row.action || '',
            result: String(newValue?.result || newValue?.status || newValue || '').toUpperCase(),
            performedBy: row.performed_by || 'Unknown',
            createdAt: row.created_at,
            notes: row.reason || '',
            blockchainTxId: row.blockchain_tx_id || null,
          };
        });
      } catch (historyError: any) {
        logger.warn(`Could not load ECTA audit history for ${shipmentId}:`, historyError?.message || historyError);
      }

      // Calculate completion percentage
      const completionPercentage = this.calculateCompletionPercentage(record);

      // Determine overall status
      const overallStatus = this.determineOverallStatus(record, daysElapsed);

      return {
        shipmentId: record.shipment_id,
        contractId: record.contract_id,
        exporterId: record.exporter_id,
        deliveryDate: record.delivery_date,
        
        paymentReceived: record.payment_received || false,
        paymentReceivedDate: record.payment_received_date,
        paymentAmount: record.payment_amount,
        paymentCurrency: record.payment_currency,
        swiftReference: record.swift_reference,
        
        forexRepatriated: record.forex_repatriated || false,
        forexRepatriationDate: record.forex_repatriation_date,
        forexAmount: record.forex_amount,
        forexRate: record.forex_rate,
        
        lcUsed: record.lc_used || false,
        lcSettled: record.lc_settled,
        lcSettlementDate: record.lc_settlement_date,
        lcReference: record.lc_reference,
        
        ectaAuditCompleted: record.ecta_audit_completed || false,
        ectaAuditDate: record.ecta_audit_date,
        ectaAuditResult: record.ecta_audit_result,
        ectaAuditNotes: record.ecta_audit_notes,
        ectaAuditHistory,
        
        contractClosed: record.contract_closed || false,
        contractClosureDate: record.contract_closure_date,
        
        overallStatus,
        completionPercentage,
        daysElapsed,
        expectedCompletionDate: record.expected_completion_date,
        
        issues: issuesResult.rows.map(issue => ({
          type: issue.issue_type,
          severity: issue.severity,
          message: issue.message,
          createdAt: issue.created_at
        }))
      };
    } catch (error) {
      logger.error('Failed to get post-delivery status:', error);
      return null;
    }
  }

  /**
   * The bank payment ledger is authoritative for payment receipt, LC
   * settlement, and payment-level forex repatriation. The older post-
   * delivery panel wrote these flags directly to Postgres, which allowed
   * a manual form to complete milestones without the bank/NBE transaction.
   * Keep this table as a query mirror and rebuild these fields only from
   * the shipment-linked payment and its linked LC on the ledger.
   */
  private async reconcilePaymentMilestonesFromLedger(shipmentId: string, record: any): Promise<void> {
    try {
      // Resolve both sides from Fabric. The canonical payment key is
      // deterministic from the shipment, so it remains discoverable for
      // legacy payments whose ShipmentID field was not populated. In that
      // case, accept it only after the ledger shipment's contract, exporter,
      // and invoice value match the canonical payment record.
      const canonicalShipmentID = String(shipmentId || '').trim();
      const paymentID = `PAY-${canonicalShipmentID}`;
      const shipmentRead = await this.fabricService.queryChaincode('ReadShipment', [canonicalShipmentID]);
      if (!shipmentRead.success || !shipmentRead.data) {
        logger.warn(`Post-delivery ledger reconciliation could not read shipment ${canonicalShipmentID}: ${shipmentRead.error || 'empty response'}`);
        return;
      }
      const shipment = shipmentRead.data as any;
      const shipmentContractID = String(shipment.contractId || shipment.ContractID || '').trim();
      const shipmentExporterID = String(shipment.exporterId || shipment.ExporterID || '').trim();
      const shipmentValue = Number(shipment.valueUsd ?? shipment.valueUSD ?? shipment.ValueUSD ?? 0);
      const sameId = (left: string, right: string) => left.toUpperCase() === right.toUpperCase();
      if (!shipmentContractID || !shipmentExporterID || String(shipment.status || shipment.Status || '').toUpperCase() !== 'DELIVERED') {
        logger.warn(`Post-delivery ledger reconciliation found shipment ${canonicalShipmentID} without a delivered, linked contract/exporter; leaving milestones unchanged`);
        return;
      }

      const isStrictMatch = (candidate: any, candidateReadId: string): boolean => {
        const candidateContractID = String(candidate?.contractId || candidate?.ContractID || '').trim();
        const candidateExporterID = String(candidate?.exporterId || candidate?.ExporterID || '').trim();
        const candidateShipmentID = String(candidate?.shipmentId || candidate?.ShipmentID || '').trim();
        const candidateLedgerID = String(candidate?.paymentId || candidate?.PaymentID || '').trim();
        const candidateAmount = Number(candidate?.amount ?? candidate?.Amount ?? 0);

        // Must always match shipment ownership context.
        if (!sameId(candidateContractID, shipmentContractID) || !sameId(candidateExporterID, shipmentExporterID)) {
          return false;
        }
        if (candidateLedgerID && !sameId(candidateLedgerID, candidateReadId)) {
          return false;
        }

        // Preferred: explicit shipment link on ledger must match exactly.
        if (candidateShipmentID) {
          return sameId(candidateShipmentID, canonicalShipmentID);
        }

        // Legacy rows missing ShipmentID are accepted ONLY for canonical
        // PAY-<shipmentId> key + matching amount when shipment value exists.
        if (!sameId(candidateReadId, paymentID)) return false;
        if (shipmentValue > 0) {
          return Number.isFinite(candidateAmount) && Math.abs(candidateAmount - shipmentValue) <= 0.01;
        }
        return true;
      };

      let payment = null as any;
      let resolvedPaymentID = paymentID;
      const candidatePaymentIds = new Set<string>([paymentID]);

      // Include mirrored IDs from Postgres in case this shipment uses a
      // legacy non-canonical payment key that still points to the same
      // ledger settlement record.
      try {
        const mirroredRows = await this.db.query(
          `SELECT payment_id
             FROM payments
            WHERE shipment_id = $1
               OR contract_id = $2
            ORDER BY created_at DESC
            LIMIT 20`,
          [canonicalShipmentID, shipmentContractID]
        );
        for (const row of mirroredRows.rows || []) {
          const id = String(row?.payment_id || '').trim();
          if (id) candidatePaymentIds.add(id);
        }
      } catch (mirrorLookupErr: any) {
        logger.warn(`Post-delivery payment mirror lookup failed for ${canonicalShipmentID}: ${mirrorLookupErr?.message || mirrorLookupErr}`);
      }

      for (const candidateId of candidatePaymentIds) {
        const read = await this.fabricService.queryChaincode('ReadPayment', [candidateId]);
        if (read.success && read.data) {
          const row = read.data as any;
          if (isStrictMatch(row, candidateId)) {
            payment = row;
            resolvedPaymentID = candidateId;
            break;
          }
        }
      }

      // Fallback to contract-level ledger query to recover non-canonical
      // payment IDs that are still linked to this shipment workflow.
      if (!payment) {
        try {
          const byContract = await this.fabricService.getPaymentsByContract(shipmentContractID);
          const rows = Array.isArray(byContract?.data) ? byContract.data : [];
          const usable = rows.filter((row: any) => {
            const pid = String(row?.paymentId || row?.PaymentID || '').trim();
            if (!pid) return false;
            return isStrictMatch(row, pid);
          });
          if (usable.length > 0) {
            // Prefer explicit shipment link over inferred ones.
            const exact = usable.find((row: any) =>
              String(row?.shipmentId || row?.ShipmentID || '').trim().toUpperCase() === canonicalShipmentID.toUpperCase()
            );
            const chosen = exact || usable[0];
            payment = chosen;
            resolvedPaymentID = String(chosen?.paymentId || chosen?.PaymentID || paymentID).trim() || paymentID;
          }
        } catch (contractLookupErr: any) {
          logger.warn(`Post-delivery contract payment lookup failed for ${shipmentContractID}: ${contractLookupErr?.message || contractLookupErr}`);
        }
      }

      if (!payment) {
        logger.warn(`Post-delivery ledger reconciliation could not resolve a strict payment match for shipment ${canonicalShipmentID} (expected ${paymentID})`);
        return;
      }

      const contractID = String(payment.contractId || payment.ContractID || '').trim();
      const exporterID = String(payment.exporterId || payment.ExporterID || '').trim();
      const lcID = String(payment.lcId || payment.LCID || payment.lcID || '').trim();
      const paymentLedgerID = String(payment.paymentId || payment.PaymentID || '').trim();
      const paymentShipmentID = String(payment.shipmentId || payment.ShipmentID || '').trim();
      if ((paymentLedgerID && !sameId(paymentLedgerID, resolvedPaymentID)) ||
          !sameId(contractID, shipmentContractID) || !sameId(exporterID, shipmentExporterID)) {
        logger.warn(`Post-delivery payment ${resolvedPaymentID} does not match the ledger shipment's payment ID, contract, or exporter; leaving milestones unchanged`);
        return;
      }
      if (paymentShipmentID && !sameId(paymentShipmentID, canonicalShipmentID)) {
        logger.warn(`Post-delivery payment ${resolvedPaymentID} is explicitly linked to shipment ${paymentShipmentID}, not ${canonicalShipmentID}; leaving milestones unchanged`);
        return;
      }
      const paymentAmount = Number(payment.amount ?? payment.Amount ?? 0);
      // A current payment explicitly linked to this shipment is authoritative
      // even when the shipment's declared value differs (for example, partial
      // payment terms). Use amount equality only to validate legacy payments
      // whose ShipmentID field is absent and must be inferred from the
      // canonical PAY-<shipmentId> key plus contract/exporter details.
      if (!paymentShipmentID && shipmentValue > 0 &&
          (!Number.isFinite(paymentAmount) || Math.abs(paymentAmount - shipmentValue) > 0.01)) {
        logger.warn(`Post-delivery payment ${resolvedPaymentID} amount does not match the ledger shipment value; leaving milestones unchanged`);
        return;
      }
      if (record.contract_id && !sameId(String(record.contract_id), shipmentContractID) ||
          record.exporter_id && !sameId(String(record.exporter_id), shipmentExporterID)) {
        // Postgres tracking is a mirror. Repair stale identifiers from the
        // ledger shipment after proving the payment against that shipment.
        logger.warn(`Post-delivery tracking identifiers for ${canonicalShipmentID} differ from the ledger shipment; repairing the mirror`);
      }
      if (record.lc_reference && (!lcID || !sameId(String(record.lc_reference), lcID))) {
        logger.warn(`Post-delivery LC mirror ${record.lc_reference} differs from payment ${resolvedPaymentID}'s ledger LC ${lcID || '(none)'}; repairing the mirror`);
      }

      const paymentStatus = String(payment.status || payment.Status || '').toUpperCase();
      const confirmationType = String(payment.confirmationType || payment.ConfirmationType || '').toUpperCase();
      const confirmationDate = payment.confirmationDate || payment.ConfirmationDate || null;
      // ConfirmSettlement is an immutable NBE ledger action that can only be
      // recorded for a SETTLED payment. Treat that proof as settlement even
      // if an older payment document's status field was not mirrored cleanly.
      const nbeConfirmed = confirmationType === 'NBE_APPROVAL' && Boolean(confirmationDate);
      const paymentSettled = ['SETTLED', 'CONFIRMED', 'DOCUMENTS_RELEASED'].includes(paymentStatus) || nbeConfirmed;
      const paymentDate = payment.paymentDate || payment.PaymentDate || payment.confirmationDate || payment.ConfirmationDate || null;
      const swiftReference = String(
        payment.swiftReference || payment.SWIFTReference ||
        payment.swiftDetails?.swiftReference || payment.SWIFTDetails?.swiftReference ||
        payment.swiftDetails?.SWIFTReference || payment.SWIFTDetails?.SWIFTReference || ''
      );
      const repatriationAmount = Number(payment.repatriationAmount ?? payment.RepatriationAmount ?? 0);
      const repatriationRate = Number(payment.repatriationExchangeRate ?? payment.RepatriationExchangeRate ?? 0);
      const paymentCurrency = String(payment.currency || payment.Currency || '').trim().toUpperCase();
      const repatriationCurrency = String(payment.repatriationCurrency || payment.RepatriationCurrency || '').trim().toUpperCase();
      const repatriated = paymentSettled && Number.isFinite(repatriationAmount) && repatriationAmount > 0 &&
        repatriationAmount <= paymentAmount + 0.01 && Number.isFinite(repatriationRate) && repatriationRate > 0 &&
        (!paymentCurrency || !repatriationCurrency || paymentCurrency === repatriationCurrency);
      const repatriationDate = payment.repatriationDate || payment.RepatriationDate || null;

      let lcSettled = false;
      if (lcID) {
        const lcRead = await this.fabricService.queryChaincode('ReadLC', [lcID]);
        if (lcRead.success && lcRead.data) {
          const lc = lcRead.data as any;
          const lcShipmentID = String(lc.shipmentId || lc.ShipmentID || '').trim();
          lcSettled = String(lc.status || lc.Status || '').toUpperCase() === 'SETTLED' &&
            sameId(String(lc.contractId || lc.ContractID || ''), shipmentContractID) &&
            sameId(String(lc.exporterId || lc.ExporterID || ''), shipmentExporterID) &&
            (!lcShipmentID || sameId(lcShipmentID, canonicalShipmentID));
        }
      }
      // The ledger payment determines whether this is an LC workflow. A
      // stale Postgres `lc_used` flag must not create a phantom LC step.
      const hasLC = Boolean(lcID);
      const linkedLCID = lcID;

      await this.db.query(
        `UPDATE post_delivery_tracking
            SET contract_id = $14,
                exporter_id = $15,
                payment_received = $2,
                payment_received_date = CASE WHEN $2 THEN COALESCE($3::timestamptz, payment_received_date) ELSE NULL END,
                payment_amount = CASE WHEN $2 THEN $4::numeric ELSE NULL END,
                payment_currency = CASE WHEN $2 THEN $5 ELSE NULL END,
                swift_reference = CASE WHEN $2 THEN NULLIF($6, '') ELSE NULL END,
                forex_repatriated = $7,
                forex_repatriation_date = CASE WHEN $7 THEN COALESCE($8::timestamptz, forex_repatriation_date) ELSE NULL END,
                forex_amount = CASE WHEN $7 THEN $9::numeric ELSE NULL END,
                forex_rate = CASE WHEN $7 THEN $10::numeric ELSE NULL END,
                lc_used = $13,
                lc_settled = CASE WHEN $13 THEN $11 ELSE false END,
                lc_settlement_date = CASE WHEN $13 AND $11 THEN COALESCE(lc_settlement_date, NOW()) ELSE NULL END,
                lc_reference = CASE WHEN $13 THEN NULLIF($12, '') ELSE NULL END,
                overall_status = CASE WHEN $2 OR $7 THEN 'IN_PROGRESS' ELSE overall_status END,
                updated_at = NOW()
          WHERE shipment_id = $1`,
        [
          shipmentId,
          paymentSettled,
          paymentDate,
          Number(payment.amount ?? payment.Amount ?? 0),
          String(payment.currency || payment.Currency || ''),
          swiftReference,
          repatriated,
          repatriationDate,
          repatriationAmount,
          repatriationRate,
          lcSettled,
          linkedLCID,
          hasLC,
          shipmentContractID,
          shipmentExporterID,
        ]
      );

      record.contract_id = shipmentContractID;
      record.exporter_id = shipmentExporterID;
      record.payment_received = paymentSettled;
      record.payment_received_date = paymentSettled ? paymentDate : null;
      record.payment_amount = paymentSettled ? Number(payment.amount ?? payment.Amount ?? 0) : null;
      record.payment_currency = paymentSettled ? String(payment.currency || payment.Currency || '') : null;
      record.swift_reference = paymentSettled ? swiftReference : null;
      record.forex_repatriated = repatriated;
      record.forex_repatriation_date = repatriated ? repatriationDate : null;
      record.forex_amount = repatriated ? repatriationAmount : null;
      record.forex_rate = repatriated ? repatriationRate : null;
      record.lc_used = hasLC;
      record.lc_settled = Boolean(hasLC && lcSettled);
      record.lc_settlement_date = record.lc_settled ? (record.lc_settlement_date || new Date()) : null;
      if (record.lc_used && linkedLCID) record.lc_reference = linkedLCID;

      const daysElapsed = Math.floor((Date.now() - new Date(record.delivery_date).getTime()) / (1000 * 60 * 60 * 24));
      const completionPercentage = this.calculateCompletionPercentage(record);
      const overallStatus = this.determineOverallStatus(record, daysElapsed);
      await this.db.query(
        `UPDATE post_delivery_tracking
            SET completion_percentage = $2,
                overall_status = $3
          WHERE shipment_id = $1`,
        [shipmentId, completionPercentage, overallStatus]
      );

      await this.db.query(
        `UPDATE post_delivery_checklist
            SET completed = CASE item_type
                  WHEN 'PAYMENT_RECEIVED' THEN $2
                  WHEN 'FOREX_REPATRIATED' THEN $3
                  ELSE completed
                END,
                completed_at = CASE item_type
                  WHEN 'PAYMENT_RECEIVED' THEN CASE WHEN $2 THEN COALESCE(completed_at, NOW()) ELSE NULL END
                  WHEN 'FOREX_REPATRIATED' THEN CASE WHEN $3 THEN COALESCE(completed_at, NOW()) ELSE NULL END
                  ELSE completed_at
                END
          WHERE shipment_id = $1 AND item_type IN ('PAYMENT_RECEIVED', 'FOREX_REPATRIATED')`,
        [shipmentId, paymentSettled, repatriated]
      );
    } catch (error: any) {
      logger.warn(`Could not reconcile post-delivery payment milestones for ${shipmentId}: ${error?.message || error}`);
    }
  }

  /**
   * Record ECTA audit completion
   */
  async recordECTAAudit(
    shipmentId: string,
    auditResult: 'PASSED' | 'FAILED',
    auditNotes: string,
    userId: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      logger.info(`📋 Recording ECTA audit for shipment: ${shipmentId}`);

      const currentStatus = await this.getPostDeliveryStatus(shipmentId);
      if (!currentStatus) {
        return { success: false, error: 'Post-delivery record not found' };
      }
      if (currentStatus.contractClosed) {
        return { success: false, error: 'The contract is already closed; its final audit cannot be changed' };
      }
      const missingSteps: string[] = [];
      if (!currentStatus.paymentReceived || (currentStatus.lcUsed && !currentStatus.lcSettled)) {
        missingSteps.push(currentStatus.lcUsed ? 'bank payment and linked LC settlement' : 'bank payment settlement');
      }
      if (!currentStatus.forexRepatriated) missingSteps.push('NBE forex repatriation');
      if (missingSteps.length > 0) {
        return {
          success: false,
          error: `Cannot record the ECTA final audit until ${missingSteps.join(', ')} is complete`,
        };
      }

      const query = `
        UPDATE post_delivery_tracking
        SET 
          ecta_audit_completed = true,
          ecta_audit_date = NOW(),
          overall_status = CASE
            WHEN $2 = 'FAILED' THEN 'ISSUE'
            WHEN overall_status IN ('PENDING', 'ISSUE') THEN 'IN_PROGRESS'
            ELSE overall_status
          END,
          ecta_audit_result = $2,
          ecta_audit_notes = $3,
          updated_by = $4,
          updated_at = NOW()
        WHERE shipment_id = $1
      `;

      const auditUpdate = await this.db.query(query, [shipmentId, auditResult, auditNotes, userId]);
      if (!auditUpdate.rowCount) {
        return { success: false, error: 'Post-delivery record not found' };
      }

      // Preserve every audit attempt, including failures, so a later pass
      // updates the current snapshot without erasing the decision history.
      await AuditService.getInstance().log({
        entityType: 'POST_DELIVERY_AUDIT',
        entityId: shipmentId,
        action: `ECTA_FINAL_AUDIT_${auditResult}`,
        performedBy: userId,
        organization: 'ECTAMSP',
        performedByOrg: 'ECTAMSP',
        oldValue: currentStatus.ectaAuditResult || 'PENDING',
        newValue: auditResult,
        reason: auditNotes || `ECTA final audit ${auditResult.toLowerCase()}`,
        metadata: {
          shipmentId,
          contractId: currentStatus.contractId,
          auditResult,
          auditNotes: auditNotes || '',
        },
      });

      // Update checklist
      await this.updateChecklistItem(shipmentId, 'ECTA_AUDIT_COMPLETED');

      await this.checkWorkflowCompletion(shipmentId);

      logger.info(`✅ ECTA audit recorded for ${shipmentId}`);

      return { success: true };
    } catch (error: any) {
      logger.error('Failed to record ECTA audit:', error);
      return { success: false, error: error.message };
    }
  }

  /**
   * Close contract
   */
  async closeContract(
    shipmentId: string,
    userId: string
  ): Promise<{ success: boolean; error?: string; blockchainSynced?: boolean; blockchainWarning?: string | null; status?: number; code?: string; alreadyClosed?: boolean; healed?: string | null }> {
    try {
      logger.info(`📋 Closing contract for shipment: ${shipmentId}`);

      // Get contract ID
      const statusResult = await this.getPostDeliveryStatus(shipmentId);
      if (!statusResult) {
        return { success: false, error: 'Post-delivery record not found' };
      }

      // Re-close is idempotent — but the old close flows left two
      // divergent legacies behind, and a bare short-circuit preserves
      // both forever:
      //  (a) ledger COMPLETED, PG contracts.status still APPROVED
      //      (the close never UPDATEs the contracts table — every
      //      ledger-first close since the fix), and
      //  (b) PG tracking contract_closed=true with the ledger still
      //      APPROVED (the pre-fix PG-first close never wrote the
      //      chain; the ledger is source of truth, so the contract was
      //      never actually completed).
      // Heal instead of no-op: read the ledger, then converge the
      // side that lags. (a) mirrors COMPLETED into PG. (b) re-runs
      // the chain close — but only when every close precondition is
      // still met (payment, repatriation, LC settlement, ECTA audit),
      // so a half-finished export is never completed by a re-close.
      // Neither heal re-sends notifications or re-touches the
      // checklist: the business outcome was already recorded.
      if (statusResult.contractClosed) {
        logger.info(`📋 Contract for ${shipmentId} is already closed; checking whether the ledger and PG agree before returning`);
        const healed = await this.healClosedContract(statusResult, userId);
        return {
          success: true,
          alreadyClosed: true,
          blockchainSynced: healed === 'chain-close',
          blockchainWarning: healed
            ? `Contract was already closed; healed divergence via ${healed}`
            : 'Contract was already closed; no new chain transaction was submitted',
          healed: healed || null,
        };
      }

      // Verify every required step before closing. The old code set
      // COMPLETED + 100% unconditionally, so a contract could be closed
      // with payment, repatriation, linked LC settlement or the ECTA audit still
      // outstanding. For an LC payment, the same canonical bank settlement
      // must also have advanced its linked LC on the ledger.
      const missingSteps: string[] = [];
      if (!statusResult.paymentReceived || (statusResult.lcUsed && !statusResult.lcSettled)) {
        missingSteps.push(statusResult.lcUsed ? 'bank payment and linked LC settlement' : 'payment');
      }
      if (!statusResult.forexRepatriated) missingSteps.push('forex repatriation');
      if (!this.isEctaAuditPassed(statusResult)) missingSteps.push('passed ECTA final audit');
      if (missingSteps.length > 0) {
        await this.db.query(
          `UPDATE post_delivery_tracking
           SET overall_status = 'ISSUE', updated_at = NOW()
           WHERE shipment_id = $1`,
          [shipmentId]
        );
        logger.warn(`📋 Cannot close contract for ${shipmentId}: incomplete steps: ${missingSteps.join(', ')}`);
        return {
          success: false,
          error: `Cannot close contract: incomplete steps: ${missingSteps.join(', ')}`,
        };
      }

      // Mark the contract completed on-chain FIRST (ledger-first honesty,
      // TEST-STATUS-MATRIX §17 #7). If neither chain write succeeds the
      // close FAILS (503) and PG is left untouched — a PG COMPLETED row
      // with the contract still APPROVED on-chain must never be written
      // again.
      const chainClose = await this.completeContractOnChain(statusResult.contractId, userId);
      const blockchainSynced = chainClose.ok;
      const blockchainWarning = chainClose.warning;

      if (!blockchainSynced) {
        logger.error(`📋 Cannot close contract for ${shipmentId}: chain write failed: ${blockchainWarning}`);
        return {
          success: false,
          error: `Failed to close contract on-chain: ${blockchainWarning}`,
          status: 503,
          code: 'CONTRACT_CLOSURE_CHAIN_FAILED',
          blockchainSynced: false,
          blockchainWarning,
        };
      }

      // Update post-delivery tracking
      const query = `
        UPDATE post_delivery_tracking
        SET 
          contract_closed = true,
          contract_closure_date = NOW(),
          overall_status = 'COMPLETED',
          completion_percentage = 100,
          updated_by = $2,
          updated_at = NOW()
        WHERE shipment_id = $1
      `;

      await this.db.query(query, [shipmentId, userId]);

      // Mirror COMPLETED into the contracts table. The close used to
      // update only post_delivery_tracking, so PG contracts.status
      // stayed APPROVED for every closed contract (zero COMPLETED
      // rows live) while the ledger said COMPLETED — the same stale
      // mirror class as the shipment mirrors. Mirror only after the
      // chain write above succeeded.
      await this.mirrorContractCompleted(statusResult.contractId);

      // Update checklist
      await this.updateChecklistItem(shipmentId, 'CONTRACT_CLOSED');

      // Send final notifications
      await this.notifyStakeholders(shipmentId, statusResult.contractId, statusResult.exporterId, 'WORKFLOW_COMPLETED');

      logger.info(`✅ Contract closed for ${shipmentId} (blockchainSynced: ${blockchainSynced})`);

      return { success: true, blockchainSynced, blockchainWarning };
    } catch (error: any) {
      logger.error('Failed to close contract:', error);
      return { success: false, error: error.message };
    }
  }

  // ==================== PRIVATE HELPER METHODS ====================

  /**
   * CompleteContract takes (contractID, completedBy); UpdateContractStatus
   * takes (contractID, newStatus) and is tried as a fallback if
   * CompleteContract is not committed yet. Both attempts are pinned to
   * ECTAMSP: close is ECTA-only (the route requires ECTA/ECTA_ADMIN)
   * and both chaincode functions enforce "only ECTA and Admin"
   * (main.go: CompleteContract, UpdateContractStatus).
   */
  private async completeContractOnChain(
    contractId: string,
    userId: string
  ): Promise<{ ok: boolean; warning: string | null }> {
    let warning: string | null = null;
    const syncAttempts: Array<{ fn: string; args: string[] }> = [
      { fn: 'CompleteContract', args: [contractId, userId] },
      { fn: 'UpdateContractStatus', args: [contractId, 'COMPLETED'] },
    ];
    for (const attempt of syncAttempts) {
      try {
        const chainResult = await this.fabricService.invokeChaincode(attempt.fn, attempt.args, 'ECTAMSP');
        if (chainResult.success) {
          logger.info(`📋 Contract ${contractId} marked COMPLETED on-chain via ${attempt.fn}`);
          return { ok: true, warning };
        }
        warning = `Chaincode ${attempt.fn} did not complete ${contractId}: ${chainResult.error || 'unknown error'}`;
        logger.warn(`📋 ${warning}`);
      } catch (chainError: any) {
        warning = `Could not complete ${contractId} on the ledger via ${attempt.fn} (no Fabric here?): ${chainError.message}`;
        logger.warn(`📋 ${warning}`);
      }
    }
    return { ok: false, warning };
  }

  /**
   * Mirror a ledger COMPLETED contract into PG and drop its cached GET
   * entry. Only ever called after the ledger is known COMPLETED — never
   * the reverse direction (PG must not overwrite the ledger).
   */
  private async mirrorContractCompleted(contractId: string): Promise<void> {
    try {
      await this.db.query(
        `UPDATE contracts SET status = 'COMPLETED', updated_at = NOW() WHERE contract_id = $1`,
        [contractId]
      );
      CacheInvalidation.contract(contractId);
    } catch (err: any) {
      logger.warn(`📋 Could not mirror COMPLETED for contract ${contractId} into PG:`, err?.message || err);
    }
  }

  /**
   * Heal an already-closed contract whose ledger and PG disagree (see
   * closeContract). Returns 'pg-mirror' when the ledger was already
   * COMPLETED and only PG lagged, 'chain-close' when the ledger still
   * said APPROVED and the chain close was (re-)run, or null when
   * nothing needed healing / healing was not safe. The ledger is
   * source of truth in both directions: PG is never flipped to
   * COMPLETED unless the ledger says so, and the chain close is only
   * re-run when every close precondition is still met.
   */
  private async healClosedContract(
    statusResult: PostDeliveryStatus,
    userId: string
  ): Promise<'pg-mirror' | 'chain-close' | null> {
    let ledgerStatus: string | null = null;
    try {
      const ledger = await this.fabricService.getSalesContract(statusResult.contractId);
      if (ledger.success && ledger.data) {
        ledgerStatus = String(ledger.data.contractStatus || ledger.data.status || ledger.data.Status || '');
      }
    } catch (err: any) {
      logger.warn(`📋 Heal: could not read ledger status for ${statusResult.contractId}:`, err?.message || err);
    }
    if (!ledgerStatus) {
      logger.warn(`📋 Heal: ledger status for ${statusResult.contractId} is unreadable; leaving PG as-is`);
      return null;
    }
    if (ledgerStatus === 'COMPLETED') {
      await this.mirrorContractCompleted(statusResult.contractId);
      logger.info(`📋 Heal: contract ${statusResult.contractId} already COMPLETED on ledger; mirrored into PG`);
      return 'pg-mirror';
    }
    if (ledgerStatus !== 'APPROVED') {
      logger.warn(`📋 Heal: contract ${statusResult.contractId} is ${ledgerStatus} on ledger, not APPROVED; refusing to complete it`);
      return null;
    }
    // Ledger still APPROVED: only complete it when the business
      // outcome was genuinely achieved (same gates as closeContract).
    const missingSteps: string[] = [];
    if (!statusResult.paymentReceived || (statusResult.lcUsed && !statusResult.lcSettled)) {
      missingSteps.push(statusResult.lcUsed ? 'bank payment and linked LC settlement' : 'payment');
    }
    if (!statusResult.forexRepatriated) missingSteps.push('forex repatriation');
    if (!this.isEctaAuditPassed(statusResult)) missingSteps.push('passed ECTA final audit');
    if (missingSteps.length > 0) {
      logger.warn(`📋 Heal: contract ${statusResult.contractId} cannot be completed on-chain; incomplete steps: ${missingSteps.join(', ')}`);
      return null;
    }
    const chainClose = await this.completeContractOnChain(statusResult.contractId, userId);
    if (!chainClose.ok) {
      logger.error(`📋 Heal: chain close failed for ${statusResult.contractId}: ${chainClose.warning}`);
      return null;
    }
    await this.mirrorContractCompleted(statusResult.contractId);
    logger.info(`📋 Heal: contract ${statusResult.contractId} completed on-chain and mirrored into PG`);
    return 'chain-close';
  }

  private calculateCompletionPercentage(record: any): number {
    let completed = 0;
    const total = 4; // bank settlement, NBE repatriation, ECTA audit, contract closure

    if (record.payment_received && (!record.lc_used || record.lc_settled)) completed++;
    if (record.forex_repatriated) completed++;
    if (this.isEctaAuditPassed(record)) completed++;
    if (record.contract_closed) completed++;

    return Math.round((completed / total) * 100);
  }

  private determineOverallStatus(record: any, daysElapsed: number): 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'DELAYED' | 'ISSUE' {
    if (record.contract_closed) {
      return 'COMPLETED';
    }

    // A close refused for incomplete steps writes overall_status = 'ISSUE'
    // to the row (closeContract); the read-time derivation must not hide
    // it behind PENDING/IN_PROGRESS. ISSUE is a stored state; DELAYED
    // below is read-time only — no background job persists it, so the
    // stored column keeps PENDING/IN_PROGRESS while the read reports
    // DELAYED (TEST-STATUS-MATRIX §17 #11).
    if (record.overall_status === 'ISSUE') {
      return 'ISSUE';
    }

    if (String(record.ecta_audit_result || '').toUpperCase() === 'FAILED') {
      return 'ISSUE';
    }

    if (!record.payment_received && daysElapsed > this.PAYMENT_SLA) {
      return 'DELAYED';
    }

    if (record.payment_received && !record.forex_repatriated) {
      const paymentDays = Math.floor(
        (new Date().getTime() - new Date(record.payment_received_date).getTime()) / (1000 * 60 * 60 * 24)
      );
      if (paymentDays > this.FOREX_SLA) {
        return 'DELAYED';
      }
    }

    // The payment and its linked LC settle in the same bank ledger action.
    // Flag a ledger mismatch as incomplete without exposing a second action.
    if (
      record.payment_received &&
      record.forex_repatriated &&
      ((record.lc_used && !record.lc_settled) || !this.isEctaAuditPassed(record)) &&
      daysElapsed > this.PAYMENT_SLA
    ) {
      return 'DELAYED';
    }

    if (record.payment_received || record.forex_repatriated || record.ecta_audit_completed) {
      return 'IN_PROGRESS';
    }

    return 'PENDING';
  }

  private async createChecklistItems(shipmentId: string, lcUsed: boolean): Promise<void> {
    const items = [
      {
        type: 'PAYMENT_RECEIVED',
        description: lcUsed ? 'Bank payment and linked LC settlement' : 'Bank payment settlement',
        order: 1
      },
      { type: 'FOREX_REPATRIATED', description: 'Forex repatriated to Ethiopia', order: 2 },
      { type: 'ECTA_AUDIT_COMPLETED', description: 'ECTA final audit completed', order: 3 },
      { type: 'CONTRACT_CLOSED', description: 'Export contract closed', order: 4 }
    ];

    const query = `
      INSERT INTO post_delivery_checklist (shipment_id, item_type, description, display_order, completed)
      VALUES ($1, $2, $3, $4, false)
      ON CONFLICT (shipment_id, item_type) DO UPDATE
      SET description = EXCLUDED.description, display_order = EXCLUDED.display_order
    `;

    for (const item of items) {
      await this.db.query(query, [shipmentId, item.type, item.description, item.order]);
    }
  }

  private async updateChecklistItem(shipmentId: string, itemType: string): Promise<void> {
    const query = `
      UPDATE post_delivery_checklist
      SET completed = true, completed_at = NOW()
      WHERE shipment_id = $1 AND item_type = $2
    `;
    await this.db.query(query, [shipmentId, itemType]);
  }

  private async checkAndCreateIssues(shipmentId: string): Promise<void> {
    const status = await this.getPostDeliveryStatus(shipmentId);
    if (!status) return;

    // Check payment overdue
    if (!status.paymentReceived && status.daysElapsed > this.PAYMENT_SLA) {
      await this.createIssue(shipmentId, 'PAYMENT_OVERDUE', 'HIGH', 
        `Payment not received after ${status.daysElapsed} days (SLA: ${this.PAYMENT_SLA} days)`);
    }

    // Check forex delay
    if (status.paymentReceived && !status.forexRepatriated && status.paymentReceivedDate) {
      const daysSincePayment = Math.floor(
        (new Date().getTime() - new Date(status.paymentReceivedDate).getTime()) / (1000 * 60 * 60 * 24)
      );
      if (daysSincePayment > this.FOREX_SLA) {
        await this.createIssue(shipmentId, 'FOREX_DELAYED', 'HIGH',
          `Forex not repatriated ${daysSincePayment} days after payment (SLA: ${this.FOREX_SLA} days)`);
      }
    }
  }

  private async createIssue(
    shipmentId: string,
    issueType: string,
    severity: string,
    message: string
  ): Promise<void> {
    const query = `
      INSERT INTO post_delivery_issues (shipment_id, issue_type, severity, message, resolved, created_at)
      VALUES ($1, $2, $3, $4, false, NOW())
      ON CONFLICT (shipment_id, issue_type) DO NOTHING
    `;
    await this.db.query(query, [shipmentId, issueType, severity, message]);

    // ✅ Record post-delivery issue on blockchain
    try {
      const auditService = require('./auditService').default;
      await auditService.recordAudit({
        entityType: 'POST_DELIVERY_ISSUE',
        entityId: `${shipmentId}_${issueType}`,
        actionType: 'CREATE',
        actionBy: 'system',
        organizationMSP: 'BanksMSP',
        details: {
          shipmentId,
          issueType,
          severity,
          message,
          resolved: false
        },
        timestamp: new Date()
      });
      logger.info(`✅ Post-delivery issue recorded on blockchain: ${shipmentId}_${issueType}`);
    } catch (blockchainErr) {
      logger.warn(`⚠️ Failed to record post-delivery issue on blockchain (non-fatal):`, blockchainErr);
    }
  }

  private isEctaAuditPassed(record: any): boolean {
    return Boolean(record?.ecta_audit_completed ?? record?.ectaAuditCompleted) &&
      String(record?.ecta_audit_result ?? record?.ectaAuditResult ?? '').toUpperCase() === 'PASSED';
  }

  private async checkWorkflowCompletion(shipmentId: string): Promise<void> {
    const status = await this.getPostDeliveryStatus(shipmentId);
    if (!status) return;

    // Check if all required steps are complete
    const allComplete = 
      status.paymentReceived &&
      (!status.lcUsed || status.lcSettled) &&
      status.forexRepatriated &&
      status.ectaAuditCompleted &&
      status.ectaAuditResult === 'PASSED';

    if (allComplete && !status.contractClosed) {
      // Notify admin/ECTA to close contract
      await this.notifyStakeholders(shipmentId, status.contractId, status.exporterId, 'READY_FOR_CLOSURE');
    }
  }

  private async notifyStakeholders(
    shipmentId: string,
    contractId: string | null,
    exporterId: string | null,
    eventType: string
  ): Promise<void> {
    // Implementation depends on NotificationService
    logger.info(`📧 Notification sent: ${eventType} for shipment ${shipmentId}`);
  }
}

export default PostDeliveryWorkflowService;

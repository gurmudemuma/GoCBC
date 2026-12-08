import { FabricService } from './fabricService';
import { DatabaseService } from './databaseService';

export interface ForexRepatriationSyncInput {
  forexId: string;
  repatriationId: string;
  repatriationAmount: number;
  bankReference?: string;
  bankCertificate?: string;
}

export interface ForexRepatriationSyncResult {
  synced: boolean;
  repatriationId?: string;
  txId?: string;
  initiateTxId?: string;
  recordTxId?: string;
  warning?: string;
}

function fail(warning: string): ForexRepatriationSyncResult {
  return { synced: false, warning };
}

export async function syncForexRepatriationToChain(
  fabricService: Pick<FabricService, 'evaluateTransaction' | 'invokeChaincode'>,
  db: Pick<DatabaseService, 'get'>,
  allocation: Record<string, any>,
  input: ForexRepatriationSyncInput,
): Promise<ForexRepatriationSyncResult> {
  const query = async (functionName: string, ...args: string[]) => {
    const result = await fabricService.evaluateTransaction(functionName, ...args);
    if (!result.success) {
      throw new Error(result.error || `${functionName} query failed`);
    }
    return result.data;
  };

  try {
    const contractId: string | undefined = allocation.contract_id;
    const exporterId: string | undefined = allocation.exporter_id;
    const shipmentId: string | undefined = allocation.shipment_id;
    if (!contractId || !exporterId || !shipmentId) {
      return fail('Allocation has no linked contract, exporter or shipment; bank ledger sync was skipped');
    }

    const payment = await db.get(
      `SELECT payment_id, amount, currency FROM payments
       WHERE shipment_id = $1 OR lc_number = $2
       ORDER BY created_at DESC LIMIT 1`,
      [shipmentId, allocation.lc_number || null],
    );
    if (!payment?.payment_id) {
      return fail('No payment found for this shipment/LC; bank ledger sync was skipped');
    }
    const currency = String(allocation.currency || payment.currency || 'USD').toUpperCase();

    let ledgerPayment: any;
    try {
      ledgerPayment = await query('ReadPayment', payment.payment_id);
    } catch (error: any) {
      return fail(`Ledger payment ${payment.payment_id} could not be read (${error.message}); bank ledger sync was skipped`);
    }
    if (!ledgerPayment) return fail(`Ledger payment ${payment.payment_id} does not exist; bank ledger sync was skipped`);
    if (!['SETTLED', 'CONFIRMED'].includes(String(ledgerPayment.status).toUpperCase())) {
      return fail(`Ledger payment ${payment.payment_id} is ${ledgerPayment.status}, not settled; bank ledger sync was skipped`);
    }
    if (ledgerPayment.contractId !== contractId || ledgerPayment.exporterId !== exporterId ||
        String(ledgerPayment.currency || '').toUpperCase() !== currency) {
      return fail('Ledger payment does not match this allocation (contract/exporter/currency); bank ledger sync was skipped');
    }

    const exportAmount = Number(allocation.allocated_amount ?? allocation.amount_usd ?? allocation.amount ?? input.repatriationAmount);
    const amount = Number(input.repatriationAmount);
    if (!Number.isFinite(exportAmount) || exportAmount <= 0 || !Number.isFinite(amount) || amount <= 0) {
      return fail('Allocation or repatriation amount is invalid; bank ledger sync was skipped');
    }

    let repatriationId = '';
    try {
      const existing = await query('QueryRepatriationsByPayment', payment.payment_id);
      const records = Array.isArray(existing) ? existing : existing ? [existing] : [];
      if (records.length > 0) {
        repatriationId = String(records[0].repatriationId || records[0].repatriationID || '');
        if (!repatriationId) {
          return fail(`Ledger returned an existing repatriation for payment ${payment.payment_id} without an ID; manual reconciliation is required`);
        }
      }
    } catch (error: any) {
      return fail(`Existing ledger repatriations for payment ${payment.payment_id} could not be checked (${error.message}); bank ledger sync was skipped`);
    }

    let initiateTxId: string | undefined;
    if (!repatriationId) {
      let shipmentDate = '';
      try {
        const shipment = await query('ReadShipment', shipmentId);
        shipmentDate = String(shipment?.departureFromAddis || shipment?.billOfLadingDate || '').slice(0, 10);
      } catch (error: any) {
        return fail(`Ledger shipment ${shipmentId} could not be read (${error.message}); bank ledger sync was skipped`);
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(shipmentDate)) {
        return fail('Ledger shipment has no departure or bill-of-lading date; bank ledger sync was skipped');
      }

      const initiate = await fabricService.invokeChaincode('InitiateRepatriation', [
        input.repatriationId,
        payment.payment_id,
        contractId,
        shipmentId,
        exporterId,
        String(exportAmount),
        currency,
        String(allocation.fcy_account_number || ''),
        String(allocation.fcy_bank || ''),
        String(allocation.fcy_bank_bic || ''),
        shipmentDate,
      ]);
      if (!initiate?.success) {
        return fail(`InitiateRepatriation was rejected on-chain: ${initiate?.error || 'unknown error'}`);
      }
      initiateTxId = initiate.txId;
      repatriationId = input.repatriationId;
    }

    let repatriation: any;
    try {
      repatriation = await query('ReadRepatriation', repatriationId);
    } catch (error: any) {
      return { synced: false, repatriationId, initiateTxId, warning: `Ledger repatriation ${repatriationId} could not be read (${error.message}); recording can be retried` };
    }
    if (!repatriation) {
      return { synced: false, repatriationId, initiateTxId, warning: `Ledger repatriation ${repatriationId} was not found after initiation` };
    }

    const retentionPercentage = Number(repatriation.retentionPercentage);
    if (!Number.isFinite(retentionPercentage) || retentionPercentage < 0 || retentionPercentage > 100) {
      return { synced: false, repatriationId, initiateTxId, warning: 'Ledger repatriation has no valid retention percentage; recording was skipped' };
    }
    const repatriatedAmount = +(amount * retentionPercentage / 100).toFixed(2);
    const convertedAmount = +(amount - repatriatedAmount).toFixed(2);
    const remainingRetention = Number(repatriation.requiredRetention) - Number(repatriation.repatriatedAmount);
    const remainingConversion = Number(repatriation.requiredConversion) - Number(repatriation.convertedAmount);
    if (!Number.isFinite(remainingRetention) || !Number.isFinite(remainingConversion) ||
        repatriatedAmount > remainingRetention + 0.0001 || convertedAmount > remainingConversion + 0.0001) {
      return {
        synced: false,
        repatriationId,
        warning: 'Requested amount exceeds the remaining ledger retention or conversion requirement; submit a smaller amount',
      };
    }

    const existingEntry = (repatriation.repatriationEntries || []).find((entry: any) =>
      entry.swiftReference === String(input.bankReference || '') &&
      entry.bankCertificate === String(input.bankCertificate || ''),
    );
    if (existingEntry) {
      const amountsMatch =
        Math.abs(Number(existingEntry.repatriatedAmount) - repatriatedAmount) < 0.01 &&
        Math.abs(Number(existingEntry.convertedAmount) - convertedAmount) < 0.01;
      if (!amountsMatch) {
        return { synced: false, repatriationId, warning: 'The ledger already contains this bank evidence with different amounts; manual reconciliation is required' };
      }
      return { synced: true, repatriationId, initiateTxId };
    }

    let rate: number;
    try {
      const liveRate = await query('GetCurrentExchangeRate', currency);
      rate = Number(liveRate?.midRate ?? liveRate?.sellingRate ?? liveRate?.buyingRate);
    } catch (error: any) {
      return {
        synced: false,
        repatriationId,
        initiateTxId,
        warning: `The active ledger exchange rate could not be read (${error.message}); repatriation recording can be retried`,
      };
    }
    if (!Number.isFinite(rate) || rate <= 0) {
      return { synced: false, repatriationId, initiateTxId, warning: 'The ledger returned no usable exchange rate; repatriation recording can be retried' };
    }

    const record = await fabricService.invokeChaincode('RecordRepatriation', [
      repatriationId,
      String(repatriatedAmount),
      String(convertedAmount),
      String(rate),
      String(input.bankReference || ''),
      String(input.bankCertificate || ''),
    ]);
    if (!record?.success) {
      return {
        synced: false,
        repatriationId,
        initiateTxId,
        warning: `RecordRepatriation was rejected on-chain: ${record?.error || 'unknown error'}`,
      };
    }
    const recordTxId = record.txId;
    return { synced: true, repatriationId, txId: recordTxId, initiateTxId, recordTxId };
  } catch (error: any) {
    return fail(`Bank ledger sync failed: ${error.message}`);
  }
}

type LedgerReader = {
  queryChaincode: (functionName: string, args: string[]) => Promise<any>;
};

type DatabaseWriter = {
  run: (query: string, params?: any[]) => Promise<any>;
};

type Logger = {
  warn: (...args: any[]) => void;
  info?: (...args: any[]) => void;
};

/**
 * Mirror linked LC and forex statuses into PostgreSQL after a payment action.
 * Fabric remains authoritative; each status comes from a ledger read, and
 * mirror failures must not undo an already committed transaction.
 */
export async function mirrorLinkedPaymentWorkflowState(
  paymentID: string,
  paymentData: any | undefined,
  fabricService: LedgerReader,
  database: DatabaseWriter,
  logger: Logger,
): Promise<void> {
  if (!paymentData) {
    try {
      const paymentRead = await fabricService.queryChaincode('ReadPayment', [paymentID]);
      paymentData = paymentRead?.success ? paymentRead.data : null;
    } catch (error: any) {
      logger.warn(`[PAYMENT] Could not read payment ${paymentID} to mirror its linked workflow state:`, error);
      return;
    }
  }
  const lcID = String(paymentData?.lcId || paymentData?.LCID || paymentData?.lcID || '').trim();
  if (!lcID) return;

  let lcRead: any = null;
  try {
    lcRead = await fabricService.queryChaincode('ReadLC', [lcID]);
  } catch (error: any) {
    logger.warn(`[PAYMENT] Could not read linked LC ${lcID} to mirror payment ${paymentID}:`, error);
  }
  const lc = lcRead?.success ? lcRead.data : null;
  const lcStatus = String(lc?.status || lc?.Status || '').toUpperCase();
  const shipmentID = String(paymentData?.shipmentId || paymentData?.ShipmentID || paymentData?.shipmentID || '').trim();
  if (lcStatus) {
    try {
      await database.run(
        `UPDATE letters_of_credit
            SET status = $1,
                shipment_id = CASE
                  WHEN $2 <> '' AND (shipment_id IS NULL OR BTRIM(shipment_id) = '') THEN $2
                  ELSE shipment_id
                END,
                updated_at = NOW()
          WHERE lc_id = $3
            AND ($2 = '' OR shipment_id IS NULL OR BTRIM(shipment_id) = '' OR shipment_id = $2)`,
        [lcStatus, shipmentID, lcID],
      );
    } catch (error: any) {
      logger.warn(`[PAYMENT] Could not mirror LC ${lcID} status ${lcStatus} and shipment link to PostgreSQL:`, error);
    }
  }

  let forexRead: any = null;
  try {
    forexRead = await fabricService.queryChaincode('ReadForex', [`FOREX_${lcID}_REQUEST`]);
  } catch (error: any) {
    logger.warn(`[PAYMENT] Could not read linked forex for LC ${lcID} to mirror payment ${paymentID}:`, error);
  }
  const forex = forexRead?.success ? forexRead.data : null;
  const forexStatus = String(forex?.status || forex?.Status || '').toUpperCase();
  if (forexStatus === 'UTILIZED') {
    const forexID = String(forex?.forexId || forex?.ForexID || `FOREX_${lcID}_REQUEST`).trim();
    const utilizationDate = forex?.utilizationDate || forex?.UtilizationDate || null;
    try {
      await database.run(
        `UPDATE forex_allocations
            SET status = 'UTILIZED',
                utilization_date = COALESCE($2, utilization_date),
                updated_at = NOW()
          WHERE forex_id = $1 OR allocation_id = $1`,
        [forexID, utilizationDate],
      );
    } catch (error: any) {
      logger.warn(`[PAYMENT] Could not mirror utilized forex ${forexID} for payment ${paymentID}:`, error);
    }
  }
}

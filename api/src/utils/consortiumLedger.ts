import { Response } from 'express';

/** Consortium deployments must treat Hyperledger Fabric as authoritative. */
export function consortiumLedgerRequired(): boolean {
  return process.env.FABRIC_REQUIRED === 'true' || process.env.FABRIC_REQUIRED === '1';
}

export function consortiumLedgerEnabled(): boolean {
  return process.env.FABRIC_ENABLED !== 'false';
}

export type ChainInvokeResult = {
  success?: boolean;
  error?: string;
  txId?: string;
  transactionId?: string;
};

export function chainTxId(result?: ChainInvokeResult | null): string | undefined {
  if (!result) return undefined;
  return result.txId || result.transactionId;
}

export function respondConsortiumLedgerFailure(
  res: Response,
  message: string,
  code = 'CONSORTIUM_LEDGER_REQUIRED',
  status = 503
): void {
  res.status(status).json({
    success: false,
    error: { code, message },
    timestamp: new Date().toISOString(),
  });
}

/** Fail closed when a workflow step did not commit on the consortium ledger. */
export function assertConsortiumChainSuccess(
  res: Response,
  result: ChainInvokeResult | null | undefined,
  operationLabel: string
): result is ChainInvokeResult & { success: true } {
  if (!consortiumLedgerEnabled()) {
    respondConsortiumLedgerFailure(
      res,
      'Workflow steps require Fabric. Enable FABRIC_ENABLED or start the consortium network.'
    );
    return false;
  }
  if (result?.success) {
    return true;
  }
  const detail = result?.error ? `: ${result.error}` : '';
  respondConsortiumLedgerFailure(
    res,
    `${operationLabel} must be recorded on the consortium ledger${detail}`,
    'LEDGER_WRITE_FAILED'
  );
  return false;
}
type LedgerQueryResult = {
  success: boolean;
  data?: unknown;
  error?: string;
};

type LedgerQueryClient = {
  queryChaincode: (functionName: string, args: string[]) => Promise<LedgerQueryResult>;
};

export type PaymentSwiftSettlementGuard =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string };

const asRecordArray = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.filter((item): item is Record<string, any> => Boolean(item) && typeof item === 'object') : [];

const field = (record: Record<string, any>, ...names: string[]): any => {
  for (const name of names) {
    if (record[name] !== undefined && record[name] !== null) return record[name];
  }
  return undefined;
};

const normalized = (value: unknown): string => String(value ?? '').trim().toUpperCase();

/**
 * A bank may settle a payment only against its own matching MT103. This shared
 * gate is used by both bank settlement routes and post-delivery settlement so
 * a secondary workflow cannot bypass a decision made in the SWIFT tab.
 */
export async function guardPaymentSwiftSettlement(
  fabricService: LedgerQueryClient,
  paymentID: string,
  swiftReference: string,
  paymentStatus: string,
  payment: Record<string, any>,
): Promise<PaymentSwiftSettlementGuard> {
  const requestedReference = normalized(swiftReference);
  if (!requestedReference) {
    return { ok: false, status: 400, code: 'SWIFT_REFERENCE_REQUIRED', message: 'A SWIFT reference is required to settle this payment.' };
  }

  const [byReference, byPayment] = await Promise.all([
    fabricService.queryChaincode('QuerySWIFTMessagesByReference', [swiftReference.trim()]),
    fabricService.queryChaincode('QuerySWIFTMessagesByPayment', [paymentID]),
  ]);
  if (!byReference.success || !byPayment.success) {
    const queryError = !byReference.success ? byReference.error : byPayment.error;
    return {
      ok: false,
      status: 503,
      code: 'SWIFT_LOOKUP_FAILED',
      message: `Could not verify SWIFT reference ${swiftReference} against the ledger: ${queryError || 'query failed'}`,
    };
  }

  const referenceMessages = asRecordArray(byReference.data).filter((message) =>
    normalized(field(message, 'swiftReference', 'SWIFTReference')) === requestedReference
  );
  const paymentMessages = asRecordArray(byPayment.data).filter((message) =>
    normalized(field(message, 'linkedPaymentId', 'LinkedPaymentID', 'linkedPaymentID')) === normalized(paymentID)
  );

  const referenceMessageForAnotherPayment = referenceMessages.find((message) =>
    normalized(field(message, 'linkedPaymentId', 'LinkedPaymentID', 'linkedPaymentID')) !== normalized(paymentID)
  );
  if (referenceMessageForAnotherPayment) {
    const otherPayment = field(referenceMessageForAnotherPayment, 'linkedPaymentId', 'LinkedPaymentID', 'linkedPaymentID') || 'no payment';
    return {
      ok: false,
      status: 409,
      code: 'SWIFT_PAYMENT_MISMATCH',
      message: `SWIFT reference ${swiftReference} is linked to ${otherPayment}, not payment ${paymentID}.`,
    };
  }

  const requestedMT103 = paymentMessages.filter((message) =>
    normalized(field(message, 'swiftReference', 'SWIFTReference')) === requestedReference &&
    normalized(field(message, 'messageType', 'MessageType')) === 'MT103'
  );
  const requestedLCID = normalized(field(payment, 'lcId', 'LCID', 'lcID'));
  const matchingMessage = requestedMT103.find((message) => {
    const linkedLCID = normalized(field(message, 'linkedLcId', 'LinkedLCID', 'linkedLCID'));
    return !requestedLCID || linkedLCID === requestedLCID;
  });

  if (paymentMessages.length > 0) {
    if (!matchingMessage) {
      return {
        ok: false,
        status: 409,
        code: 'SWIFT_MESSAGE_MISMATCH',
        message: `Payment ${paymentID} has linked SWIFT messages, but none is an MT103 for reference ${swiftReference}${requestedLCID ? ` linked to LC ${requestedLCID}` : ''}.`,
      };
    }

    const messageStatus = normalized(field(matchingMessage, 'status', 'Status'));
    if (messageStatus === 'REJECTED') {
      const messageID = field(matchingMessage, 'messageId', 'MessageID', 'messageID') || swiftReference;
      const reason = field(matchingMessage, 'rejectionReason', 'RejectionReason');
      return {
        ok: false,
        status: 400,
        code: 'SWIFT_MESSAGE_REJECTED',
        message: `Cannot settle payment: MT103 ${messageID} is REJECTED${reason ? `: ${reason}` : ''}`,
      };
    }
    if (messageStatus !== 'SETTLED') {
      return {
        ok: false,
        status: 409,
        code: 'SWIFT_NOT_SETTLED',
        message: `MT103 ${field(matchingMessage, 'messageId', 'MessageID', 'messageID') || ''} must reach SETTLED before payment ${paymentID} can settle. Current SWIFT status: ${messageStatus || 'unknown'}.`,
      };
    }

    const messageAmount = Number(field(matchingMessage, 'amount', 'Amount'));
    const paymentAmount = Number(field(payment, 'amount', 'Amount'));
    const messageCurrency = normalized(field(matchingMessage, 'currency', 'Currency'));
    const paymentCurrency = normalized(field(payment, 'currency', 'Currency'));
    if ((Number.isFinite(paymentAmount) && Math.abs(messageAmount - paymentAmount) > 0.01) ||
      (paymentCurrency && messageCurrency !== paymentCurrency)) {
      return {
        ok: false,
        status: 409,
        code: 'SWIFT_TERMS_MISMATCH',
        message: `Settled MT103 amount or currency does not match payment ${paymentID}.`,
      };
    }
    return { ok: true };
  }

  if (referenceMessages.length > 0) {
    return {
      ok: false,
      status: 409,
      code: 'SWIFT_MESSAGE_NOT_LINKED',
      message: `SWIFT reference ${swiftReference} exists, but it is not linked to payment ${paymentID}.`,
    };
  }

  const storedSwift = field(payment, 'swiftDetails', 'SWIFTDetails') || {};
  const storedReference = normalized(field(storedSwift, 'swiftReference', 'SWIFTReference'));
  const storedStatus = normalized(field(storedSwift, 'status', 'Status'));
  const lcID = field(payment, 'lcId', 'LCID', 'lcID');
  if (
    normalized(paymentStatus) === 'SWIFT_RECEIVED' &&
    storedReference === requestedReference &&
    (storedStatus === 'RECEIVED' || storedStatus === 'SETTLED')
  ) {
    // Backward compatibility for legacy payment records that predate the
    // separate SWIFT message ledger. New LC payments must use a linked MT103.
    if (lcID) {
      return {
        ok: false,
        status: 409,
        code: 'SWIFT_MESSAGE_NOT_FOUND',
        message: `LC-backed payment ${paymentID} requires its linked MT103 to reach SETTLED before settlement.`,
      };
    }
    return { ok: true };
  }

  return {
    ok: false,
    status: 409,
    code: 'SWIFT_MESSAGE_NOT_FOUND',
    message: `No settled MT103 for reference ${swiftReference} is linked to payment ${paymentID}.`,
  };
}

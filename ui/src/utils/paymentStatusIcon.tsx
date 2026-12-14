import { ReactElement } from 'react';
import { Cancel, CheckCircle, Schedule } from '@mui/icons-material';

export function getPaymentStatusIcon(status: string): ReactElement | undefined {
  switch (status.toUpperCase()) {
    case 'PAID':
    case 'VERIFIED':
      return <CheckCircle fontSize="small" />;
    case 'REJECTED':
    case 'FAILED':
    case 'DECLINED':
    case 'EXPIRED':
    case 'CANCELLED':
      return <Cancel fontSize="small" />;
    case 'PENDING':
    case 'PENDING_PAYMENT':
    case 'PAYMENT_SUBMITTED':
    case 'PROCESSING':
      return <Schedule fontSize="small" />;
    default:
      return undefined;
  }
}

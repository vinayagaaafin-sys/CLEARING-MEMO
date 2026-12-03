import * as XLSX from 'xlsx';
import { SystemAuditAction, SystemAuditLogEntry } from '../types/treasury';

export const AUDIT_ACTION_LABELS: Record<SystemAuditAction, string> = {
  BATCH_CREATED: 'Batch Created',
  BATCH_EDITED: 'Batch Edited',
  BATCH_LOCKED: 'Batch Locked',
  BATCH_UNLOCKED: 'Batch Unlocked (Bypass)',
  BATCH_STATUS_CHANGED: 'Batch Status Changed',
  CHEQUE_ADDED: 'Cheque Added',
  CHEQUE_EDITED: 'Cheque Edited',
  CHEQUE_DELETED: 'Cheque Deleted',
  CHEQUE_STATUS_CHANGED: 'Cheque Status Changed',
  BANK_STATEMENT_UPLOADED: 'Bank Statement Uploaded',
  RETURN_ACK_GENERATED: 'Return Acknowledgement Generated',
  RECOVERY_UPDATED: 'Recovery / Collection Updated',
  BOUNCE_SETTLED_VIA_NETBANKING: 'Bounce Settled via Net Banking / Cash',
  CHEQUE_REDEPOSITED: 'Cheque Re-Deposited',
  FIRST_DUE_BOUNCE_FLAGGED: '1st-Due Bounce Risk Auto-Flagged',
  FIRST_DUE_FLAG_CLEARED: '1st-Due Bounce Risk Cleared',
  DOCUMENT_UPLOADED: 'Customer Document Uploaded',
  DOCUMENT_DELETED: 'Customer Document Deleted',
  DOCUMENT_SHARED: 'Document Shared via WhatsApp',
  NOC_LETTER_GENERATED: 'NOC Letter Generated',
  DD_CANCELLATION_GENERATED: 'DD Cancellation Letter Generated',
  SCHEDULE_CREATED: 'Cheque Schedule Created',
  SCHEDULE_UPDATED: 'Cheque Schedule Updated',
  SCHEDULE_DELETED: 'Cheque Schedule Deleted',
  SCHEDULED_CHEQUES_SENT_TO_CLEARING: 'Scheduled Cheques Sent to Clearing',
  PDC_DEFERRED: 'PDC Due Date Deferred',
  PDC_HOLD_NETBANKING: 'PDC Held for Net Banking',
  PDC_HOLD_RELEASED: 'PDC Hold Released to Clearing',
  PDC_SETTLED_ON_HOLD: 'Held PDC Settled via UTR & Leaf Closed',
  BANK_HOLIDAY_UPDATED: 'Bank Holiday Calendar Updated',
  DAY_BOOK_POSTED: 'Day Book Entry Posted',
  PDF_EXPORTED: 'PDF / Print Report Exported',
  EOD_REPORT_CLOSED: 'EOD Report Closed & Locked',
};

export const ALL_AUDIT_ACTIONS: SystemAuditAction[] = [
  'BATCH_CREATED',
  'BATCH_EDITED',
  'BATCH_LOCKED',
  'BATCH_UNLOCKED',
  'BATCH_STATUS_CHANGED',
  'CHEQUE_ADDED',
  'CHEQUE_EDITED',
  'CHEQUE_DELETED',
  'CHEQUE_STATUS_CHANGED',
  'BANK_STATEMENT_UPLOADED',
  'RETURN_ACK_GENERATED',
  'RECOVERY_UPDATED',
  'BOUNCE_SETTLED_VIA_NETBANKING',
  'CHEQUE_REDEPOSITED',
  'FIRST_DUE_BOUNCE_FLAGGED',
  'FIRST_DUE_FLAG_CLEARED',
  'DOCUMENT_UPLOADED',
  'DOCUMENT_DELETED',
  'DOCUMENT_SHARED',
  'NOC_LETTER_GENERATED',
  'DD_CANCELLATION_GENERATED',
  'SCHEDULE_CREATED',
  'SCHEDULE_UPDATED',
  'SCHEDULE_DELETED',
  'SCHEDULED_CHEQUES_SENT_TO_CLEARING',
  'PDC_DEFERRED',
  'PDC_HOLD_NETBANKING',
  'PDC_HOLD_RELEASED',
  'PDC_SETTLED_ON_HOLD',
  'BANK_HOLIDAY_UPDATED',
  'DAY_BOOK_POSTED',
  'PDF_EXPORTED',
  'EOD_REPORT_CLOSED',
];

export function formatAuditTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function exportAuditLogsToExcel(logs: SystemAuditLogEntry[]): string {
  const rows = logs.map((entry, idx) => ({
    'S.No': idx + 1,
    'Date & Time': formatAuditTimestamp(entry.timestamp),
    Company: entry.companyName,
    'Batch Ref': entry.batchRef || '—',
    'Cheque No': entry.chequeNumber || '—',
    'Action Type': AUDIT_ACTION_LABELS[entry.actionType] || entry.actionType,
    'Performed By': entry.actor,
    'Previous Value': entry.oldValue || '—',
    'New Value': entry.newValue || '—',
    Description: entry.description,
  }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(
    rows.length > 0 ? rows : [{ Note: 'No audit log entries matched filters.' }]
  );
  ws['!cols'] = [
    { wch: 6 },
    { wch: 24 },
    { wch: 36 },
    { wch: 24 },
    { wch: 12 },
    { wch: 28 },
    { wch: 30 },
    { wch: 22 },
    { wch: 22 },
    { wch: 56 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'System Audit Log');

  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = `ClearLedger_Audit_Log_${dateTag}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

import React, { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  FileSpreadsheet,
  Landmark,
  Lock,
  Printer,
  RotateCcw,
  Search,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import {
  ChequeEntry,
  CompanyWorkspace,
  EodBankSnapshot,
  EodClosureRecord,
  SystemAuditLogEntry,
  UserRole,
} from '../types/treasury';
import { countWorkingDaysBetween, daysDiffIso } from '../utils/bankHolidays';
import { getCustomerKey } from '../utils/customerHelpers';
import { formatIndianDate, formatINR } from '../utils/indianCurrency';
import {
  EodAlertSummaryItem,
  EodUnifiedTxRow,
  generateEodReportPDF,
} from '../utils/pdfEodReportGenerator';
import { IncludeChequeNumberToggle } from './IncludeChequeNumberToggle';

interface EodReportViewProps {
  company: CompanyWorkspace;
  currentUserRole: UserRole;
  currentActorName: string;
  auditLogs: SystemAuditLogEntry[];
  onQuickCollectMemo: (companyId: string, cheque: ChequeEntry) => void;
  onOpenRecoveryModal?: (companyId: string, cheque: ChequeEntry) => void;
  onCloseAndLockEod: (payload: {
    eodDate: string;
    dateFrom: string;
    dateTo: string;
    remarks: string;
    filteredTransactionCount: number;
    filteredTotalAmount: number;
    bankSnapshots: EodBankSnapshot[];
  }) => void;
  onLogPdfExport: (details: {
    documentType: string;
    exportChannel: 'PDF_DOWNLOADED' | 'PRINTED';
    includeChequeNumber: boolean;
    filename?: string;
    itemCount?: number;
  }) => void;
}

type EodFilterTabId =
  | 'PASS'
  | 'RETURN'
  | 'BOUNCE_RECOVERY'
  | 'DEPOSITED_PENDING';

const TX_TYPE_FILTERS: {
  id: EodFilterTabId;
  label: string;
}[] = [
  { id: 'PASS', label: 'PASS (Cleared)' },
  { id: 'RETURN', label: 'RETURN (Bounced)' },
  { id: 'BOUNCE_RECOVERY', label: 'BOUNCE RECOVERY' },
  { id: 'DEPOSITED_PENDING', label: 'DEPOSITED / PENDING' },
];

const CHEQUE_ONLY_DAYBOOK_SOURCES = new Set<string>([
  'CLEARED_CHEQUE',
  'RETURNED_CHEQUE',
  'RETURN_CHARGE',
  'BOUNCE_RECOVERY_NETBANKING',
  'BOUNCE_RECOVERY_CASH',
  'BOUNCE_PENALTY_RECOVERY',
  'PDC_HOLD_NETBANKING',
]);

function isChequeLinkedDayBookEntry(e: {
  source: string;
  linkedChequeId?: string;
  linkedChequeNumber?: string;
}): boolean {
  if (e.source === 'BANK_STATEMENT' || e.source === 'MANUAL') {
    return Boolean(e.linkedChequeId || e.linkedChequeNumber);
  }
  return CHEQUE_ONLY_DAYBOOK_SOURCES.has(e.source);
}

function getTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function inDateRange(isoDate: string | undefined, from: string, to: string): boolean {
  if (!isoDate) return false;
  const day = isoDate.slice(0, 10);
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

export function EodReportView({
  company,
  currentUserRole,
  currentActorName,
  auditLogs,
  onQuickCollectMemo,
  onOpenRecoveryModal,
  onCloseAndLockEod,
  onLogPdfExport,
}: EodReportViewProps) {
  const todayIso = useMemo(() => getTodayIso(), []);

  // Top Filter Bar states (Default = Today)
  const [dateFrom, setDateFrom] = useState<string>(todayIso);
  const [dateTo, setDateTo] = useState<string>(todayIso);
  const [selectedTypes, setSelectedTypes] = useState<EodFilterTabId[]>([]); // empty = ALL CHQ
  const [bankFilterId, setBankFilterId] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [includeChequeNumber, setIncludeChequeNumber] = useState<boolean>(true);

  // Action feedback & EOD Lock UI state
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [showLockConfirm, setShowLockConfirm] = useState<boolean>(false);
  const [lockRemarks, setLockRemarks] = useState<string>('');

  const batchMap = useMemo(
    () => new Map(company.batches.map((b) => [b.id, b])),
    [company.batches]
  );
  const bankMap = useMemo(
    () => new Map(company.bankAccounts.map((b) => [b.id, b])),
    [company.bankAccounts]
  );

  const effectiveFrom = dateFrom || todayIso;
  const effectiveTo = dateTo && dateTo >= effectiveFrom ? dateTo : effectiveFrom;

  const getBankLabel = (bankId?: string): string => {
    if (!bankId) return 'Primary Bank';
    if (bankId === 'CASH') return 'Cash Book';
    return bankMap.get(bankId)?.bankName || 'Company Bank';
  };

  // =========================================================================
  // SECTION 1: BANK-ACCOUNT-WISE DAILY CHEQUE SUMMARY (CHEQUE-ONLY)
  // =========================================================================
  const allBankSnapshots: EodBankSnapshot[] = useMemo(() => {
    const snapshots: EodBankSnapshot[] = [];
    const dayBookEntries = company.dayBookEntries || [];

    // Pre-collect DayBook & Schedule IDs already accounted for by cheque recoveryPayments
    const recoveryLinkedDbIds = new Set<string>();
    const recoveryScheduleItemIds = new Set<string>();
    for (const chq of company.cheques) {
      for (const p of chq.recoveryPayments || []) {
        if (p.mode === 'Replacement Cheque') continue;
        if (!inDateRange(p.paymentDate, effectiveFrom, effectiveTo)) continue;
        if (p.dayBookPrincipalId) recoveryLinkedDbIds.add(p.dayBookPrincipalId);
        if (p.dayBookPenaltyId) recoveryLinkedDbIds.add(p.dayBookPenaltyId);
        if (chq.scheduleItemId) recoveryScheduleItemIds.add(chq.scheduleItemId);
      }
    }

    for (const acc of company.bankAccounts) {
      const accDbEntries = dayBookEntries.filter(
        (e) =>
          e.companyBankAccountId === acc.id && isChequeLinkedDayBookEntry(e)
      );
      const beforeEntries = accDbEntries.filter((e) => e.txDate < effectiveFrom);
      const periodEntries = accDbEntries.filter((e) =>
        inDateRange(e.txDate, effectiveFrom, effectiveTo)
      );

      const openingBalance = Number(
        (
          (acc.openingBalance ?? 0) +
          beforeEntries.reduce(
            (sum, e) => sum + (e.direction === 'CR' ? e.amount : -e.amount),
            0
          )
        ).toFixed(2)
      );

      // Deposited in date range
      const depositedCheques = company.cheques.filter((c) => {
        if (c.companyBankAccountId !== acc.id) return false;
        const depDate = batchMap.get(c.batchId)?.depositDate || c.chequeDate;
        return inDateRange(depDate, effectiveFrom, effectiveTo);
      });

      // PASS / Cleared in date range
      const clearedCheques = company.cheques.filter((c) => {
        if (c.companyBankAccountId !== acc.id) return false;
        if (c.status !== 'Cleared') return false;
        const clrDate =
          c.clearedDate ||
          batchMap.get(c.batchId)?.depositDate ||
          c.updatedAt.slice(0, 10);
        return inDateRange(clrDate, effectiveFrom, effectiveTo);
      });

      // RETURN / Bounced + Cheque Return Penalty Charges in date range
      const returnedCheques = company.cheques.filter((c) => {
        if (c.companyBankAccountId !== acc.id) return false;
        if (
          c.status !== 'Returned / Bounced' &&
          !c.hasBounceHistory &&
          !c.bouncedDate
        ) {
          return false;
        }
        const retDate = c.bouncedDate || c.chequeDate;
        return inDateRange(retDate, effectiveFrom, effectiveTo);
      });

      const dbReturnCharges = periodEntries
        .filter((e) => e.direction === 'DR' && e.source === 'RETURN_CHARGE')
        .reduce((sum, e) => sum + e.amount, 0);
      const chequePenalties = returnedCheques.reduce(
        (sum, c) => sum + (c.penaltyAmount ?? 0),
        0
      );
      const returnChargesAmount =
        dbReturnCharges > 0 ? dbReturnCharges : chequePenalties;

      // BOUNCE RECOVERY (Explicitly linked to bounced cheques or settled PDC holds)
      let bounceRecoveryCount = 0;
      let bounceRecoveryAmount = 0;
      for (const chq of company.cheques) {
        for (const p of chq.recoveryPayments || []) {
          if (p.mode === 'Replacement Cheque') continue;
          const targetBank = p.receivingBankAccountId || chq.companyBankAccountId;
          if (targetBank !== acc.id) continue;
          if (!inDateRange(p.paymentDate, effectiveFrom, effectiveTo)) continue;
          bounceRecoveryCount += 1;
          bounceRecoveryAmount +=
            (p.principalAmount ?? p.amount) +
            (p.penaltyAmount ?? p.bounceChargesCollected ?? 0);
        }
      }
      for (const sch of company.chequeSchedules || []) {
        for (const item of sch.cheques || []) {
          if (item.status !== 'RECEIVED_VIA_NETBANKING' || !item.settlementDate) {
            continue;
          }
          if (recoveryScheduleItemIds.has(item.id)) continue;
          const targetBank = item.settlementBankAccountId || sch.companyBankAccountId;
          if (targetBank !== acc.id) continue;
          if (!inDateRange(item.settlementDate, effectiveFrom, effectiveTo)) continue;
          bounceRecoveryCount += 1;
          bounceRecoveryAmount += item.amount;
        }
      }
      // Include only cheque-linked recovery DayBook entries not already captured above
      for (const e of periodEntries) {
        if (recoveryLinkedDbIds.has(e.id)) continue;
        if (
          e.direction === 'CR' &&
          (e.source === 'BOUNCE_RECOVERY_NETBANKING' ||
            e.source === 'BOUNCE_RECOVERY_CASH' ||
            e.source === 'BOUNCE_PENALTY_RECOVERY' ||
            ((e.source === 'BANK_STATEMENT' || e.source === 'MANUAL') &&
              Boolean(e.linkedChequeId || e.linkedChequeNumber)))
        ) {
          bounceRecoveryCount += 1;
          bounceRecoveryAmount += e.amount;
        }
      }

      const periodCredits = periodEntries
        .filter((e) => e.direction === 'CR')
        .reduce((sum, e) => sum + e.amount, 0);
      const periodDebits = periodEntries
        .filter((e) => e.direction === 'DR')
        .reduce((sum, e) => sum + e.amount, 0);

      const systemClosingBalance = Number(
        (openingBalance + periodCredits - periodDebits).toFixed(2)
      );

      snapshots.push({
        accountId: acc.id,
        accountName: acc.bankName,
        accountNumber: acc.accountNumber,
        openingBalance,
        depositedCount: depositedCheques.length,
        depositedAmount: Number(
          depositedCheques.reduce((s, c) => s + c.amount, 0).toFixed(2)
        ),
        clearedCount: clearedCheques.length,
        clearedAmount: Number(
          clearedCheques.reduce((s, c) => s + c.amount, 0).toFixed(2)
        ),
        returnedCount: returnedCheques.length,
        returnedAmount: Number(
          returnedCheques.reduce((s, c) => s + c.amount, 0).toFixed(2)
        ),
        returnChargesAmount: Number(returnChargesAmount.toFixed(2)),
        transferCount: bounceRecoveryCount,
        transferAmount: Number(bounceRecoveryAmount.toFixed(2)),
        systemClosingBalance,
      });
    }

    // Cash Book Row: ONLY included if it has cheque-linked entries in period
    const cashEntries = dayBookEntries.filter(
      (e) =>
        e.companyBankAccountId === 'CASH' && isChequeLinkedDayBookEntry(e)
    );
    const beforeCash = cashEntries.filter((e) => e.txDate < effectiveFrom);
    const periodCash = cashEntries.filter((e) =>
      inDateRange(e.txDate, effectiveFrom, effectiveTo)
    );
    const cashOpening = Number(
      beforeCash
        .reduce(
          (sum, e) => sum + (e.direction === 'CR' ? e.amount : -e.amount),
          0
        )
        .toFixed(2)
    );

    let cashRecoveryCount = 0;
    let cashRecoveryAmount = 0;
    for (const chq of company.cheques) {
      for (const p of chq.recoveryPayments || []) {
        if (p.mode === 'Replacement Cheque') continue;
        const targetBank = p.receivingBankAccountId || chq.companyBankAccountId;
        if (targetBank !== 'CASH') continue;
        if (!inDateRange(p.paymentDate, effectiveFrom, effectiveTo)) continue;
        cashRecoveryCount += 1;
        cashRecoveryAmount +=
          (p.principalAmount ?? p.amount) +
          (p.penaltyAmount ?? p.bounceChargesCollected ?? 0);
      }
    }
    for (const sch of company.chequeSchedules || []) {
      for (const item of sch.cheques || []) {
        if (item.status !== 'RECEIVED_VIA_NETBANKING' || !item.settlementDate) {
          continue;
        }
        if (recoveryScheduleItemIds.has(item.id)) continue;
        const targetBank = item.settlementBankAccountId || sch.companyBankAccountId;
        if (targetBank !== 'CASH') continue;
        if (!inDateRange(item.settlementDate, effectiveFrom, effectiveTo)) continue;
        cashRecoveryCount += 1;
        cashRecoveryAmount += item.amount;
      }
    }
    for (const e of periodCash) {
      if (recoveryLinkedDbIds.has(e.id)) continue;
      if (e.direction === 'CR') {
        cashRecoveryCount += 1;
        cashRecoveryAmount += e.amount;
      }
    }

    if (cashRecoveryCount > 0 || periodCash.length > 0) {
      const cashPeriodCr = periodCash
        .filter((e) => e.direction === 'CR')
        .reduce((s, e) => s + e.amount, 0);
      const cashPeriodDr = periodCash
        .filter((e) => e.direction === 'DR')
        .reduce((s, e) => s + e.amount, 0);
      const cashClosing = Number(
        (cashOpening + cashPeriodCr - cashPeriodDr).toFixed(2)
      );

      snapshots.push({
        accountId: 'CASH',
        accountName: 'Cash Book (Cheque Bounce Recoveries)',
        accountNumber: 'CASH',
        openingBalance: cashOpening,
        depositedCount: 0,
        depositedAmount: 0,
        clearedCount: 0,
        clearedAmount: 0,
        returnedCount: 0,
        returnedAmount: 0,
        returnChargesAmount: 0,
        transferCount: cashRecoveryCount,
        transferAmount: Number(cashRecoveryAmount.toFixed(2)),
        systemClosingBalance: cashClosing,
      });
    }

    return snapshots;
  }, [company, batchMap, effectiveFrom, effectiveTo]);

  const hasCashChequeActivity = useMemo(
    () => allBankSnapshots.some((b) => b.accountId === 'CASH'),
    [allBankSnapshots]
  );

  const effectiveBankFilterId =
    bankFilterId === 'CASH' && !hasCashChequeActivity ? 'ALL' : bankFilterId;

  const filteredBankSnapshots = useMemo(() => {
    if (effectiveBankFilterId === 'ALL') return allBankSnapshots;
    return allBankSnapshots.filter((b) => b.accountId === effectiveBankFilterId);
  }, [allBankSnapshots, effectiveBankFilterId]);

  // =========================================================================
  // SECTION 2: CHEQUE-ONLY DAILY TRANSACTION REGISTER
  // =========================================================================
  const allPeriodTransactions: EodUnifiedTxRow[] = useMemo(() => {
    const rows: EodUnifiedTxRow[] = [];
    const clearedLinkedChequeIds = new Set<string>();
    const bouncedLinkedChequeIds = new Set<string>();
    const countedRecoveryDbIds = new Set<string>();
    const settledScheduleItemIds = new Set<string>();

    for (const chq of company.cheques) {
      const batch = batchMap.get(chq.batchId);
      const depositDate = batch?.depositDate || chq.chequeDate;
      const wasDepositedInRange = inDateRange(depositDate, effectiveFrom, effectiveTo);
      const bankLabel = getBankLabel(chq.companyBankAccountId);

      // 1. PASS (Cleared)
      if (chq.status === 'Cleared') {
        const clrDate =
          chq.clearedDate || depositDate || chq.updatedAt.slice(0, 10);
        if (inDateRange(clrDate, effectiveFrom, effectiveTo)) {
          clearedLinkedChequeIds.add(chq.id);
          rows.push({
            id: `tx-pass-${chq.id}`,
            txDate: clrDate,
            txType: 'PASS',
            wasDepositedInRange,
            customerName: chq.partyName,
            chequeNumber: chq.chequeNumber,
            bankAccountId: chq.companyBankAccountId,
            bankAccountName: bankLabel,
            modeOrUtr: `${chq.clearingType} · ${batch?.batchRef || 'Cleared'}`,
            amount: chq.amount,
            penaltyAmount: 0,
            statusRemarks: chq.remarks || 'Cleared & Realized',
          });
        }
      }

      // 2. RETURN (Bounced + paired Cheque Return Penalty Charges)
      if (
        chq.status === 'Returned / Bounced' ||
        chq.hasBounceHistory ||
        Boolean(chq.bouncedDate)
      ) {
        const bounceDate = chq.bouncedDate || chq.chequeDate;
        if (inDateRange(bounceDate, effectiveFrom, effectiveTo)) {
          bouncedLinkedChequeIds.add(chq.id);
          rows.push({
            id: `tx-ret-${chq.id}`,
            txDate: bounceDate,
            txType: 'RETURN',
            wasDepositedInRange,
            customerName: chq.partyName,
            chequeNumber: chq.chequeNumber,
            bankAccountId: chq.companyBankAccountId,
            bankAccountName: bankLabel,
            modeOrUtr: `Pres #${chq.presentationCount || 1}${
              chq.installmentNumber ? ` · Inst #${chq.installmentNumber}` : ''
            }`,
            amount: chq.amount,
            penaltyAmount: chq.penaltyAmount ?? 0,
            statusRemarks: `${chq.bounceReason || 'Dishonoured'}${
              chq.status !== 'Returned / Bounced' ? ` (Now: ${chq.status})` : ''
            }`,
          });
        }
      }

      // 3. DEPOSITED / PENDING in Clearing
      if (
        chq.status === 'Draft' ||
        chq.status === 'Submitted to Bank' ||
        chq.status === 'Re-Deposited'
      ) {
        const isPendingFlag =
          chq.status === 'Draft' ||
          chq.status === 'Submitted to Bank' ||
          chq.status === 'Re-Deposited';
        if (wasDepositedInRange) {
          rows.push({
            id: `tx-dep-${chq.id}`,
            txDate: depositDate,
            txType: 'DEPOSITED',
            wasDepositedInRange: true,
            isPendingClearing: isPendingFlag,
            customerName: chq.partyName,
            chequeNumber: chq.chequeNumber,
            bankAccountId: chq.companyBankAccountId,
            bankAccountName: bankLabel,
            modeOrUtr: `${chq.clearingType} · ${batch?.batchRef || 'Batch'}`,
            amount: chq.amount,
            penaltyAmount: 0,
            statusRemarks:
              chq.status === 'Draft'
                ? 'In Batch (Ready for Bank)'
                : chq.status === 'Re-Deposited'
                ? 'Re-Deposited in Clearing'
                : 'Submitted to Bank (Awaiting Clearing)',
          });
        } else if (depositDate <= effectiveTo) {
          rows.push({
            id: `tx-pend-${chq.id}`,
            txDate: depositDate,
            txType: 'PENDING',
            isPendingClearing: true,
            customerName: chq.partyName,
            chequeNumber: chq.chequeNumber,
            bankAccountId: chq.companyBankAccountId,
            bankAccountName: bankLabel,
            modeOrUtr: `${chq.clearingType} · ${batch?.batchRef || 'Batch'}`,
            amount: chq.amount,
            penaltyAmount: 0,
            statusRemarks: `Pending Clearing (${daysDiffIso(
              effectiveTo,
              depositDate
            )}d since deposit)`,
          });
        }
      }

      // 4. BOUNCE RECOVERY (Explicitly linked to recovering a bounced cheque)
      for (const p of chq.recoveryPayments || []) {
        if (p.mode === 'Replacement Cheque') continue;
        if (!inDateRange(p.paymentDate, effectiveFrom, effectiveTo)) continue;
        const recBankId = p.receivingBankAccountId || chq.companyBankAccountId;
        if (chq.scheduleItemId) settledScheduleItemIds.add(chq.scheduleItemId);
        if (p.dayBookPrincipalId) countedRecoveryDbIds.add(p.dayBookPrincipalId);
        if (p.dayBookPenaltyId) countedRecoveryDbIds.add(p.dayBookPenaltyId);
        rows.push({
          id: `tx-rec-${p.id}`,
          txDate: p.paymentDate,
          txType: 'BOUNCE_RECOVERY',
          customerName: chq.partyName,
          chequeNumber: chq.chequeNumber,
          bankAccountId: recBankId,
          bankAccountName: getBankLabel(recBankId),
          modeOrUtr: `${p.mode} · ${p.refNumber || '—'}`,
          amount: p.principalAmount ?? p.amount,
          penaltyAmount: p.penaltyAmount ?? p.bounceChargesCollected ?? 0,
          statusRemarks: `Bounce Recovery (${chq.recoveryStatus || 'Recovered'})`,
        });
      }
    }

    // 5. Scheduled PDC Holds (ON_HOLD_NETBANKING & Settled Holds)
    for (const sch of company.chequeSchedules || []) {
      const defaultSchBankId =
        sch.companyBankAccountId ||
        company.bankAccounts.find((b) => b.isDefault)?.id ||
        company.bankAccounts[0]?.id ||
        '';
      for (const item of sch.cheques || []) {
        if (item.status === 'RECEIVED_VIA_NETBANKING' && item.settlementDate) {
          if (settledScheduleItemIds.has(item.id)) continue;
          if (!inDateRange(item.settlementDate, effectiveFrom, effectiveTo)) continue;
          const recBankId = item.settlementBankAccountId || defaultSchBankId;
          rows.push({
            id: `tx-schrec-${item.id}`,
            txDate: item.settlementDate.slice(0, 10),
            txType: 'BOUNCE_RECOVERY',
            customerName: sch.customerName,
            chequeNumber: item.chequeNumber,
            bankAccountId: recBankId,
            bankAccountName: getBankLabel(recBankId),
            modeOrUtr: `${item.settlementMode || 'NEFT'} · ${item.settlementUtr || '—'}`,
            amount: item.amount,
            penaltyAmount: 0,
            statusRemarks: `Held PDC Settled (${item.physicalLeafDisposition || 'Leaf Closed'})`,
          });
        } else if (item.status === 'ON_HOLD_NETBANKING') {
          const dueOrExpDate = item.holdExpectedPaymentDate || item.effectiveDate;
          if (dueOrExpDate <= effectiveTo) {
            rows.push({
              id: `tx-hold-${item.id}`,
              txDate: dueOrExpDate,
              txType: 'PENDING',
              isPendingClearing: true,
              customerName: sch.customerName,
              chequeNumber: item.chequeNumber,
              bankAccountId: defaultSchBankId,
              bankAccountName: getBankLabel(defaultSchBankId),
              modeOrUtr: 'ON_HOLD_NETBANKING',
              amount: item.amount,
              penaltyAmount: 0,
              statusRemarks: `Missing UTR · ${item.holdReason || 'Customer paying via Net Banking'}`,
            });
          }
        } else if (
          item.status === 'Scheduled' &&
          inDateRange(item.effectiveDate, effectiveFrom, effectiveTo)
        ) {
          rows.push({
            id: `tx-scheddue-${item.id}`,
            txDate: item.effectiveDate,
            txType: 'PENDING',
            isPendingClearing: true,
            customerName: sch.customerName,
            chequeNumber: item.chequeNumber,
            bankAccountId: defaultSchBankId,
            bankAccountName: getBankLabel(defaultSchBankId),
            modeOrUtr: `Scheduled PDC${item.dueNumber ? ` (Inst #${item.dueNumber})` : ''}`,
            amount: item.amount,
            penaltyAmount: 0,
            statusRemarks: 'Due Today — Pending Sync to Deposit Batch',
          });
        }
      }
    }

    // 6. Cheque-Linked DayBook Entries ONLY (Strictly exclude non-cheque BANK_STATEMENT / MANUAL entries)
    for (const db of company.dayBookEntries || []) {
      if (!inDateRange(db.txDate, effectiveFrom, effectiveTo)) continue;
      if (!isChequeLinkedDayBookEntry(db)) continue;
      if (countedRecoveryDbIds.has(db.id)) continue;

      if (db.source === 'CLEARED_CHEQUE') {
        if (db.linkedChequeId && clearedLinkedChequeIds.has(db.linkedChequeId)) {
          continue;
        }
        rows.push({
          id: `tx-dbclr-${db.id}`,
          txDate: db.txDate,
          txType: 'PASS',
          customerName: db.partyName,
          chequeNumber: db.linkedChequeNumber || db.refNo || '',
          bankAccountId: db.companyBankAccountId,
          bankAccountName: getBankLabel(db.companyBankAccountId),
          modeOrUtr: `Bank Stmt · ${db.refNo || 'CLEARED'}`,
          amount: db.amount,
          penaltyAmount: 0,
          statusRemarks: db.narration,
        });
      } else if (db.source === 'RETURNED_CHEQUE') {
        if (db.linkedChequeId && bouncedLinkedChequeIds.has(db.linkedChequeId)) {
          continue;
        }
        rows.push({
          id: `tx-dbret-${db.id}`,
          txDate: db.txDate,
          txType: 'RETURN',
          customerName: db.partyName,
          chequeNumber: db.linkedChequeNumber || db.refNo || '',
          bankAccountId: db.companyBankAccountId,
          bankAccountName: getBankLabel(db.companyBankAccountId),
          modeOrUtr: `Return Entry · ${db.refNo || 'BOUNCED'}`,
          amount: db.amount,
          penaltyAmount: 0,
          statusRemarks: db.narration,
        });
      } else if (
        db.source === 'BOUNCE_RECOVERY_NETBANKING' ||
        db.source === 'BOUNCE_RECOVERY_CASH' ||
        db.source === 'BOUNCE_PENALTY_RECOVERY' ||
        db.source === 'PDC_HOLD_NETBANKING'
      ) {
        rows.push({
          id: `tx-dbrec-${db.id}`,
          txDate: db.txDate,
          txType: 'BOUNCE_RECOVERY',
          customerName: db.partyName,
          chequeNumber: db.linkedChequeNumber || '',
          bankAccountId: db.companyBankAccountId,
          bankAccountName: getBankLabel(db.companyBankAccountId),
          modeOrUtr: `${db.voucherType} (${db.direction}) · ${db.refNo || '—'}`,
          amount: db.source === 'BOUNCE_PENALTY_RECOVERY' ? 0 : db.amount,
          penaltyAmount: db.source === 'BOUNCE_PENALTY_RECOVERY' ? db.amount : 0,
          statusRemarks: db.narration,
        });
      } else if (
        (db.source === 'BANK_STATEMENT' || db.source === 'MANUAL') &&
        Boolean(db.linkedChequeId || db.linkedChequeNumber)
      ) {
        // Explicit cheque-tagged DayBook entry not already represented above
        if (
          db.linkedChequeId &&
          (clearedLinkedChequeIds.has(db.linkedChequeId) ||
            bouncedLinkedChequeIds.has(db.linkedChequeId))
        ) {
          continue;
        }
        rows.push({
          id: `tx-dbchq-${db.id}`,
          txDate: db.txDate,
          txType: db.direction === 'CR' ? 'BOUNCE_RECOVERY' : 'RETURN',
          customerName: db.partyName,
          chequeNumber: db.linkedChequeNumber || '',
          bankAccountId: db.companyBankAccountId,
          bankAccountName: getBankLabel(db.companyBankAccountId),
          modeOrUtr: `${db.voucherType} (${db.direction}) · ${db.refNo || '—'}`,
          amount: db.amount,
          penaltyAmount: 0,
          statusRemarks: db.narration,
        });
      }
    }

    return rows.sort((a, b) => b.txDate.localeCompare(a.txDate));
  }, [company, batchMap, bankMap, effectiveFrom, effectiveTo]);

  // Count per cheque category (within bank & search scope so tab counts stay accurate)
  const categoryCounts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const baseFiltered = allPeriodTransactions.filter((r) => {
      if (
        effectiveBankFilterId !== 'ALL' &&
        r.bankAccountId !== effectiveBankFilterId
      ) {
        return false;
      }
      if (q) {
        const hay =
          `${r.customerName} ${r.chequeNumber} ${r.modeOrUtr} ${r.statusRemarks} ${r.bankAccountName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return {
      ALL: baseFiltered.length,
      PASS: baseFiltered.filter((r) => r.txType === 'PASS').length,
      RETURN: baseFiltered.filter((r) => r.txType === 'RETURN').length,
      BOUNCE_RECOVERY: baseFiltered.filter(
        (r) => r.txType === 'BOUNCE_RECOVERY'
      ).length,
      DEPOSITED_PENDING: baseFiltered.filter(
        (r) =>
          r.txType === 'DEPOSITED' ||
          r.txType === 'PENDING' ||
          Boolean(r.wasDepositedInRange) ||
          Boolean(r.isPendingClearing)
      ).length,
    };
  }, [allPeriodTransactions, effectiveBankFilterId, searchQuery]);

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allPeriodTransactions.filter((r) => {
      if (
        effectiveBankFilterId !== 'ALL' &&
        r.bankAccountId !== effectiveBankFilterId
      ) {
        return false;
      }
      if (selectedTypes.length > 0) {
        const matchesType = selectedTypes.some((t) => {
          if (t === 'DEPOSITED_PENDING') {
            return (
              r.txType === 'DEPOSITED' ||
              r.txType === 'PENDING' ||
              Boolean(r.wasDepositedInRange) ||
              Boolean(r.isPendingClearing)
            );
          }
          return r.txType === t;
        });
        if (!matchesType) return false;
      }
      if (q) {
        const hay =
          `${r.customerName} ${r.chequeNumber} ${r.modeOrUtr} ${r.statusRemarks} ${r.bankAccountName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allPeriodTransactions, effectiveBankFilterId, selectedTypes, searchQuery]);

  const filteredTotalAmount = useMemo(
    () =>
      filteredTransactions.reduce((sum, r) => sum + r.amount, 0),
    [filteredTransactions]
  );

  const filteredTotalPenalty = useMemo(
    () =>
      filteredTransactions.reduce((sum, r) => sum + r.penaltyAmount, 0),
    [filteredTransactions]
  );

  // =========================================================================
  // SECTION 3: HIGH-PRIORITY RETURN & PENDING ALERTS
  // =========================================================================
  const maxPresentationsAllowed = company.profile.maxPresentationsAllowed ?? 2;
  const holidays = company.bankHolidays || [];

  const firstDueBounceAlerts = useMemo(() => {
    const flaggedCustKeys = new Set(
      (company.customers || [])
        .filter((c) => c.firstDueBounceFlagged)
        .map((c) => getCustomerKey(c.customerCode, c.partyName))
    );
    return company.cheques.filter((c) => {
      if (
        effectiveBankFilterId !== 'ALL' &&
        c.companyBankAccountId !== effectiveBankFilterId
      ) {
        return false;
      }
      const isBounce =
        c.status === 'Returned / Bounced' || Boolean(c.hasBounceHistory);
      if (!isBounce) return false;
      const cKey = getCustomerKey(c.customerCode, c.partyName);
      return c.installmentNumber === 1 || flaggedCustKeys.has(cKey);
    });
  }, [company.cheques, company.customers, effectiveBankFilterId]);

  const repeatBounceAlerts = useMemo(() => {
    return company.cheques.filter((c) => {
      if (
        effectiveBankFilterId !== 'ALL' &&
        c.companyBankAccountId !== effectiveBankFilterId
      ) {
        return false;
      }
      const isBounce =
        c.status === 'Returned / Bounced' || Boolean(c.hasBounceHistory);
      return isBounce && (c.presentationCount || 1) >= 2;
    });
  }, [company.cheques, effectiveBankFilterId]);

  const uncollectedMemos = useMemo(() => {
    return company.cheques
      .filter((c) => {
        if (
          effectiveBankFilterId !== 'ALL' &&
          c.companyBankAccountId !== effectiveBankFilterId
        ) {
          return false;
        }
        return (
          c.status === 'Returned / Bounced' &&
          (c.bankCollectionStatus || 'Pending Collection') ===
            'Pending Collection'
        );
      })
      .map((c) => {
        const bank = bankMap.get(c.companyBankAccountId);
        const daysPending = Math.max(
          0,
          daysDiffIso(effectiveTo, c.bouncedDate || c.chequeDate)
        );
        return {
          cheque: c,
          bankLabel: bank
            ? `${bank.bankName} · ${bank.branchName}`
            : 'Deposit Bank',
          daysPending,
        };
      })
      .sort((a, b) => b.daysPending - a.daysPending);
  }, [company.cheques, bankMap, effectiveBankFilterId, effectiveTo]);

  const pendingClearingOver3Days = useMemo(() => {
    return company.cheques
      .filter((c) => {
        if (
          effectiveBankFilterId !== 'ALL' &&
          c.companyBankAccountId !== effectiveBankFilterId
        ) {
          return false;
        }
        return (
          c.status === 'Draft' ||
          c.status === 'Submitted to Bank' ||
          c.status === 'Re-Deposited'
        );
      })
      .map((c) => {
        const depDate = batchMap.get(c.batchId)?.depositDate || c.chequeDate;
        const workingDays = countWorkingDaysBetween(effectiveTo, depDate, holidays);
        return {
          cheque: c,
          depositDate: depDate,
          workingDays,
          bankName: getBankLabel(c.companyBankAccountId),
        };
      })
      .filter((item) => item.workingDays > 3)
      .sort((a, b) => b.workingDays - a.workingDays);
  }, [company.cheques, batchMap, holidays, effectiveBankFilterId, effectiveTo]);

  const holdMissingUtrDues = useMemo(() => {
    const list: {
      scheduleId: string;
      itemId: string;
      customerName: string;
      chequeNumber: string;
      dueDate: string;
      amount: number;
      holdReason: string;
      bankName: string;
    }[] = [];
    for (const sch of company.chequeSchedules || []) {
      const bankId =
        sch.companyBankAccountId || company.bankAccounts[0]?.id || '';
      if (effectiveBankFilterId !== 'ALL' && bankId !== effectiveBankFilterId)
        continue;
      for (const item of sch.cheques || []) {
        if (item.status !== 'ON_HOLD_NETBANKING') continue;
        if (item.settlementUtr) continue;
        const targetDueDate =
          item.holdExpectedPaymentDate || item.effectiveDate;
        if (targetDueDate <= effectiveTo) {
          list.push({
            scheduleId: sch.id,
            itemId: item.id,
            customerName: sch.customerName,
            chequeNumber: item.chequeNumber,
            dueDate: targetDueDate,
            amount: item.amount,
            holdReason: item.holdReason || 'Paying via Net Banking (UTR Pending)',
            bankName: getBankLabel(bankId),
          });
        }
      }
    }
    return list;
  }, [company.chequeSchedules, company.bankAccounts, effectiveBankFilterId, effectiveTo]);

  const combinedAlertsForPdf: EodAlertSummaryItem[] = useMemo(() => {
    const out: EodAlertSummaryItem[] = [];
    for (const c of firstDueBounceAlerts) {
      out.push({
        category: 'FIRST_DUE',
        title: '1st-Due Bounce',
        customerName: c.partyName,
        chequeNumber: c.chequeNumber,
        detail: `${c.bounceReason || 'Dishonoured'} · Bounced ${formatIndianDate(
          c.bouncedDate || c.chequeDate
        )}`,
        amount: c.amount,
      });
    }
    for (const c of repeatBounceAlerts) {
      const pCount = c.presentationCount || 1;
      out.push({
        category: 'REPEAT_BOUNCE',
        title: `Repeat Bounce (${pCount}x)`,
        customerName: c.partyName,
        chequeNumber: c.chequeNumber,
        detail: `${
          pCount >= maxPresentationsAllowed
            ? 'DEPOSIT LOCKED'
            : `Pres ${pCount}/${maxPresentationsAllowed}`
        } · ${c.bounceReason || 'Returned'}`,
        amount: c.amount,
      });
    }
    for (const m of uncollectedMemos) {
      out.push({
        category: 'UNCOLLECTED_MEMO',
        title: `Uncollected Memo (${m.daysPending}d)`,
        customerName: m.cheque.partyName,
        chequeNumber: m.cheque.chequeNumber,
        detail: `${m.bankLabel} · Pending ${m.daysPending} day(s)`,
        amount: m.cheque.amount,
      });
    }
    for (const p of pendingClearingOver3Days) {
      out.push({
        category: 'PENDING_CLEARING_3D',
        title: `Pending > 3 Working Days (${p.workingDays}wd)`,
        customerName: p.cheque.partyName,
        chequeNumber: p.cheque.chequeNumber,
        detail: `${p.bankName} · Deposited ${formatIndianDate(p.depositDate)}`,
        amount: p.cheque.amount,
      });
    }
    for (const h of holdMissingUtrDues) {
      out.push({
        category: 'HOLD_MISSING_UTR',
        title: 'ON_HOLD Missing UTR',
        customerName: h.customerName,
        chequeNumber: h.chequeNumber,
        detail: `Due ${formatIndianDate(h.dueDate)} · ${h.holdReason}`,
        amount: h.amount,
      });
    }
    return out;
  }, [
    firstDueBounceAlerts,
    repeatBounceAlerts,
    uncollectedMemos,
    pendingClearingOver3Days,
    holdMissingUtrDues,
    maxPresentationsAllowed,
  ]);

  // =========================================================================
  // SECTION 4: EOD SIGN-OFF & AUDIT LOCK STATUS
  // =========================================================================
  const latestClosureForRange: EodClosureRecord | undefined = useMemo(() => {
    const closures = company.eodClosures || [];
    const exactMatch = closures.find(
      (c) => c.dateFrom === effectiveFrom && c.dateTo === effectiveTo
    );
    if (exactMatch) return exactMatch;

    // Fallback check from Audit Logs if created previously
    const fromAudit = auditLogs.find(
      (l) =>
        l.companyId === company.id &&
        l.actionType === 'EOD_REPORT_CLOSED' &&
        l.metadata?.dateFrom === effectiveFrom &&
        l.metadata?.dateTo === effectiveTo
    );
    if (fromAudit) {
      return {
        id: fromAudit.id,
        eodDate: String(fromAudit.metadata?.eodDate || effectiveTo),
        dateFrom: effectiveFrom,
        dateTo: effectiveTo,
        closedAt: fromAudit.timestamp,
        closedBy: fromAudit.actor,
        remarks: fromAudit.description,
        filteredTransactionCount: Number(
          fromAudit.metadata?.filteredTransactionCount || 0
        ),
        filteredTotalAmount: Number(fromAudit.metadata?.filteredTotalAmount || 0),
        bankSnapshots: [],
      };
    }
    return undefined;
  }, [company.eodClosures, company.id, auditLogs, effectiveFrom, effectiveTo]);

  // Helpers for filter manipulation
  const toggleTypeFilter = (type: EodFilterTabId) => {
    setSelectedTypes((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
  };

  const activeFilterSummary = useMemo(() => {
    const typeLabelMap: Record<EodFilterTabId, string> = {
      PASS: 'PASS (Cleared)',
      RETURN: 'RETURN (Bounced)',
      BOUNCE_RECOVERY: 'BOUNCE RECOVERY',
      DEPOSITED_PENDING: 'DEPOSITED / PENDING',
    };
    const typePart =
      selectedTypes.length === 0
        ? 'ALL CHQ'
        : selectedTypes.map((t) => typeLabelMap[t]).join(' + ');
    const bankPart =
      effectiveBankFilterId === 'ALL'
        ? hasCashChequeActivity
          ? 'All Banks + Cash Recoveries'
          : 'All Bank Accounts'
        : getBankLabel(effectiveBankFilterId);
    const searchPart = searchQuery.trim()
      ? `Search "${searchQuery.trim()}"`
      : 'No Search Filter';
    return `${typePart} · ${bankPart} · ${searchPart}`;
  }, [
    selectedTypes,
    effectiveBankFilterId,
    hasCashChequeActivity,
    searchQuery,
    bankMap,
  ]);

  // Export handlers (ONLY filtered cheque view)
  const handleExportPdf = () => {
    const { filename } = generateEodReportPDF({
      profile: company.profile,
      dateFrom: effectiveFrom,
      dateTo: effectiveTo,
      activeFilterSummary,
      bankSnapshots: filteredBankSnapshots,
      filteredTransactions,
      filteredTotalAmount,
      filteredTotalPenalty,
      alerts: combinedAlertsForPdf,
      closureRecord: latestClosureForRange,
      includeChequeNumber,
    });
    onLogPdfExport({
      documentType: `Standalone EOD Cheque Report (${
        effectiveFrom === effectiveTo
          ? formatIndianDate(effectiveFrom)
          : `${formatIndianDate(effectiveFrom)} - ${formatIndianDate(effectiveTo)}`
      })`,
      exportChannel: 'PDF_DOWNLOADED',
      includeChequeNumber,
      filename,
      itemCount: filteredTransactions.length,
    });
    setExportNotice(
      `PDF exported (${filename}) with ${filteredTransactions.length} cheque transaction(s) [${
        includeChequeNumber ? 'WITH_CHQ_NO' : 'WITHOUT_CHQ_NO'
      }].`
    );
    setTimeout(() => setExportNotice(null), 5000);
  };

  const handlePrintEod = () => {
    onLogPdfExport({
      documentType: `Standalone EOD Cheque Report (${formatIndianDate(effectiveFrom)})`,
      exportChannel: 'PRINTED',
      includeChequeNumber,
      itemCount: filteredTransactions.length,
    });
    window.print();
  };

  const handleExportExcel = () => {
    const wb = XLSX.utils.book_new();

    const bankSheet = filteredBankSnapshots.map((b) => ({
      'Bank Account': b.accountName,
      'Account No': b.accountNumber,
      'Cheques Deposited Count': b.depositedCount,
      'Cheques Deposited Amount (INR)': b.depositedAmount,
      'PASS Cleared Count': b.clearedCount,
      'PASS Cleared Amount (INR)': b.clearedAmount,
      'RETURN Bounced Count': b.returnedCount,
      'RETURN Bounced Amount (INR)': b.returnedAmount,
      'Return Charges (INR)': b.returnChargesAmount,
      'Bounce Recovery Count': b.transferCount,
      'Bounce Recovery Amount (INR)': b.transferAmount,
      'Net Cheque Realization (INR)': Number(
        (b.clearedAmount + b.transferAmount - b.returnChargesAmount).toFixed(2)
      ),
    }));

    const txSheet = filteredTransactions.map((r, idx) => {
      const base: Record<string, unknown> = {
        'S.No': idx + 1,
        Date: formatIndianDate(r.txDate),
        Type: r.txType === 'BOUNCE_RECOVERY' ? 'BOUNCE RECOVERY' : r.txType,
        'Customer Name': r.customerName,
      };
      if (includeChequeNumber) {
        base['CHQ No'] = r.chequeNumber || '—';
      }
      base['Bank Account'] = r.bankAccountName;
      base['Mode / UTR Ref'] = r.modeOrUtr;
      base['Amount (INR)'] = Number(r.amount.toFixed(2));
      base['Penalty (INR)'] = Number(r.penaltyAmount.toFixed(2));
      base['Status / Remarks'] = r.statusRemarks;
      return base;
    });

    const alertSheet = combinedAlertsForPdf.map((a, idx) => {
      const row: Record<string, unknown> = {
        'S.No': idx + 1,
        Category: a.title,
        Customer: a.customerName,
      };
      if (includeChequeNumber) {
        row['CHQ No'] = a.chequeNumber || '—';
      }
      row['Details'] = a.detail;
      row['Amount (INR)'] = Number(a.amount.toFixed(2));
      return row;
    });

    const appendSheet = (rows: Record<string, unknown>[], title: string) => {
      const ws = XLSX.utils.json_to_sheet(
        rows.length > 0 ? rows : [{ Note: `No matching records for ${title}` }]
      );
      XLSX.utils.book_append_sheet(wb, ws, title.slice(0, 31));
    };

    appendSheet(bankSheet, 'Bank Cheque Summary');
    appendSheet(txSheet, 'Filtered Cheque Register');
    appendSheet(alertSheet, 'High Priority Alerts');

    const safeComp = company.profile.companyName
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .slice(0, 22);
    const filename = `EOD_Filtered_Report_${safeComp}_${effectiveFrom}${
      effectiveTo !== effectiveFrom ? `_to_${effectiveTo}` : ''
    }${includeChequeNumber ? '' : '_WithoutChqNo'}.xlsx`;

    XLSX.writeFile(wb, filename);
    setExportNotice(
      `Excel exported (${filename}) with ${filteredTransactions.length} filtered transaction(s).`
    );
    setTimeout(() => setExportNotice(null), 5000);
  };

  const handleConfirmLockEod = () => {
    if (currentUserRole !== 'Admin') return;
    onCloseAndLockEod({
      eodDate: effectiveTo,
      dateFrom: effectiveFrom,
      dateTo: effectiveTo,
      remarks:
        lockRemarks.trim() ||
        'Multi-bank EOD balances and daily transaction register verified.',
      filteredTransactionCount: filteredTransactions.length,
      filteredTotalAmount,
      bankSnapshots: allBankSnapshots,
    });
    setShowLockConfirm(false);
    setLockRemarks('');
  };

  const hasCustomFilters =
    dateFrom !== todayIso ||
    dateTo !== todayIso ||
    selectedTypes.length > 0 ||
    bankFilterId !== 'ALL' ||
    Boolean(searchQuery);

  const resetAllFilters = () => {
    setDateFrom(todayIso);
    setDateTo(todayIso);
    setSelectedTypes([]);
    setBankFilterId('ALL');
    setSearchQuery('');
  };

  return (
    <div className="space-y-6">
      {/* =====================================================================
          TOP FILTER & ACTION BAR
      ===================================================================== */}
      <section className="no-print bg-white border border-[#D9E2EC] rounded-lg p-4 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 pb-3 border-b border-[#D9E2EC]">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-md bg-[#102A43] text-[#14B8A6] flex items-center justify-center shrink-0">
              <ClipboardCheck className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-[#102A43]">
                  End of Day (EOD) Cheque Report &amp; Daily Clearing Summary
                </h1>
                {latestClosureForRange && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#16A34A]/10 border border-[#16A34A]/30 text-[11px] font-semibold text-[#16A34A]">
                    <Lock className="w-3 h-3" aria-hidden="true" />
                    <span>EOD Locked</span>
                  </span>
                )}
              </div>
              <p className="text-xs text-[#627D98] mt-0.5">
                {effectiveFrom === effectiveTo
                  ? `Showing cheque activity for ${formatIndianDate(effectiveFrom)}${
                      effectiveFrom === todayIso ? ' (Today)' : ''
                    }`
                  : `Showing cheque activity for ${formatIndianDate(effectiveFrom)} to ${formatIndianDate(
                      effectiveTo
                    )}`}
                {' · '}Non-cheque bank/manual entries excluded
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <IncludeChequeNumberToggle
              value={includeChequeNumber}
              onChange={setIncludeChequeNumber}
              compact
              label="Cheque Numbers:"
            />
            <button
              type="button"
              onClick={handleExportPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#176B87] rounded-md hover:bg-[#102A43] transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export Filtered PDF</span>
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488] transition-colors whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export Filtered Excel</span>
            </button>
            <button
              type="button"
              onClick={handlePrintEod}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA] transition-colors whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5 text-[#176B87]" aria-hidden="true" />
              <span>Print</span>
            </button>
          </div>
        </div>

        {/* Row 2: Date / Range Selector + Bank Account Filter + Search Filter */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-3 items-end">
          <div className="xl:col-span-4">
            <label className="block text-[11px] font-medium text-[#627D98] mb-1">
              Date / Date Range (Default = Today)
            </label>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDateFrom(todayIso);
                  setDateTo(todayIso);
                }}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap shrink-0 transition-colors ${
                  dateFrom === todayIso && dateTo === todayIso
                    ? 'bg-[#102A43] text-white border-[#102A43]'
                    : 'bg-white text-[#243B53] border-[#D9E2EC] hover:bg-[#F4F7FA]'
                }`}
              >
                Today
              </button>
              <input
                type="date"
                aria-label="EOD From Date"
                value={dateFrom}
                onChange={(e) => {
                  const nextFrom = e.target.value;
                  setDateFrom(nextFrom);
                  if (nextFrom && dateTo < nextFrom) {
                    setDateTo(nextFrom);
                  }
                }}
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono-num border border-[#D9E2EC] rounded-md bg-white text-[#102A43] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
              />
              <span className="text-xs text-[#627D98] shrink-0">to</span>
              <input
                type="date"
                aria-label="EOD To Date"
                value={dateTo}
                min={dateFrom}
                onChange={(e) => setDateTo(e.target.value)}
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono-num border border-[#D9E2EC] rounded-md bg-white text-[#102A43] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
              />
            </div>
          </div>

          <div className="xl:col-span-4">
            <label
              htmlFor="eod-bank-filter"
              className="block text-[11px] font-medium text-[#627D98] mb-1"
            >
              Bank Account Filter
            </label>
            <select
              id="eod-bank-filter"
              value={effectiveBankFilterId}
              onChange={(e) => setBankFilterId(e.target.value)}
              className="w-full px-3 py-1.5 text-xs font-medium border border-[#D9E2EC] rounded-md bg-white text-[#243B53] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
            >
              <option value="ALL">
                {hasCashChequeActivity
                  ? `All Bank Accounts + Cash Recoveries (${company.bankAccounts.length} Banks)`
                  : `All Bank Accounts (${company.bankAccounts.length} Accounts)`}
              </option>
              {company.bankAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.bankName} — {acc.accountType} (···{acc.accountNumber.slice(-4)})
                </option>
              ))}
              {hasCashChequeActivity && (
                <option value="CASH">Cash Book (Cheque Recoveries Only)</option>
              )}
            </select>
          </div>

          <div className="xl:col-span-4">
            <label
              htmlFor="eod-search-filter"
              className="block text-[11px] font-medium text-[#627D98] mb-1"
            >
              Customer / Cheque No / UTR Search
            </label>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-[#627D98] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="eod-search-filter"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search customer name, cheque no, or UTR..."
                className="w-full pl-8 pr-8 py-1.5 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53] placeholder:text-[#627D98] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-[#627D98] hover:text-[#102A43]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Row 3: Transaction Type Multi-Select Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="Transaction Type Multi-Select Filter"
          >
            <button
              type="button"
              onClick={() => setSelectedTypes([])}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                selectedTypes.length === 0
                  ? 'bg-[#102A43] text-white border-[#102A43]'
                  : 'bg-[#F4F7FA] text-[#243B53] border-[#D9E2EC] hover:bg-white'
              }`}
            >
              <span>ALL CHQ</span>
              <span className="font-mono-num text-[10px] opacity-80">
                ({categoryCounts.ALL})
              </span>
            </button>

            {TX_TYPE_FILTERS.map((tab) => {
              const active = selectedTypes.includes(tab.id);
              const count = categoryCounts[tab.id];
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => toggleTypeFilter(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#176B87] text-white border-[#176B87]'
                      : 'bg-white text-[#243B53] border-[#D9E2EC] hover:bg-[#F4F7FA]'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono-num text-[10px] opacity-80">
                    ({count})
                  </span>
                </button>
              );
            })}
          </div>

          {hasCustomFilters && (
            <button
              type="button"
              onClick={resetAllFilters}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#176B87] hover:text-[#102A43] whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              <span>Reset to Today</span>
            </button>
          )}
        </div>
      </section>

      {exportNotice && (
        <div
          role="status"
          className="no-print px-4 py-2.5 bg-[#16A34A]/10 border border-[#16A34A]/30 rounded-md text-xs text-[#102A43] flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
            <span>{exportNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setExportNotice(null)}
            className="p-1 text-[#627D98] hover:text-[#102A43]"
            aria-label="Dismiss notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* =====================================================================
          SECTION 1: BANK-ACCOUNT-WISE DAILY CHEQUE SUMMARY TABLE
      ===================================================================== */}
      <section className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#D9E2EC] bg-[#102A43] text-white flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Landmark className="w-4 h-4 text-[#14B8A6]" aria-hidden="true" />
            <h2 className="text-sm font-semibold">
              1. Bank-Account-Wise Daily Cheque Summary ({formatIndianDate(effectiveFrom)}
              {effectiveTo !== effectiveFrom
                ? ` – ${formatIndianDate(effectiveTo)}`
                : ''}
              )
            </h2>
          </div>
          <span className="text-[11px] text-[#D9E2EC]">
            Cheque-Only Daily Summary · Deposited, PASS Cleared, RETURN &amp; Bounce Recovery
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#D9E2EC] bg-[#F4F7FA] text-[11px] font-semibold text-[#627D98]">
                <th className="py-2.5 px-4 whitespace-nowrap">
                  Bank Account
                </th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">
                  Cheques Deposited (Count &amp; ₹)
                </th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">
                  PASS / Cleared (Count &amp; ₹)
                </th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">
                  RETURN &amp; Charges (Count &amp; ₹)
                </th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">
                  Bounce Recovery (₹)
                </th>
                <th className="py-2.5 px-4 text-right whitespace-nowrap">
                  Net Cheque Realization (₹)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D9E2EC] font-mono-num">
              {filteredBankSnapshots.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="py-8 px-6 text-center font-sans text-xs text-[#627D98]"
                  >
                    No cheque-linked bank summary records found for the selected date/bank filter.
                  </td>
                </tr>
              ) : (
                filteredBankSnapshots.map((row) => {
                  const isCash = row.accountId === 'CASH';
                  const netChequeRealization =
                    row.clearedAmount +
                    row.transferAmount -
                    row.returnChargesAmount;
                  return (
                    <tr key={row.accountId} className="hover:bg-[#F4F7FA]/80">
                      <td className="py-3 px-4 font-sans">
                        <div className="font-semibold text-[#102A43] flex items-center gap-1.5">
                          {isCash ? (
                            <Wallet
                              className="w-3.5 h-3.5 text-[#176B87] shrink-0"
                              aria-hidden="true"
                            />
                          ) : (
                            <Building2
                              className="w-3.5 h-3.5 text-[#176B87] shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <span>{row.accountName}</span>
                        </div>
                        <div className="text-[10px] font-mono-num text-[#627D98] mt-0.5">
                          A/c {row.accountNumber}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="font-semibold text-[#102A43]">
                          {formatINR(row.depositedAmount)}
                        </div>
                        <div className="text-[10px] text-[#627D98]">
                          {row.depositedCount} chq
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="font-semibold text-[#16A34A]">
                          {formatINR(row.clearedAmount)}
                        </div>
                        <div className="text-[10px] text-[#627D98]">
                          {row.clearedCount} chq
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="font-semibold text-[#DC2626]">
                          {formatINR(row.returnedAmount)}
                        </div>
                        <div className="text-[10px] text-[#627D98]">
                          {row.returnedCount} chq · Chg {formatINR(row.returnChargesAmount)}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right">
                        <div className="font-semibold text-[#176B87]">
                          {formatINR(row.transferAmount)}
                        </div>
                        <div className="text-[10px] text-[#627D98]">
                          {row.transferCount} recovery txn
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div
                          className={`font-bold ${
                            netChequeRealization < 0
                              ? 'text-[#DC2626]'
                              : 'text-[#102A43]'
                          }`}
                        >
                          {formatINR(netChequeRealization)}
                        </div>
                        <div className="text-[10px] font-sans text-[#627D98]">
                          Passed + Recovery − Charges
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {filteredBankSnapshots.length > 1 && (
              <tfoot>
                <tr className="border-t-2 border-[#D9E2EC] bg-[#F4F7FA] font-mono-num font-bold text-[#102A43]">
                  <td className="py-2.5 px-4 font-sans text-xs">
                    Consolidated Total ({filteredBankSnapshots.length} Accounts)
                  </td>
                  <td className="py-2.5 px-3 text-right">
                    {formatINR(
                      filteredBankSnapshots.reduce(
                        (s, r) => s + r.depositedAmount,
                        0
                      )
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#16A34A]">
                    {formatINR(
                      filteredBankSnapshots.reduce(
                        (s, r) => s + r.clearedAmount,
                        0
                      )
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#DC2626]">
                    {formatINR(
                      filteredBankSnapshots.reduce(
                        (s, r) => s + r.returnedAmount,
                        0
                      )
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#176B87]">
                    {formatINR(
                      filteredBankSnapshots.reduce(
                        (s, r) => s + r.transferAmount,
                        0
                      )
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-right text-[#102A43]">
                    {formatINR(
                      filteredBankSnapshots.reduce(
                        (s, r) =>
                          s +
                          r.clearedAmount +
                          r.transferAmount -
                          r.returnChargesAmount,
                        0
                      )
                    )}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      {/* =====================================================================
          SECTION 2: DAILY CHEQUE TRANSACTION REGISTER
      ===================================================================== */}
      <section className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#D9E2EC] bg-[#F4F7FA] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#102A43]">
              2. Daily Cheque Transaction Register ({filteredTransactions.length})
            </h2>
            <p className="text-[11px] text-[#627D98]">
              Active Filter: {activeFilterSummary}
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs font-mono-num">
            <span className="font-semibold text-[#102A43]">
              Total: {formatINR(filteredTotalAmount)}
            </span>
            {filteredTotalPenalty > 0 && (
              <span className="font-semibold text-[#DC2626]">
                Penalty: {formatINR(filteredTotalPenalty)}
              </span>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#D9E2EC] bg-[#F4F7FA]/60 text-[11px] font-semibold text-[#627D98]">
                <th className="py-2.5 px-4 whitespace-nowrap">Date</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Type</th>
                <th className="py-2.5 px-3">Customer Name</th>
                {includeChequeNumber && (
                  <th className="py-2.5 px-3 whitespace-nowrap">CHQ No</th>
                )}
                <th className="py-2.5 px-3 whitespace-nowrap">Bank Account</th>
                <th className="py-2.5 px-3">Mode / UTR Ref</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">
                  Amount (₹)
                </th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">
                  Penalty (₹)
                </th>
                <th className="py-2.5 px-4">Status / Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D9E2EC]">
              {filteredTransactions.length === 0 ? (
                <tr>
                  <td
                    colSpan={includeChequeNumber ? 9 : 8}
                    className="py-10 px-6 text-center text-[#627D98]"
                  >
                    <div className="space-y-2">
                      <div>
                        No transactions matched the selected date range and filter criteria.
                      </div>
                      {hasCustomFilters && (
                        <button
                          type="button"
                          onClick={resetAllFilters}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#176B87] bg-[#F4F7FA] border border-[#D9E2EC] rounded-md hover:bg-white"
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          <span>Reset Filters to Today</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                filteredTransactions.map((row) => {
                  const badgeStyle =
                    row.txType === 'PASS'
                      ? 'bg-[#16A34A]/10 text-[#16A34A] border-[#16A34A]/30'
                      : row.txType === 'RETURN'
                      ? 'bg-[#DC2626]/10 text-[#DC2626] border-[#DC2626]/30'
                      : row.txType === 'BOUNCE_RECOVERY'
                      ? 'bg-[#176B87]/10 text-[#176B87] border-[#176B87]/30'
                      : row.txType === 'DEPOSITED'
                      ? 'bg-[#102A43]/10 text-[#102A43] border-[#102A43]/25'
                      : 'bg-[#F59E0B]/15 text-[#B45309] border-[#F59E0B]/35';

                  return (
                    <tr key={row.id} className="hover:bg-[#F4F7FA]/80">
                      <td className="py-2.5 px-4 font-mono-num text-[#243B53] whitespace-nowrap">
                        {formatIndianDate(row.txDate)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold tracking-wide ${badgeStyle}`}
                        >
                          {row.txType === 'BOUNCE_RECOVERY'
                            ? 'BOUNCE RECOVERY'
                            : row.txType}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-[#102A43]">
                        {row.customerName}
                      </td>
                      {includeChequeNumber && (
                        <td className="py-2.5 px-3 font-mono-num font-bold text-[#176B87] whitespace-nowrap">
                          {row.chequeNumber ? `#${row.chequeNumber}` : '—'}
                        </td>
                      )}
                      <td className="py-2.5 px-3 text-[#243B53] whitespace-nowrap">
                        {row.bankAccountName}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num text-[#243B53]">
                        {row.modeOrUtr}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-bold text-[#102A43] whitespace-nowrap">
                        {formatINR(row.amount)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num whitespace-nowrap">
                        {row.penaltyAmount > 0 ? (
                          <span className="font-semibold text-[#DC2626]">
                            {formatINR(row.penaltyAmount)}
                          </span>
                        ) : (
                          <span className="text-[#627D98]">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-[#243B53]">
                        {row.statusRemarks}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-[#D9E2EC] bg-[#F4F7FA] text-xs font-bold text-[#102A43]">
                <td
                  colSpan={includeChequeNumber ? 6 : 5}
                  className="py-3 px-4"
                >
                  Filtered Register Total:{' '}
                  <span className="font-mono-num">
                    {filteredTransactions.length}
                  </span>{' '}
                  {filteredTransactions.length === 1
                    ? 'Transaction'
                    : 'Transactions'}
                </td>
                <td className="py-3 px-3 text-right font-mono-num whitespace-nowrap">
                  {formatINR(filteredTotalAmount)}
                </td>
                <td className="py-3 px-3 text-right font-mono-num text-[#DC2626] whitespace-nowrap">
                  {filteredTotalPenalty > 0
                    ? formatINR(filteredTotalPenalty)
                    : '—'}
                </td>
                <td className="py-3 px-4 text-[11px] font-normal text-[#627D98]">
                  Dynamically updated with active filters
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* =====================================================================
          SECTION 3: HIGH-PRIORITY RETURN & PENDING ALERTS
      ===================================================================== */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#102A43]">
              3. High-Priority Return &amp; Pending Alerts
            </h2>
            <p className="text-[11px] text-[#627D98]">
              Actionable exceptions across 1st-installment defaults, repeat presentations, uncollected memos, stale clearing (&gt;3 working days), and missing Net Banking UTRs
            </p>
          </div>
          <span className="font-mono-num text-xs font-semibold text-[#DC2626]">
            {combinedAlertsForPdf.length} Active Alert(s)
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Alert 1: 1st-Due Bounce Alerts */}
          <div className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className="w-4 h-4 text-[#DC2626]"
                  aria-hidden="true"
                />
                <h3 className="text-xs font-semibold text-[#102A43]">
                  1st-Due Bounce Alerts (Installment #1 Defaults)
                </h3>
              </div>
              <span className="font-mono-num text-xs font-bold text-[#DC2626]">
                {firstDueBounceAlerts.length}
              </span>
            </div>
            <div className="divide-y divide-[#D9E2EC] text-xs">
              {firstDueBounceAlerts.length === 0 ? (
                <div className="p-4 text-[#627D98]">
                  No 1st-installment bounce alerts in active bank scope.
                </div>
              ) : (
                firstDueBounceAlerts.map((chq) => (
                  <div
                    key={`1st-${chq.id}`}
                    className="px-4 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#102A43] truncate">
                        {chq.partyName}
                      </div>
                      <div className="text-[11px] text-[#627D98] font-mono-num">
                        {includeChequeNumber ? `Chq #${chq.chequeNumber} · ` : ''}
                        {formatIndianDate(chq.bouncedDate || chq.chequeDate)} ·{' '}
                        <span className="text-[#DC2626]">
                          {chq.bounceReason || 'Dishonoured'}
                        </span>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono-num font-bold text-[#102A43]">
                        {formatINR(chq.amount)}
                      </div>
                      {chq.status === 'Returned / Bounced' && onOpenRecoveryModal ? (
                        <button
                          type="button"
                          onClick={() => onOpenRecoveryModal(company.id, chq)}
                          className="mt-0.5 text-[11px] font-semibold text-[#176B87] hover:underline"
                        >
                          Settle / Recover
                        </button>
                      ) : (
                        <div className="text-[10px] text-[#627D98]">
                          {chq.status}
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Alert 2: Repeat Bounces (2+ Presentations) */}
          <div className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-[#B45309]" aria-hidden="true" />
                <h3 className="text-xs font-semibold text-[#102A43]">
                  Repeat Bounces (2+ Presentations)
                </h3>
              </div>
              <span className="font-mono-num text-xs font-bold text-[#B45309]">
                {repeatBounceAlerts.length}
              </span>
            </div>
            <div className="divide-y divide-[#D9E2EC] text-xs">
              {repeatBounceAlerts.length === 0 ? (
                <div className="p-4 text-[#627D98]">
                  No repeat-bounce cheques (2+ presentations) flagged.
                </div>
              ) : (
                repeatBounceAlerts.map((chq) => {
                  const pCount = chq.presentationCount || 1;
                  const locked =
                    chq.maxPresentationsReached ||
                    pCount >= maxPresentationsAllowed;
                  return (
                    <div
                      key={`rep-${chq.id}`}
                      className="px-4 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#102A43] truncate">
                          {chq.partyName}
                        </div>
                        <div className="text-[11px] text-[#627D98] font-mono-num">
                          {includeChequeNumber ? `Chq #${chq.chequeNumber} · ` : ''}
                          Pres #{pCount}/{maxPresentationsAllowed}
                          {locked ? ' · RE-DEPOSIT LOCKED' : ''}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono-num font-bold text-[#102A43]">
                          {formatINR(chq.amount)}
                        </div>
                        <div className="text-[10px] text-[#DC2626]">
                          {chq.bounceReason || chq.status}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Alert 3: Uncollected Physical Return Memos */}
          <div className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Landmark
                  className="w-4 h-4 text-[#176B87]"
                  aria-hidden="true"
                />
                <h3 className="text-xs font-semibold text-[#102A43]">
                  Uncollected Physical Return Memos
                </h3>
              </div>
              <span className="font-mono-num text-xs font-bold text-[#DC2626]">
                {uncollectedMemos.length}
              </span>
            </div>
            <div className="divide-y divide-[#D9E2EC] text-xs">
              {uncollectedMemos.length === 0 ? (
                <div className="p-4 text-[#627D98]">
                  All bounced cheque return memos have been collected from bank branches.
                </div>
              ) : (
                uncollectedMemos.map(({ cheque, bankLabel, daysPending }) => (
                  <div
                    key={`memo-${cheque.id}`}
                    className="px-4 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#102A43] truncate">
                        {cheque.partyName}
                      </div>
                      <div className="text-[11px] text-[#627D98]">
                        {includeChequeNumber ? (
                          <span className="font-mono-num font-semibold text-[#176B87]">
                            #{cheque.chequeNumber} ·{' '}
                          </span>
                        ) : null}
                        {bankLabel} ·{' '}
                        <span className="font-mono-num font-semibold text-[#B45309]">
                          {daysPending}d pending pickup
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="font-mono-num font-bold text-[#102A43]">
                        {formatINR(cheque.amount)}
                      </span>
                      <button
                        type="button"
                        onClick={() => onQuickCollectMemo(company.id, cheque)}
                        className="px-2 py-1 text-[11px] font-semibold text-[#16A34A] bg-[#16A34A]/10 border border-[#16A34A]/30 rounded hover:bg-[#16A34A]/20 whitespace-nowrap"
                      >
                        Mark Collected
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Alert 4: Pending Clearing (> 3 working days) & ON_HOLD_NETBANKING Missing UTRs */}
          <div className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#B45309]" aria-hidden="true" />
                <h3 className="text-xs font-semibold text-[#102A43]">
                  Pending Clearing (&gt;3 Working Days) &amp; Hold Missing UTRs
                </h3>
              </div>
              <span className="font-mono-num text-xs font-bold text-[#B45309]">
                {pendingClearingOver3Days.length + holdMissingUtrDues.length}
              </span>
            </div>
            <div className="divide-y divide-[#D9E2EC] text-xs">
              {pendingClearingOver3Days.length === 0 &&
              holdMissingUtrDues.length === 0 ? (
                <div className="p-4 text-[#627D98]">
                  No stale clearing items (&gt;3 working days) or pending ON_HOLD_NETBANKING UTRs due up to {formatIndianDate(effectiveTo)}.
                </div>
              ) : (
                <>
                  {pendingClearingOver3Days.map((p) => (
                    <div
                      key={`p3d-${p.cheque.id}`}
                      className="px-4 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#102A43] truncate">
                          {p.cheque.partyName}{' '}
                          <span className="text-[10px] font-semibold text-[#B45309]">
                            · Clearing Delay ({p.workingDays} working days)
                          </span>
                        </div>
                        <div className="text-[11px] text-[#627D98] font-mono-num">
                          {includeChequeNumber
                            ? `Chq #${p.cheque.chequeNumber} · `
                            : ''}
                          {p.bankName} · Dep {formatIndianDate(p.depositDate)}
                        </div>
                      </div>
                      <span className="font-mono-num font-bold text-[#102A43] shrink-0">
                        {formatINR(p.cheque.amount)}
                      </span>
                    </div>
                  ))}
                  {holdMissingUtrDues.map((h) => (
                    <div
                      key={`hdu-${h.itemId}`}
                      className="px-4 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#102A43] truncate">
                          {h.customerName}{' '}
                          <span className="text-[10px] font-semibold text-[#176B87]">
                            · ON_HOLD_NETBANKING (Missing UTR)
                          </span>
                        </div>
                        <div className="text-[11px] text-[#627D98]">
                          {includeChequeNumber ? (
                            <span className="font-mono-num">
                              Leaf #{h.chequeNumber} ·{' '}
                            </span>
                          ) : null}
                          Due {formatIndianDate(h.dueDate)} · {h.holdReason}
                        </div>
                      </div>
                      <span className="font-mono-num font-bold text-[#102A43] shrink-0">
                        {formatINR(h.amount)}
                      </span>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* =====================================================================
          SECTION 4: EOD SIGN-OFF & AUDIT LOCK
      ===================================================================== */}
      <section className="no-print bg-white border border-[#D9E2EC] rounded-lg p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`w-9 h-9 rounded-md flex items-center justify-center shrink-0 ${
                latestClosureForRange
                  ? 'bg-[#16A34A]/15 text-[#16A34A]'
                  : 'bg-[#102A43] text-[#14B8A6]'
              }`}
            >
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#102A43]">
                4. EOD Sign-Off &amp; Audit Lock
              </h2>
              {latestClosureForRange ? (
                <p className="text-xs text-[#16A34A] font-medium mt-0.5">
                  Locked by <strong>{latestClosureForRange.closedBy}</strong> on{' '}
                  <span className="font-mono-num">
                    {new Date(latestClosureForRange.closedAt).toLocaleString(
                      'en-IN'
                    )}
                  </span>{' '}
                  ({latestClosureForRange.filteredTransactionCount} txns ·{' '}
                  <span className="font-mono-num">
                    {formatINR(latestClosureForRange.filteredTotalAmount)}
                  </span>
                  )
                </p>
              ) : (
                <p className="text-xs text-[#627D98] mt-0.5">
                  Admin / Checker sign-off records a permanent EOD_REPORT_CLOSED snapshot in the Master Audit Log with timestamp and closing balances.
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {currentUserRole !== 'Admin' ? (
              <span className="text-xs text-[#B45309] font-medium">
                Admin / Checker role required to Close &amp; Lock EOD
              </span>
            ) : null}
            <button
              type="button"
              disabled={currentUserRole !== 'Admin'}
              onClick={() => setShowLockConfirm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#102A43] rounded-md hover:bg-[#176B87] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5 text-[#14B8A6]" aria-hidden="true" />
              <span>
                {latestClosureForRange
                  ? 'Re-Sign & Lock EOD'
                  : 'Close & Lock EOD'}
              </span>
            </button>
          </div>
        </div>

        {showLockConfirm && currentUserRole === 'Admin' && (
          <div className="pt-4 border-t border-[#D9E2EC] flex flex-col sm:flex-row sm:items-end gap-3">
            <div className="flex-1">
              <label
                htmlFor="eod-lock-remarks"
                className="block text-[11px] font-medium text-[#243B53] mb-1"
              >
                Checker / Admin Closing Sign-Off Remarks (Logged to Master Audit Trail)
              </label>
              <input
                id="eod-lock-remarks"
                type="text"
                value={lockRemarks}
                onChange={(e) => setLockRemarks(e.target.value)}
                placeholder="e.g., All bank statements tallied; physical return memos assigned for pickup."
                className="w-full px-3 py-1.5 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#102A43] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
              />
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowLockConfirm(false)}
                className="px-3.5 py-1.5 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmLockEod}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488]"
              >
                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Confirm &amp; Record EOD_REPORT_CLOSED ({currentActorName})</span>
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

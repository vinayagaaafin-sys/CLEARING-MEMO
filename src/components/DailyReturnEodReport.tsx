import React, { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardList,
  FileSpreadsheet,
  Landmark,
  Lock,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { ChequeEntry, CompanyWorkspace } from '../types/treasury';
import { daysDiffIso } from '../utils/bankHolidays';
import { getCustomerKey } from '../utils/customerHelpers';
import { formatIndianDate, formatINR } from '../utils/indianCurrency';

interface DailyReturnEodReportProps {
  companies: CompanyWorkspace[];
  activeCompany: CompanyWorkspace;
  companyScope: 'active' | 'all';
  onOpenRecoveryModal: (companyId: string, cheque: ChequeEntry) => void;
  onQuickCollectMemo: (companyId: string, cheque: ChequeEntry) => void;
}

interface ScopedChequeItem {
  companyId: string;
  companyName: string;
  maxPresentationsAllowed: number;
  cheque: ChequeEntry;
  depositBankName: string;
  depositBranch: string;
  upcomingPdcCount: number;
  customerFirstDueFlagged: boolean;
}

interface RecoveryRowItem {
  id: string;
  companyName: string;
  paymentDate: string;
  chequeNumber: string;
  partyName: string;
  mode: string;
  utrRef: string;
  receivingBankName: string;
  principalAmount: number;
  penaltyAmount: number;
  sourceLabel: string;
}

export function DailyReturnEodReport({
  companies,
  activeCompany,
  companyScope,
  onOpenRecoveryModal,
  onQuickCollectMemo,
}: DailyReturnEodReportProps) {
  const todayIso = useMemo(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }, []);

  const [reportDate, setReportDate] = useState(todayIso);
  const [dateScope, setDateScope] = useState<'date' | 'all'>('all');
  const [bankFilterId, setBankFilterId] = useState<string>('ALL');
  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const scopedCompanies = useMemo(
    () => (companyScope === 'all' ? companies : [activeCompany]),
    [companyScope, companies, activeCompany]
  );

  // Scoped bank accounts for filter selector
  const filterBankOptions = useMemo(() => {
    const list: { id: string; label: string }[] = [];
    for (const comp of scopedCompanies) {
      for (const acc of comp.bankAccounts) {
        list.push({
          id: acc.id,
          label:
            companyScope === 'all'
              ? `${comp.profile.companyName.split(' ')[0]} · ${acc.bankName} (${acc.accountNumber.slice(-4)})`
              : `${acc.bankName} (${acc.accountNumber.slice(-4)})`,
        });
      }
    }
    return list;
  }, [scopedCompanies, companyScope]);

  // All returned / bounce-history cheques in scope
  const allBounceCheques: ScopedChequeItem[] = useMemo(() => {
    const out: ScopedChequeItem[] = [];
    for (const comp of scopedCompanies) {
      const bankMap = new Map(comp.bankAccounts.map((b) => [b.id, b]));
      const customerMap = new Map(
        (comp.customers || []).map((c) => [
          getCustomerKey(c.customerCode, c.partyName),
          c,
        ])
      );
      const maxPres = comp.profile.maxPresentationsAllowed ?? 2;

      for (const chq of comp.cheques) {
        if (
          chq.status !== 'Returned / Bounced' &&
          !chq.hasBounceHistory &&
          !chq.bouncedDate
        ) {
          continue;
        }
        if (
          bankFilterId !== 'ALL' &&
          chq.companyBankAccountId !== bankFilterId
        ) {
          continue;
        }
        const bank = bankMap.get(chq.companyBankAccountId) || comp.bankAccounts[0];
        const cKey = getCustomerKey(chq.customerCode, chq.partyName);
        const custProfile = customerMap.get(cKey);
        const upcomingPdcCount = (comp.chequeSchedules || [])
          .filter((s) => getCustomerKey(s.customerCode, s.customerName) === cKey)
          .reduce(
            (sum, s) =>
              sum +
              (s.cheques || []).filter(
                (i) => i.status === 'Scheduled' || i.status === 'ON_HOLD_NETBANKING'
              ).length,
            0
          );

        out.push({
          companyId: comp.id,
          companyName: comp.profile.companyName,
          maxPresentationsAllowed: maxPres,
          cheque: chq,
          depositBankName: bank?.bankName || 'Deposit Bank',
          depositBranch: bank?.branchName || 'Main Branch',
          upcomingPdcCount,
          customerFirstDueFlagged: Boolean(custProfile?.firstDueBounceFlagged),
        });
      }
    }
    return out.sort((a, b) =>
      (b.cheque.bouncedDate || b.cheque.chequeDate).localeCompare(
        a.cheque.bouncedDate || a.cheque.chequeDate
      )
    );
  }, [scopedCompanies, bankFilterId]);

  const matchesDate = (isoDate?: string) => {
    if (dateScope === 'all') return true;
    return (isoDate || '').slice(0, 10) === reportDate;
  };

  // Section 1: Fresh Returns (1st presentation bounces)
  const freshReturns = useMemo(
    () =>
      allBounceCheques.filter(
        (r) =>
          (r.cheque.presentationCount || 1) === 1 &&
          matchesDate(r.cheque.bouncedDate || r.cheque.chequeDate)
      ),
    [allBounceCheques, dateScope, reportDate]
  );

  // Section 2: 1st-Installment Defaults
  const firstInstallmentDefaults = useMemo(
    () =>
      allBounceCheques.filter(
        (r) =>
          r.cheque.installmentNumber === 1 &&
          matchesDate(r.cheque.bouncedDate || r.cheque.chequeDate)
      ),
    [allBounceCheques, dateScope, reportDate]
  );

  // Section 3: Repeat Bounces (presentationCount >= 2)
  const repeatBounces = useMemo(
    () =>
      allBounceCheques.filter(
        (r) =>
          (r.cheque.presentationCount || 1) >= 2 &&
          matchesDate(r.cheque.bouncedDate || r.cheque.chequeDate)
      ),
    [allBounceCheques, dateScope, reportDate]
  );

  // Section 4: Uncollected Physical Return Memos
  const uncollectedMemos = useMemo(
    () =>
      allBounceCheques.filter(
        (r) =>
          r.cheque.status === 'Returned / Bounced' &&
          (r.cheque.bankCollectionStatus || 'Pending Collection') ===
            'Pending Collection'
      ),
    [allBounceCheques]
  );

  // Section 5: Same-Day Net Banking / UPI / Cash Recoveries & On-Hold Settlements
  const recoveryRows: RecoveryRowItem[] = useMemo(() => {
    const rows: RecoveryRowItem[] = [];
    for (const comp of scopedCompanies) {
      const bankMap = new Map(comp.bankAccounts.map((b) => [b.id, b]));
      for (const chq of comp.cheques) {
        if (
          bankFilterId !== 'ALL' &&
          chq.companyBankAccountId !== bankFilterId
        ) {
          continue;
        }
        for (const p of chq.recoveryPayments || []) {
          if (p.mode === 'Replacement Cheque') continue;
          if (dateScope === 'date' && p.paymentDate !== reportDate) continue;
          const recBankId = p.receivingBankAccountId || chq.companyBankAccountId;
          const recBankName =
            recBankId === 'CASH'
              ? 'Cash Book'
              : bankMap.get(recBankId)?.bankName || 'Company Bank';
          rows.push({
            id: p.id,
            companyName: comp.profile.companyName,
            paymentDate: p.paymentDate,
            chequeNumber: `#${chq.chequeNumber}`,
            partyName: chq.partyName,
            mode: p.mode,
            utrRef: p.refNumber || '—',
            receivingBankName: recBankName,
            principalAmount: p.principalAmount ?? p.amount,
            penaltyAmount: p.penaltyAmount ?? p.bounceChargesCollected ?? 0,
            sourceLabel: 'Bounce Recovery',
          });
        }
      }

      // Include ON_HOLD_NETBANKING schedules settled via Net Banking
      for (const sch of comp.chequeSchedules || []) {
        for (const item of sch.cheques || []) {
          if (item.status !== 'RECEIVED_VIA_NETBANKING' || !item.settlementDate) {
            continue;
          }
          const settledIso = item.settlementDate.slice(0, 10);
          if (dateScope === 'date' && settledIso !== reportDate) continue;
          const recBankId =
            item.settlementBankAccountId || sch.companyBankAccountId;
          if (bankFilterId !== 'ALL' && recBankId !== bankFilterId) continue;
          const recBankName =
            recBankId === 'CASH'
              ? 'Cash Book'
              : (recBankId && bankMap.get(recBankId)?.bankName) || 'Company Bank';
          rows.push({
            id: `sch-${item.id}`,
            companyName: comp.profile.companyName,
            paymentDate: settledIso,
            chequeNumber: `#${item.chequeNumber}${
              item.dueNumber ? ` (Inst ${item.dueNumber})` : ''
            }`,
            partyName: sch.customerName,
            mode: item.settlementMode || 'NEFT',
            utrRef: item.settlementUtr || '—',
            receivingBankName: recBankName,
            principalAmount: item.amount,
            penaltyAmount: 0,
            sourceLabel: 'PDC Hold Settled',
          });
        }
      }
    }
    return rows.sort((a, b) => b.paymentDate.localeCompare(a.paymentDate));
  }, [scopedCompanies, bankFilterId, dateScope, reportDate]);

  // Multi-Bank EOD Closing Balance Check
  const eodBankRows = useMemo(() => {
    const list: {
      key: string;
      companyName: string;
      accountName: string;
      accountNumber: string;
      openingBeforeDate: number;
      clearedToday: number;
      nbRecoveriesToday: number;
      otherCreditsToday: number;
      debitsAndReversalsToday: number;
      systemClosingEod: number;
      pendingInClearingCount: number;
      pendingInClearingAmount: number;
      lastStmtClosing?: number;
      lastStmtDate?: string;
      variance?: number;
    }[] = [];

    for (const comp of scopedCompanies) {
      const entries = comp.dayBookEntries || [];
      const bankAccountsList = comp.bankAccounts.filter(
        (acc) => bankFilterId === 'ALL' || acc.id === bankFilterId
      );

      for (const acc of bankAccountsList) {
        const accEntries = entries.filter(
          (e) => e.companyBankAccountId === acc.id
        );
        const beforeEntries = accEntries.filter((e) => e.txDate < reportDate);
        const todayEntries = accEntries.filter((e) => e.txDate === reportDate);

        const openingBeforeDate =
          (acc.openingBalance ?? 0) +
          beforeEntries.reduce(
            (s, e) => s + (e.direction === 'CR' ? e.amount : -e.amount),
            0
          );

        let clearedToday = 0;
        let nbRecoveriesToday = 0;
        let otherCreditsToday = 0;
        let debitsAndReversalsToday = 0;

        for (const e of todayEntries) {
          if (e.direction === 'CR') {
            if (e.source === 'CLEARED_CHEQUE') {
              clearedToday += e.amount;
            } else if (
              e.source === 'BOUNCE_RECOVERY_NETBANKING' ||
              e.source === 'BOUNCE_PENALTY_RECOVERY' ||
              e.source === 'PDC_HOLD_NETBANKING'
            ) {
              nbRecoveriesToday += e.amount;
            } else {
              otherCreditsToday += e.amount;
            }
          } else {
            debitsAndReversalsToday += e.amount;
          }
        }

        const systemClosingEod =
          openingBeforeDate +
          clearedToday +
          nbRecoveriesToday +
          otherCreditsToday -
          debitsAndReversalsToday;

        const pendingCheques = comp.cheques.filter(
          (c) =>
            c.companyBankAccountId === acc.id &&
            (c.status === 'Draft' || c.status === 'Submitted to Bank')
        );
        const pendingInClearingAmount = pendingCheques.reduce(
          (s, c) => s + c.amount,
          0
        );

        const variance =
          acc.statementClosingBalance !== undefined
            ? Number((systemClosingEod - acc.statementClosingBalance).toFixed(2))
            : undefined;

        list.push({
          key: `${comp.id}-${acc.id}`,
          companyName: comp.profile.companyName,
          accountName: acc.bankName,
          accountNumber: acc.accountNumber,
          openingBeforeDate,
          clearedToday,
          nbRecoveriesToday,
          otherCreditsToday,
          debitsAndReversalsToday,
          systemClosingEod,
          pendingInClearingCount: pendingCheques.length,
          pendingInClearingAmount,
          lastStmtClosing: acc.statementClosingBalance,
          lastStmtDate: acc.statementClosingDate,
          variance,
        });
      }

      if (bankFilterId === 'ALL' || bankFilterId === 'CASH') {
        const cashEntries = entries.filter(
          (e) => e.companyBankAccountId === 'CASH'
        );
        const beforeCash = cashEntries.filter((e) => e.txDate < reportDate);
        const todayCash = cashEntries.filter((e) => e.txDate === reportDate);
        const openingBeforeDate = beforeCash.reduce(
          (s, e) => s + (e.direction === 'CR' ? e.amount : -e.amount),
          0
        );
        const nbRecoveriesToday = todayCash
          .filter(
            (e) =>
              e.direction === 'CR' &&
              (e.source === 'BOUNCE_RECOVERY_CASH' ||
                e.source === 'BOUNCE_PENALTY_RECOVERY')
          )
          .reduce((s, e) => s + e.amount, 0);
        const otherCreditsToday = todayCash
          .filter(
            (e) =>
              e.direction === 'CR' &&
              e.source !== 'BOUNCE_RECOVERY_CASH' &&
              e.source !== 'BOUNCE_PENALTY_RECOVERY'
          )
          .reduce((s, e) => s + e.amount, 0);
        const debitsAndReversalsToday = todayCash
          .filter((e) => e.direction === 'DR')
          .reduce((s, e) => s + e.amount, 0);
        const systemClosingEod =
          openingBeforeDate +
          nbRecoveriesToday +
          otherCreditsToday -
          debitsAndReversalsToday;

        list.push({
          key: `${comp.id}-CASH`,
          companyName: comp.profile.companyName,
          accountName: 'Cash Book (Petty & Bounce Cash)',
          accountNumber: 'CASH',
          openingBeforeDate,
          clearedToday: 0,
          nbRecoveriesToday,
          otherCreditsToday,
          debitsAndReversalsToday,
          systemClosingEod,
          pendingInClearingCount: 0,
          pendingInClearingAmount: 0,
        });
      }
    }
    return list;
  }, [scopedCompanies, bankFilterId, reportDate]);

  const handleExportEodWorkbook = () => {
    const wb = XLSX.utils.book_new();

    const eodSheetRows = eodBankRows.map((b) => ({
      Company: b.companyName,
      'Bank / Cash Book': b.accountName,
      'Account No': b.accountNumber,
      [`Opening (Before ${formatIndianDate(reportDate)})`]: Number(
        b.openingBeforeDate.toFixed(2)
      ),
      'Cleared Cheques Today (CR)': Number(b.clearedToday.toFixed(2)),
      'NB / Cash Recoveries Today (CR)': Number(b.nbRecoveriesToday.toFixed(2)),
      'Other Credits Today (CR)': Number(b.otherCreditsToday.toFixed(2)),
      'Reversals / Charges / Payments Today (DR)': Number(
        b.debitsAndReversalsToday.toFixed(2)
      ),
      'System Book Closing (EOD)': Number(b.systemClosingEod.toFixed(2)),
      'Pending in Bank Clearing (Chqs)': b.pendingInClearingCount,
      'Pending Clearing Value (INR)': Number(
        b.pendingInClearingAmount.toFixed(2)
      ),
      'Last Stmt Closing (INR)':
        b.lastStmtClosing !== undefined
          ? Number(b.lastStmtClosing.toFixed(2))
          : '—',
      'EOD Variance':
        b.variance !== undefined ? Number(b.variance.toFixed(2)) : '—',
    }));

    const mapChequeRow = (r: ScopedChequeItem) => ({
      Company: r.companyName,
      'Cheque No': r.cheque.chequeNumber,
      'Installment #': r.cheque.installmentNumber ?? '—',
      'Presentation #': r.cheque.presentationCount || 1,
      'Party Name': r.cheque.partyName,
      'Deposit Bank': r.depositBankName,
      'Bounced Date': formatIndianDate(
        r.cheque.bouncedDate || r.cheque.chequeDate
      ),
      'Return Reason': r.cheque.bounceReason || '—',
      'Amount (INR)': Number(r.cheque.amount.toFixed(2)),
      Status: r.cheque.status,
      'Memo Collection':
        r.cheque.bankCollectionStatus || 'Pending Collection',
    });

    const recoverySheetRows = recoveryRows.map((r) => ({
      Company: r.companyName,
      Date: formatIndianDate(r.paymentDate),
      Source: r.sourceLabel,
      'Cheque / Inst': r.chequeNumber,
      'Party Name': r.partyName,
      Mode: r.mode,
      'UTR / Receipt': r.utrRef,
      'Receiving Bank': r.receivingBankName,
      'Principal (INR)': Number(r.principalAmount.toFixed(2)),
      'Penalty (INR)': Number(r.penaltyAmount.toFixed(2)),
      'Total (INR)': Number((r.principalAmount + r.penaltyAmount).toFixed(2)),
    }));

    const appendSheet = (rows: Record<string, unknown>[], name: string) => {
      const ws = XLSX.utils.json_to_sheet(
        rows.length > 0 ? rows : [{ Note: `No records for ${name}` }]
      );
      XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
    };

    appendSheet(eodSheetRows, 'Multi-Bank EOD Balance');
    appendSheet(freshReturns.map(mapChequeRow), 'Fresh Returns');
    appendSheet(
      firstInstallmentDefaults.map(mapChequeRow),
      '1st-Due Defaults'
    );
    appendSheet(repeatBounces.map(mapChequeRow), 'Repeat Bounces');
    appendSheet(uncollectedMemos.map(mapChequeRow), 'Uncollected Memos');
    appendSheet(recoverySheetRows, 'Same-Day NB Recoveries');

    const filename = `ClearLedger_Daily_Return_EOD_${reportDate}.xlsx`;
    XLSX.writeFile(wb, filename);
    setExportMsg(filename);
    setTimeout(() => setExportMsg(null), 5000);
  };

  const sumAmount = (items: ScopedChequeItem[]) =>
    items.reduce((s, r) => s + r.cheque.amount, 0);
  const totalRecoveryPrincipal = recoveryRows.reduce(
    (s, r) => s + r.principalAmount,
    0
  );
  const totalRecoveryPenalty = recoveryRows.reduce(
    (s, r) => s + r.penaltyAmount,
    0
  );

  return (
    <div className="space-y-6">
      {/* Report Filter Bar */}
      <section className="no-print bg-white border border-[#D9E2EC] rounded-lg p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <ClipboardList className="w-4 h-4 text-[#176B87]" />
            <div>
              <h2 className="text-sm font-semibold text-[#102A43]">
                Daily Return Full Report &amp; Multi-Bank EOD Check
              </h2>
              <p className="text-[11px] text-[#627D98]">
                Categorized dishonour buckets + per-bank EOD closing reconciliation
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <label className="text-[#627D98] font-medium">EOD Date:</label>
            <input
              type="date"
              value={reportDate}
              onChange={(e) => setReportDate(e.target.value)}
              className="px-2.5 py-1.5 font-mono-num text-xs border border-[#D9E2EC] rounded-md bg-white text-[#102A43]"
            />
          </div>

          <div className="flex p-0.5 bg-[#F4F7FA] border border-[#D9E2EC] rounded-md text-[11px]">
            <button
              type="button"
              onClick={() => setDateScope('date')}
              className={`px-2.5 py-1 rounded font-medium ${
                dateScope === 'date'
                  ? 'bg-white text-[#102A43] font-semibold shadow-2xs'
                  : 'text-[#627D98] hover:text-[#102A43]'
              }`}
            >
              Selected Date Only
            </button>
            <button
              type="button"
              onClick={() => setDateScope('all')}
              className={`px-2.5 py-1 rounded font-medium ${
                dateScope === 'all'
                  ? 'bg-white text-[#102A43] font-semibold shadow-2xs'
                  : 'text-[#627D98] hover:text-[#102A43]'
              }`}
            >
              All Active / Unresolved
            </button>
          </div>

          <select
            aria-label="Filter report by bank account"
            value={bankFilterId}
            onChange={(e) => setBankFilterId(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53]"
          >
            <option value="ALL">All Bank Accounts + Cash Book</option>
            {filterBankOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
            <option value="CASH">Cash Book Only</option>
          </select>
        </div>

        <button
          type="button"
          onClick={handleExportEodWorkbook}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488] transition-colors whitespace-nowrap shrink-0"
        >
          <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Export Full EOD Report (.xlsx)</span>
        </button>
      </section>

      {exportMsg && (
        <div className="px-4 py-2.5 bg-[#16A34A]/10 border border-[#16A34A]/30 rounded-md text-xs text-[#102A43] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
          <span>
            Exported multi-sheet EOD workbook:{' '}
            <strong className="font-mono-num">{exportMsg}</strong>
          </span>
        </div>
      )}

      {/* 5-Bucket Summary Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 bg-white border border-[#D9E2EC] rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-[#D9E2EC] shadow-xs">
        <div className="p-4">
          <div className="text-[11px] font-medium text-[#627D98]">
            1. Fresh Returns (1st Pres.)
          </div>
          <div className="mt-1 text-lg font-bold font-mono-num text-[#102A43]">
            {formatINR(sumAmount(freshReturns))}
          </div>
          <div className="text-[11px] font-mono-num text-[#DC2626] mt-0.5">
            {freshReturns.length} Cheque(s)
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-medium text-[#627D98]">
            2. 1st-Installment Defaults
          </div>
          <div className="mt-1 text-lg font-bold font-mono-num text-[#DC2626]">
            {formatINR(sumAmount(firstInstallmentDefaults))}
          </div>
          <div className="text-[11px] font-mono-num text-[#DC2626] mt-0.5">
            {firstInstallmentDefaults.length} Default(s) Flagged
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-medium text-[#627D98]">
            3. Repeat Bounces (≥ 2x)
          </div>
          <div className="mt-1 text-lg font-bold font-mono-num text-[#B45309]">
            {formatINR(sumAmount(repeatBounces))}
          </div>
          <div className="text-[11px] font-mono-num text-[#B45309] mt-0.5">
            {repeatBounces.length} Repeat Cheque(s)
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-medium text-[#627D98]">
            4. Uncollected Return Memos
          </div>
          <div className="mt-1 text-lg font-bold font-mono-num text-[#102A43]">
            {formatINR(sumAmount(uncollectedMemos))}
          </div>
          <div className="text-[11px] font-mono-num text-[#B45309] mt-0.5">
            {uncollectedMemos.length} Pending Pickup
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-medium text-[#627D98]">
            5. NB / Cash Recoveries
          </div>
          <div className="mt-1 text-lg font-bold font-mono-num text-[#16A34A]">
            {formatINR(totalRecoveryPrincipal + totalRecoveryPenalty)}
          </div>
          <div className="text-[11px] font-mono-num text-[#16A34A] mt-0.5">
            {recoveryRows.length} Receipt(s) · Pen: {formatINR(totalRecoveryPenalty)}
          </div>
        </div>
      </section>

      {/* Multi-Bank EOD Closing Balance Check */}
      <section className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden shadow-xs">
        <div className="px-5 py-3.5 border-b border-[#D9E2EC] bg-[#102A43] text-white flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Landmark className="w-4 h-4 text-[#14B8A6]" aria-hidden="true" />
            <h3 className="text-sm font-semibold">
              Multi-Bank EOD Closing Balance Check ({formatIndianDate(reportDate)})
            </h3>
          </div>
          <span className="text-[11px] text-[#D9E2EC]">
            Separate ledger balance across every configured bank account &amp; Cash Book
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#D9E2EC] bg-[#F4F7FA] text-[11px] font-semibold text-[#627D98]">
                <th className="py-2.5 px-4">Bank Account / Cash Book</th>
                <th className="py-2.5 px-3 text-right">Opening (₹)</th>
                <th className="py-2.5 px-3 text-right">(+) Cleared Today</th>
                <th className="py-2.5 px-3 text-right">(+) NB/Cash Rec.</th>
                <th className="py-2.5 px-3 text-right">(+) Other CR</th>
                <th className="py-2.5 px-3 text-right">(-) DR / Reversals</th>
                <th className="py-2.5 px-3 text-right">System Closing (EOD)</th>
                <th className="py-2.5 px-3 text-right">Pending Clearing</th>
                <th className="py-2.5 px-4 text-right">Last Stmt / Diff</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D9E2EC] font-mono-num">
              {eodBankRows.map((row) => (
                <tr key={row.key} className="hover:bg-[#F4F7FA]/80">
                  <td className="py-2.5 px-4 font-sans">
                    <div className="font-semibold text-[#102A43]">
                      {row.accountName}
                    </div>
                    <div className="text-[10px] font-mono-num text-[#627D98]">
                      A/c {row.accountNumber}
                      {companyScope === 'all' ? ` · ${row.companyName}` : ''}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#243B53]">
                    {formatINR(row.openingBeforeDate)}
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#16A34A]">
                    {formatINR(row.clearedToday)}
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#176B87] font-semibold">
                    {formatINR(row.nbRecoveriesToday)}
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#627D98]">
                    {formatINR(row.otherCreditsToday)}
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#DC2626]">
                    {formatINR(row.debitsAndReversalsToday)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-bold text-[#102A43]">
                    {formatINR(row.systemClosingEod)}
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#B45309]">
                    {row.pendingInClearingCount > 0 ? (
                      <span>
                        {row.pendingInClearingCount} chq ·{' '}
                        {formatINR(row.pendingInClearingAmount)}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    {row.lastStmtClosing !== undefined ? (
                      <div>
                        <div className="text-[#243B53]">
                          {formatINR(row.lastStmtClosing)}
                        </div>
                        <div
                          className={`text-[10px] font-semibold ${
                            row.variance === 0
                              ? 'text-[#16A34A]'
                              : 'text-[#B45309]'
                          }`}
                        >
                          {row.variance === 0
                            ? 'Matched'
                            : `Diff ${formatINR(row.variance ?? 0)}`}
                        </div>
                      </div>
                    ) : (
                      <span className="text-[11px] font-sans text-[#627D98]">
                        No Stmt Yet
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 1: Fresh Returns (1st Presentation) */}
      <ReturnBucketTable
        title="1. Fresh Returns (1st-Time Presentation)"
        subtitle="First-time dishonours requiring customer intimation or settlement"
        items={freshReturns}
        companyScope={companyScope}
        emptyText="No fresh returns matched the selected filters."
        onOpenRecoveryModal={onOpenRecoveryModal}
      />

      {/* Section 2: 1st-Installment Defaults */}
      <ReturnBucketTable
        title="2. 1st-Installment Defaults (1ST DUE BOUNCED)"
        subtitle="Customers who bounced on Installment #1 — upcoming PDCs flagged"
        items={firstInstallmentDefaults}
        companyScope={companyScope}
        showUpcomingPdcs
        emptyText="No 1st-installment defaults recorded."
        onOpenRecoveryModal={onOpenRecoveryModal}
      />

      {/* Section 3: Repeat Bounces (>= 2 Presentations) */}
      <ReturnBucketTable
        title="3. Repeat Bounces (2+ Presentations & Deposit Locks)"
        subtitle="Cheques bounced multiple times; re-deposit locked once limit reached"
        items={repeatBounces}
        companyScope={companyScope}
        emptyText="No repeat bounces recorded."
        onOpenRecoveryModal={onOpenRecoveryModal}
      />

      {/* Section 4: Uncollected Physical Return Memos */}
      <section className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden shadow-xs">
        <div className="px-5 py-3.5 border-b border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#102A43]">
              4. Uncollected Physical Return Memos ({uncollectedMemos.length})
            </h3>
            <p className="text-[11px] text-[#627D98]">
              Returned instruments &amp; bank return memos pending physical pickup from bank branches
            </p>
          </div>
          <span className="font-mono-num text-xs font-bold text-[#DC2626]">
            {formatINR(sumAmount(uncollectedMemos))}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#D9E2EC] bg-[#F4F7FA]/60 text-[11px] font-semibold text-[#627D98]">
                <th className="py-2.5 px-4">Cheque #</th>
                <th className="py-2.5 px-3">Customer / Party</th>
                <th className="py-2.5 px-3">Deposit Bank &amp; Branch</th>
                <th className="py-2.5 px-3">Bounced Date</th>
                <th className="py-2.5 px-3 text-right">Days Pending</th>
                <th className="py-2.5 px-3 text-right">Amount (₹)</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D9E2EC]">
              {uncollectedMemos.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 px-4 text-center text-[#627D98]">
                    All physical return memos have been collected from the bank.
                  </td>
                </tr>
              ) : (
                uncollectedMemos.map((row) => {
                  const daysPending = Math.max(
                    0,
                    daysDiffIso(
                      reportDate,
                      row.cheque.bouncedDate || row.cheque.chequeDate
                    )
                  );
                  return (
                    <tr key={`memo-${row.companyId}-${row.cheque.id}`} className="hover:bg-[#F4F7FA]/80">
                      <td className="py-2.5 px-4 font-mono-num font-bold text-[#176B87]">
                        #{row.cheque.chequeNumber}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-[#102A43]">
                        {row.cheque.partyName}
                      </td>
                      <td className="py-2.5 px-3 text-[#243B53]">
                        {row.depositBankName} · {row.depositBranch}
                      </td>
                      <td className="py-2.5 px-3 font-mono-num text-[#627D98]">
                        {formatIndianDate(
                          row.cheque.bouncedDate || row.cheque.chequeDate
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-[#B45309]">
                        {daysPending}d
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono-num font-bold text-[#102A43]">
                        {formatINR(row.cheque.amount)}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            onQuickCollectMemo(row.companyId, row.cheque)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#16A34A] bg-[#16A34A]/10 border border-[#16A34A]/30 rounded hover:bg-[#16A34A]/20 whitespace-nowrap"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>Mark Collected</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 5: Same-Day Net Banking / UPI / Cash Recoveries */}
      <section className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden shadow-xs">
        <div className="px-5 py-3.5 border-b border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#102A43]">
              5. Net Banking / UPI / Cash Recoveries ({recoveryRows.length})
            </h3>
            <p className="text-[11px] text-[#627D98]">
              Bounced cheque settlements &amp; ON_HOLD_NETBANKING PDC UTR closures posted to Day Book
            </p>
          </div>
          <span className="font-mono-num text-xs font-bold text-[#16A34A]">
            Principal: {formatINR(totalRecoveryPrincipal)} · Penalty:{' '}
            {formatINR(totalRecoveryPenalty)}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#D9E2EC] bg-[#F4F7FA]/60 text-[11px] font-semibold text-[#627D98]">
                <th className="py-2.5 px-4">Date</th>
                <th className="py-2.5 px-3">Cheque / Inst</th>
                <th className="py-2.5 px-3">Customer / Party</th>
                <th className="py-2.5 px-3">Mode &amp; UTR / Receipt</th>
                <th className="py-2.5 px-3">Receiving Bank</th>
                <th className="py-2.5 px-3 text-right">Principal (₹)</th>
                <th className="py-2.5 px-3 text-right">Penalty (₹)</th>
                <th className="py-2.5 px-4 text-right">Total CR (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D9E2EC]">
              {recoveryRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 px-4 text-center text-[#627D98]">
                    No Net Banking / Cash recoveries recorded for the selected filters.
                  </td>
                </tr>
              ) : (
                recoveryRows.map((rec) => (
                  <tr key={rec.id} className="hover:bg-[#F4F7FA]/80">
                    <td className="py-2.5 px-4 font-mono-num text-[#243B53]">
                      {formatIndianDate(rec.paymentDate)}
                    </td>
                    <td className="py-2.5 px-3 font-mono-num font-semibold text-[#176B87]">
                      <div>{rec.chequeNumber}</div>
                      <div className="text-[10px] font-sans font-normal text-[#627D98]">
                        {rec.sourceLabel}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-medium text-[#102A43]">
                      {rec.partyName}
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-[#243B53]">
                      <span className="font-semibold">{rec.mode}</span> ·{' '}
                      {rec.utrRef}
                    </td>
                    <td className="py-2.5 px-3 text-[#243B53]">
                      <span className="inline-flex items-center gap-1">
                        <Building2 className="w-3 h-3 text-[#176B87]" />
                        {rec.receivingBankName}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-[#16A34A]">
                      {formatINR(rec.principalAmount)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono-num text-[#627D98]">
                      {rec.penaltyAmount > 0 ? formatINR(rec.penaltyAmount) : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono-num font-bold text-[#102A43]">
                      {formatINR(rec.principalAmount + rec.penaltyAmount)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function ReturnBucketTable({
  title,
  subtitle,
  items,
  companyScope,
  showUpcomingPdcs = false,
  emptyText,
  onOpenRecoveryModal,
}: {
  title: string;
  subtitle: string;
  items: ScopedChequeItem[];
  companyScope: 'active' | 'all';
  showUpcomingPdcs?: boolean;
  emptyText: string;
  onOpenRecoveryModal: (companyId: string, cheque: ChequeEntry) => void;
}) {
  const totalAmt = items.reduce((s, r) => s + r.cheque.amount, 0);

  return (
    <section className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden shadow-xs">
      <div className="px-5 py-3.5 border-b border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[#102A43]">
            {title} ({items.length})
          </h3>
          <p className="text-[11px] text-[#627D98]">{subtitle}</p>
        </div>
        <span className="font-mono-num text-xs font-bold text-[#DC2626]">
          {formatINR(totalAmt)}
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-[#D9E2EC] bg-[#F4F7FA]/60 text-[11px] font-semibold text-[#627D98]">
              <th className="py-2.5 px-4">Cheque #</th>
              <th className="py-2.5 px-3">Customer / Flags</th>
              <th className="py-2.5 px-3">Deposit Bank</th>
              <th className="py-2.5 px-3">Bounced Date &amp; Reason</th>
              {showUpcomingPdcs && (
                <th className="py-2.5 px-3 text-right">Upcoming PDCs</th>
              )}
              <th className="py-2.5 px-3 text-right">Amount (₹)</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#D9E2EC]">
            {items.length === 0 ? (
              <tr>
                <td
                  colSpan={showUpcomingPdcs ? 8 : 7}
                  className="py-6 px-4 text-center text-[#627D98]"
                >
                  {emptyText}
                </td>
              </tr>
            ) : (
              items.map((row) => {
                const presCount = row.cheque.presentationCount || 1;
                const isLocked =
                  row.cheque.maxPresentationsReached ||
                  presCount >= row.maxPresentationsAllowed;
                return (
                  <tr
                    key={`${title}-${row.companyId}-${row.cheque.id}`}
                    className="hover:bg-[#F4F7FA]/80"
                  >
                    <td className="py-2.5 px-4 font-mono-num font-bold text-[#176B87] whitespace-nowrap">
                      <div>#{row.cheque.chequeNumber}</div>
                      <div className="text-[10px] font-sans font-semibold text-[#627D98]">
                        Pres #{presCount}/{row.maxPresentationsAllowed}
                        {row.cheque.installmentNumber
                          ? ` · Inst #${row.cheque.installmentNumber}`
                          : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-[#102A43]">
                        {row.cheque.partyName}
                      </div>
                      <div className="flex flex-wrap items-center gap-1 mt-0.5">
                        {(row.cheque.installmentNumber === 1 ||
                          row.customerFirstDueFlagged) && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#DC2626]/10 border border-[#DC2626]/30 text-[9px] font-bold text-[#DC2626]">
                            <AlertTriangle className="w-2.5 h-2.5" />
                            1ST DUE BOUNCED
                          </span>
                        )}
                        {isLocked &&
                          row.cheque.status === 'Returned / Bounced' && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#102A43] text-white text-[9px] font-bold">
                              <Lock className="w-2.5 h-2.5" />
                              DEPOSIT LOCKED
                            </span>
                          )}
                        {companyScope === 'all' && (
                          <span className="text-[10px] text-[#627D98]">
                            {row.companyName}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-[#243B53]">
                      {row.depositBankName}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-mono-num text-[#243B53]">
                        {formatIndianDate(
                          row.cheque.bouncedDate || row.cheque.chequeDate
                        )}
                      </div>
                      <div className="text-[11px] text-[#DC2626]">
                        {row.cheque.bounceReason || 'Reason Not Specified'}
                      </div>
                    </td>
                    {showUpcomingPdcs && (
                      <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-[#B45309]">
                        {row.upcomingPdcCount} Alerted
                      </td>
                    )}
                    <td className="py-2.5 px-3 text-right font-mono-num font-bold text-[#102A43]">
                      {formatINR(row.cheque.amount)}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
                          row.cheque.status === 'RECEIVED_VIA_NETBANKING' ||
                          row.cheque.status === 'Settled / Recovered'
                            ? 'bg-[#16A34A]/10 text-[#16A34A]'
                            : row.cheque.status === 'Re-Deposited'
                            ? 'bg-[#176B87]/10 text-[#176B87]'
                            : 'bg-[#DC2626]/10 text-[#DC2626]'
                        }`}
                      >
                        {row.cheque.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {row.cheque.status === 'Returned / Bounced' ? (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenRecoveryModal(row.companyId, row.cheque)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#102A43] bg-[#14B8A6] rounded hover:bg-[#0D9488] transition-colors"
                        >
                          <Wallet className="w-3 h-3" />
                          <span>Mark Received</span>
                        </button>
                      ) : row.cheque.status === 'Re-Deposited' ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-[#176B87] font-medium">
                          <RefreshCw className="w-3 h-3" />
                          <span>{row.cheque.reDepositedToBatchRef || 'Re-Deposited'}</span>
                        </span>
                      ) : (
                        <span className="text-[11px] text-[#16A34A] font-mono-num">
                          {row.cheque.recoveryRef || 'Settled'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  FileCheck2,
  FilePlus2,
  History,
  Lock,
  Paperclip,
  PauseCircle,
  Printer,
  RotateCcw,
  ScrollText,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import {
  BankHoliday,
  BatchStatus,
  ChequeEntry,
  ChequeStatus,
  ClearingBatch,
  CompanyBankAccount,
  CustomerChequeSchedule,
  CustomerDocument,
  CustomerProfile,
  DayBookEntry,
  ReconciledStatementRecord,
  ScheduledChequeItem,
  SystemAuditLogEntry,
} from '../types/treasury';
import {
  daysDiffIso,
  resolveEffectiveWorkingDate,
} from '../utils/bankHolidays';
import { getCustomerKey } from '../utils/customerHelpers';
import {
  evaluateChequeDate,
  formatIndianDate,
  formatIndianShort,
  formatINR,
} from '../utils/indianCurrency';
import { exportChequesToCSV, findDuplicateCheque } from '../services/treasuryStore';
import { ActivityTimeline, ChequeActivityDrawer } from './ActivityTimeline';
import {
  BankStatementReconcileModal,
  ReconcileConfirmPayload,
} from './BankStatementReconcileModal';
import { BatchLockModal } from './BatchLockModal';
import { BounceModal } from './BounceModal';
import { DailyDepositScheduleWidget } from './DailyDepositScheduleWidget';
import {
  RecoveryActionModal,
  RecoveryActionSubmission,
} from './RecoveryActionModal';
import { ComplianceIndicator } from './StatusTag';

interface DashboardViewProps {
  batches: ClearingBatch[];
  activeBatchId: string;
  bankAccounts: CompanyBankAccount[];
  cheques: ChequeEntry[];
  corporateCheckerPassword: string;
  onSelectBatch: (batchId: string) => void;
  onCreateBatch: (depositDate: string, bankAccountId: string) => void;
  onUpdateBatch: (batchId: string, patch: Partial<ClearingBatch>) => void;
  onLockBatch: (batchId: string, password: string, actorName: string) => void;
  onUnlockBatch: (
    batchId: string,
    actorRole: 'Maker' | 'Checker',
    actorName: string,
    reason: string
  ) => void;
  onUpdateChequeStatus: (
    chequeIds: string[],
    status: ChequeStatus,
    bounceData?: {
      bounceReason: string;
      penaltyAmount: number;
      bouncedDate: string;
      remarks: string;
    }
  ) => void;
  onDeleteCheque: (chequeId: string) => void;
  onEditCheque: (cheque: ChequeEntry) => void;
  onNavigateRapidEntry: () => void;
  onNavigatePrintMemo: () => void;
  onNavigateReturnAck: (scope: 'active' | 'all') => void;
  onNavigateLetters?: () => void;
  onNavigateDayBook?: () => void;
  onReconcileReturnedCheques: (payload: ReconcileConfirmPayload) => void;
  customers?: CustomerProfile[];
  dayBookEntries?: DayBookEntry[];
  onQuickAddBankAccount?: (account: Omit<CompanyBankAccount, 'id'>) => string;
  onExecuteRecoveryAction?: (
    chequeId: string,
    submission: RecoveryActionSubmission
  ) => void;
  documents?: CustomerDocument[];
  onOpenCustomerDocuments?: (params: {
    customerKey: string;
    linkChequeId?: string;
  }) => void;
  auditLogs?: SystemAuditLogEntry[];
  chequeSchedules?: CustomerChequeSchedule[];
  bankHolidays?: BankHoliday[];
  maxPresentationsAllowed?: number;
  reconciledStatements?: ReconciledStatementRecord[];
  onDeferScheduledCheque?: (params: {
    scheduleId: string;
    scheduledChequeId: string;
    newDate: string;
    reason: string;
  }) => { ok: boolean; error?: string } | void;
  onHoldScheduledCheque?: (params: {
    scheduleId: string;
    scheduledChequeId: string;
    expectedPaymentDate?: string;
    reason: string;
  }) => { ok: boolean; error?: string } | void;
  onNavigateSchedules?: () => void;
}

export function DashboardView({
  batches,
  activeBatchId,
  bankAccounts,
  cheques,
  corporateCheckerPassword,
  onSelectBatch,
  onCreateBatch,
  onUpdateBatch,
  onLockBatch,
  onUnlockBatch,
  onUpdateChequeStatus,
  onDeleteCheque,
  onEditCheque,
  onNavigateRapidEntry,
  onNavigatePrintMemo,
  onNavigateReturnAck,
  onNavigateLetters,
  onNavigateDayBook,
  onReconcileReturnedCheques,
  customers = [],
  dayBookEntries = [],
  onQuickAddBankAccount,
  onExecuteRecoveryAction,
  documents = [],
  onOpenCustomerDocuments,
  auditLogs = [],
  chequeSchedules = [],
  bankHolidays = [],
  maxPresentationsAllowed = 2,
  reconciledStatements = [],
  onDeferScheduledCheque,
  onHoldScheduledCheque,
  onNavigateSchedules,
}: DashboardViewProps) {
  const [batchScope, setBatchScope] = useState<'active' | 'all'>('active');
  const [pipelineViewMode, setPipelineViewMode] = useState<'cheques' | 'batches'>('cheques');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterBankId, setFilterBankId] = useState<string>('ALL');
  const [filterClearingType, setFilterClearingType] = useState<string>('ALL');
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [filterCompliance, setFilterCompliance] = useState<'ALL' | 'ALERTS'>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerPageSize, setLedgerPageSize] = useState<25 | 50 | 100>(25);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bounceTarget, setBounceTarget] = useState<ChequeEntry | null>(null);
  const [recoveryTarget, setRecoveryTarget] = useState<ChequeEntry | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);
  const [deferModalTarget, setDeferModalTarget] = useState<{
    cheque: ChequeEntry;
    schedule: CustomerChequeSchedule;
    item: ScheduledChequeItem;
  } | null>(null);
  const [deferNewDate, setDeferNewDate] = useState('');
  const [deferReason, setDeferReason] = useState('Customer requested date shift');
  const [deferError, setDeferError] = useState<string | null>(null);
  const [holdModalTarget, setHoldModalTarget] = useState<{
    cheque: ChequeEntry;
    schedule: CustomerChequeSchedule;
    item: ScheduledChequeItem;
  } | null>(null);
  const [holdExpectedDate, setHoldExpectedDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [holdReason, setHoldReason] = useState(
    'Do Not Deposit — Customer paying via Net Banking / UPI'
  );
  const [holdError, setHoldError] = useState<string | null>(null);
  const [lockModalMode, setLockModalMode] = useState<'lock' | 'unlock' | null>(null);
  const [showAuditHistory, setShowAuditHistory] = useState(false);
  const [historyDrawerCheque, setHistoryDrawerCheque] =
    useState<ChequeEntry | null>(null);
  const [showNewBatchModal, setShowNewBatchModal] = useState(false);
  const [newBatchDate, setNewBatchDate] = useState('2026-11-17');
  const [newBatchBankId, setNewBatchBankId] = useState(bankAccounts[0]?.id || '');
  const [showReconcileModal, setShowReconcileModal] = useState(false);
  const [reconcileAlert, setReconcileAlert] = useState<{
    clearedCount: number;
    returnedCount: number;
    otherCount: number;
    fileName: string;
  } | null>(null);

  const activeBatch = useMemo(
    () => batches.find((b) => b.id === activeBatchId) || batches[0],
    [batches, activeBatchId]
  );

  const [draftBatchStatus, setDraftBatchStatus] = useState<BatchStatus>(
    activeBatch?.status || 'Draft'
  );
  const [batchStatusSaved, setBatchStatusSaved] = useState(false);

  useEffect(() => {
    setDraftBatchStatus(activeBatch?.status || 'Draft');
    setBatchStatusSaved(false);
  }, [activeBatch?.id, activeBatch?.status]);

  useEffect(() => {
    setLedgerPage(1);
  }, [
    batchScope,
    activeBatch?.id,
    searchQuery,
    filterBankId,
    filterClearingType,
    filterStatus,
    filterCompliance,
    dateFrom,
    dateTo,
    ledgerPageSize,
  ]);

  const scheduleItemMap = useMemo(() => {
    const map = new Map<
      string,
      { schedule: CustomerChequeSchedule; item: ScheduledChequeItem }
    >();
    for (const sch of chequeSchedules) {
      for (const item of sch.cheques || []) {
        map.set(`${sch.id}::${item.id}`, { schedule: sch, item });
      }
    }
    return map;
  }, [chequeSchedules]);

  const bankMap = useMemo(
    () => new Map(bankAccounts.map((a) => [a.id, a])),
    [bankAccounts]
  );
  const batchMap = useMemo(
    () => new Map(batches.map((b) => [b.id, b])),
    [batches]
  );

  // Base scope cheques (Active Batch vs All Batches)
  const scopedCheques = useMemo(() => {
    if (batchScope === 'all') return cheques;
    return cheques.filter((c) => c.batchId === activeBatch?.id);
  }, [cheques, batchScope, activeBatch]);

  const scopedReturnedCount = useMemo(
    () => scopedCheques.filter((c) => c.status === 'Returned / Bounced').length,
    [scopedCheques]
  );

  // Filtered cheques
  const filteredCheques = useMemo(() => {
    return scopedCheques.filter((c) => {
      const batch = batchMap.get(c.batchId);
      const depositDate = batch?.depositDate || '2026-11-17';
      const evalDate = evaluateChequeDate(c.chequeDate, depositDate);
      const isDup = Boolean(
        findDuplicateCheque(cheques, c.chequeNumber, c.draweeBank, c.id)
      );

      if (filterBankId !== 'ALL' && c.companyBankAccountId !== filterBankId) {
        return false;
      }
      if (filterClearingType !== 'ALL' && c.clearingType !== filterClearingType) {
        return false;
      }
      if (filterStatus !== 'ALL' && c.status !== filterStatus) {
        return false;
      }
      if (
        filterCompliance === 'ALERTS' &&
        evalDate.flag === 'VALID' &&
        !isDup
      ) {
        return false;
      }
      if (dateFrom && c.chequeDate < dateFrom) return false;
      if (dateTo && c.chequeDate > dateTo) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const hay = [
          c.partyName,
          c.chequeNumber,
          c.micrCode,
          c.draweeBank,
          c.draweeBranch,
          c.invoiceRef,
          c.customerCode,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    scopedCheques,
    cheques,
    batchMap,
    filterBankId,
    filterClearingType,
    filterStatus,
    filterCompliance,
    dateFrom,
    dateTo,
    searchQuery,
  ]);

  // Executive KPIs computed over filteredCheques (or scopedCheques for summary clarity)
  const kpis = useMemo(() => {
    let totalAmount = 0;
    let highValueCount = 0;
    let highValueAmount = 0;
    let clearedAmount = 0;
    let clearedCount = 0;
    let pendingAmount = 0;
    let pendingCount = 0;
    let bouncedAmount = 0;
    let bouncedCount = 0;
    let pdcOrStaleCount = 0;

    for (const c of filteredCheques) {
      totalAmount += c.amount;
      if (c.amount >= 200000) {
        highValueCount += 1;
        highValueAmount += c.amount;
      }
      if (c.status === 'Cleared') {
        clearedAmount += c.amount;
        clearedCount += 1;
      } else if (
        c.status === 'Settled / Recovered' ||
        c.status === 'RECEIVED_VIA_NETBANKING'
      ) {
        const paid = Math.min(c.amount, Math.max(0, c.recoveredAmount ?? c.amount));
        clearedAmount += paid;
        clearedCount += 1;
        if (paid < c.amount) {
          bouncedAmount += c.amount - paid;
        }
      } else if (c.status === 'Returned / Bounced') {
        bouncedAmount += c.amount;
        bouncedCount += 1;
      } else if (c.status !== 'Re-Deposited') {
        pendingAmount += c.amount;
        pendingCount += 1;
      }
      const batch = batchMap.get(c.batchId);
      const ev = evaluateChequeDate(c.chequeDate, batch?.depositDate || '2026-11-17');
      if (ev.flag !== 'VALID') {
        pdcOrStaleCount += 1;
      }
    }

    return {
      totalAmount,
      totalCount: filteredCheques.length,
      highValueCount,
      highValueAmount,
      clearedAmount,
      clearedCount,
      pendingAmount,
      pendingCount,
      bouncedAmount,
      bouncedCount,
      pdcOrStaleCount,
    };
  }, [filteredCheques, batchMap]);

  // High-level Pipeline summary across ALL company batches & ALL cheque statuses
  const batchPipeline = useMemo(() => {
    const chequesByBatchId = new Map<string, ChequeEntry[]>();
    const amountByBatchId = new Map<string, number>();
    const countByBatchId = new Map<string, number>();

    const chequeStages: {
      key: ChequeStatus;
      label: string;
      barColor: string;
      dotColor: string;
      textColor: string;
      count: number;
      amount: number;
      batchIds: Set<string>;
    }[] = [
      {
        key: 'Draft',
        label: 'Draft',
        barColor: 'bg-[#64748B]',
        dotColor: 'bg-[#64748B]',
        textColor: 'text-[#64748B]',
        count: 0,
        amount: 0,
        batchIds: new Set<string>(),
      },
      {
        key: 'Submitted to Bank',
        label: 'Submitted to Bank',
        barColor: 'bg-[#2563EB]',
        dotColor: 'bg-[#2563EB]',
        textColor: 'text-[#2563EB]',
        count: 0,
        amount: 0,
        batchIds: new Set<string>(),
      },
      {
        key: 'Cleared',
        label: 'Cleared',
        barColor: 'bg-[#16A34A]',
        dotColor: 'bg-[#16A34A]',
        textColor: 'text-[#16A34A]',
        count: 0,
        amount: 0,
        batchIds: new Set<string>(),
      },
      {
        key: 'Returned / Bounced',
        label: 'Returned / Bounced',
        barColor: 'bg-[#DC2626]',
        dotColor: 'bg-[#DC2626]',
        textColor: 'text-[#DC2626]',
        count: 0,
        amount: 0,
        batchIds: new Set<string>(),
      },
      {
        key: 'Settled / Recovered',
        label: 'Settled / Recovered',
        barColor: 'bg-[#14B8A6]',
        dotColor: 'bg-[#14B8A6]',
        textColor: 'text-[#0F766E]',
        count: 0,
        amount: 0,
        batchIds: new Set<string>(),
      },
      {
        key: 'RECEIVED_VIA_NETBANKING',
        label: 'Received via NB',
        barColor: 'bg-[#0D9488]',
        dotColor: 'bg-[#0D9488]',
        textColor: 'text-[#0F766E]',
        count: 0,
        amount: 0,
        batchIds: new Set<string>(),
      },
      {
        key: 'Re-Deposited',
        label: 'Re-Deposited',
        barColor: 'bg-[#176B87]',
        dotColor: 'bg-[#176B87]',
        textColor: 'text-[#176B87]',
        count: 0,
        amount: 0,
        batchIds: new Set<string>(),
      },
    ];

    const chequeStageMap = new Map(chequeStages.map((s) => [s.key, s]));
    let totalPipelineAmount = 0;

    for (const c of cheques) {
      const list = chequesByBatchId.get(c.batchId) || [];
      list.push(c);
      chequesByBatchId.set(c.batchId, list);
      const amt = Number(c.amount) || 0;
      totalPipelineAmount += amt;
      amountByBatchId.set(c.batchId, (amountByBatchId.get(c.batchId) || 0) + amt);
      countByBatchId.set(c.batchId, (countByBatchId.get(c.batchId) || 0) + 1);

      const cs = chequeStageMap.get(c.status) || chequeStages[0];
      cs.count += 1;
      cs.amount += amt;
      if (c.batchId) cs.batchIds.add(c.batchId);
    }

    const resolveEffectiveStage = (
      batch: ClearingBatch,
      batchCheques: ChequeEntry[]
    ): BatchStatus => {
      const manualStatus: BatchStatus = batch.status || 'Draft';
      if (batchCheques.length === 0) return manualStatus;

      let submittedCount = 0;
      let clearedCount = 0;
      let returnedCount = 0;

      for (const chq of batchCheques) {
        if (
          chq.status === 'Submitted to Bank' ||
          chq.status === 'Re-Deposited'
        ) {
          submittedCount += 1;
        } else if (
          chq.status === 'Cleared' ||
          chq.status === 'Settled / Recovered' ||
          chq.status === 'RECEIVED_VIA_NETBANKING'
        ) {
          clearedCount += 1;
        } else if (chq.status === 'Returned / Bounced') {
          returnedCount += 1;
        }
      }

      const total = batchCheques.length;
      if (clearedCount === total) {
        return 'Cleared';
      }
      if (returnedCount === total) {
        return 'Returned / Bounced';
      }
      if (clearedCount > 0 || returnedCount > 0) {
        return 'Partially Realized';
      }
      if (submittedCount > 0) {
        return 'Submitted to Bank';
      }
      return manualStatus;
    };

    const stages: {
      key: BatchStatus;
      label: string;
      barColor: string;
      dotColor: string;
      textColor: string;
      count: number;
      amount: number;
      chequeCount: number;
      batchIds: string[];
    }[] = [
      {
        key: 'Draft',
        label: 'Draft',
        barColor: 'bg-[#64748B]',
        dotColor: 'bg-[#64748B]',
        textColor: 'text-[#64748B]',
        count: 0,
        amount: 0,
        chequeCount: 0,
        batchIds: [],
      },
      {
        key: 'Submitted to Bank',
        label: 'Submitted to Bank',
        barColor: 'bg-[#2563EB]',
        dotColor: 'bg-[#2563EB]',
        textColor: 'text-[#2563EB]',
        count: 0,
        amount: 0,
        chequeCount: 0,
        batchIds: [],
      },
      {
        key: 'Partially Realized',
        label: 'Partially Realized',
        barColor: 'bg-[#F59E0B]',
        dotColor: 'bg-[#F59E0B]',
        textColor: 'text-[#B45309]',
        count: 0,
        amount: 0,
        chequeCount: 0,
        batchIds: [],
      },
      {
        key: 'Cleared',
        label: 'Cleared',
        barColor: 'bg-[#16A34A]',
        dotColor: 'bg-[#16A34A]',
        textColor: 'text-[#16A34A]',
        count: 0,
        amount: 0,
        chequeCount: 0,
        batchIds: [],
      },
      {
        key: 'Returned / Bounced',
        label: 'Returned / Bounced',
        barColor: 'bg-[#DC2626]',
        dotColor: 'bg-[#DC2626]',
        textColor: 'text-[#DC2626]',
        count: 0,
        amount: 0,
        chequeCount: 0,
        batchIds: [],
      },
    ];

    const stageMap = new Map(stages.map((s) => [s.key, s]));
    let lockedCount = 0;
    let pendingApprovalCount = 0;
    let unlockedDraftCount = 0;

    for (const b of batches) {
      const batchCheques = chequesByBatchId.get(b.id) || [];
      const status = resolveEffectiveStage(b, batchCheques);
      const stage = stageMap.get(status) || stages[0];
      const batchAmt = amountByBatchId.get(b.id) || 0;
      const batchChqCount = countByBatchId.get(b.id) || 0;

      stage.count += 1;
      stage.amount += batchAmt;
      stage.chequeCount += batchChqCount;
      stage.batchIds.push(b.id);

      if (b.isLocked) {
        lockedCount += 1;
      } else if (status === 'Draft') {
        unlockedDraftCount += 1;
      } else {
        pendingApprovalCount += 1;
      }
    }

    const totalBatches = batches.length;
    const totalCheques = cheques.length;
    const maxStageCount = Math.max(1, ...stages.map((s) => s.count));
    const maxChequeStageCount = Math.max(1, ...chequeStages.map((s) => s.count));

    return {
      totalBatches,
      totalCheques,
      totalPipelineAmount,
      maxStageCount,
      maxChequeStageCount,
      stages,
      chequeStages,
      governance: [
        {
          key: 'draft',
          label: 'Draft (Open)',
          count: unlockedDraftCount,
          barColor: 'bg-[#64748B]',
          textColor: 'text-[#64748B]',
        },
        {
          key: 'pending',
          label: 'Pending Checker Lock',
          count: pendingApprovalCount,
          barColor: 'bg-[#F59E0B]',
          textColor: 'text-[#B45309]',
        },
        {
          key: 'locked',
          label: 'Locked (Approved)',
          count: lockedCount,
          barColor: 'bg-[#16A34A]',
          textColor: 'text-[#16A34A]',
        },
      ],
    };
  }, [batches, cheques]);

  const allSelected =
    filteredCheques.length > 0 &&
    filteredCheques.every((c) => selectedIds.includes(c.id));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredCheques.map((c) => c.id));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleBulkStatus = (status: ChequeStatus) => {
    if (selectedIds.length === 0) return;
    onUpdateChequeStatus(selectedIds, status);
    setSelectedIds([]);
  };

  const resetFilters = () => {
    setSearchQuery('');
    setFilterBankId('ALL');
    setFilterClearingType('ALL');
    setFilterStatus('ALL');
    setFilterCompliance('ALL');
    setDateFrom('');
    setDateTo('');
  };

  const hasActiveFilters =
    searchQuery ||
    filterBankId !== 'ALL' ||
    filterClearingType !== 'ALL' ||
    filterStatus !== 'ALL' ||
    filterCompliance !== 'ALL' ||
    dateFrom ||
    dateTo;

  const isBatchLocked = batchScope === 'active' && Boolean(activeBatch?.isLocked);

  return (
    <div className="space-y-6">
      {/* Top Priority Card: Today's Auto-Ready Bank Batches */}
      <DailyDepositScheduleWidget
        batches={batches}
        cheques={cheques}
        bankAccounts={bankAccounts}
        schedules={chequeSchedules}
        activeBatchId={activeBatch?.id}
        onSelectBatch={(batchId) => {
          onSelectBatch(batchId);
          setBatchScope('active');
          setSelectedIds([]);
        }}
        onNavigatePrintMemo={onNavigatePrintMemo}
        onNavigateSchedules={onNavigateSchedules}
      />

      {/* KPI Summary Strip - 4 clean flat cells with hairline dividers */}
      <section
        aria-label="Treasury KPIs"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 bg-white border border-[#D9E2EC] rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-[#D9E2EC] shadow-xs"
      >
        <div className="p-5">
          <div className="text-xs font-medium text-[#627D98]">
            {batchScope === 'active' ? 'Batch Deposit Total' : 'Consolidated Schedule Total'}
          </div>
          <div className="mt-1.5 text-2xl font-bold tracking-tight text-[#102A43] font-mono-num">
            {formatINR(kpis.totalAmount)}
          </div>
          <div className="mt-1.5 text-xs text-[#627D98] flex items-center gap-2">
            <span className="font-semibold text-[#176B87] font-mono-num">
              {formatIndianShort(kpis.totalAmount)}
            </span>
            <span aria-hidden="true">·</span>
            <span>{batchScope === 'active' ? activeBatch?.batchRef : `${batches.length} Batches`}</span>
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-[#627D98]">Total Instruments</div>
          <div className="mt-1.5 text-2xl font-bold tracking-tight text-[#102A43] font-mono-num">
            {kpis.totalCount} Cheques
          </div>
          <div className="mt-1.5 text-xs text-[#627D98] flex items-center gap-2">
            <span className="text-[#16A34A] font-medium">{kpis.clearedCount} Cleared</span>
            <span aria-hidden="true">·</span>
            <span>{kpis.pendingCount} In Pipeline</span>
            {kpis.pdcOrStaleCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#B45309] font-semibold">
                  {kpis.pdcOrStaleCount} Hold Alert
                </span>
              </>
            )}
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-[#627D98]">
            High-Value Clearing (≥ ₹2 Lakhs)
          </div>
          <div className="mt-1.5 text-2xl font-bold tracking-tight text-[#102A43] font-mono-num">
            {kpis.highValueCount} Cheques
          </div>
          <div className="mt-1.5 text-xs text-[#627D98] flex items-center gap-2">
            <span className="font-mono-num font-semibold text-[#243B53]">
              {formatINR(kpis.highValueAmount)}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatIndianShort(kpis.highValueAmount)}</span>
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-[#627D98]">
            Realization vs. Pending
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-xl font-bold tracking-tight text-[#16A34A] font-mono-num">
              {formatIndianShort(kpis.clearedAmount)}
            </span>
            <span className="text-xs text-[#627D98]">/</span>
            <span className="text-base font-semibold text-[#243B53] font-mono-num">
              {formatIndianShort(kpis.pendingAmount)} pending
            </span>
          </div>
          <div className="mt-1.5 text-xs text-[#627D98] flex items-center gap-2">
            <span>Cleared: {formatINR(kpis.clearedAmount)}</span>
            {kpis.bouncedCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#DC2626] font-semibold">
                  {kpis.bouncedCount} Bounced ({formatIndianShort(kpis.bouncedAmount)})
                </span>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Treasury Batch Pipeline Overview Card */}
      <section
        aria-label="Treasury Batch Pipeline Overview"
        className="bg-white border border-[#D9E2EC] rounded-lg p-5 shadow-xs"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#D9E2EC]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-[#102A43] border border-[#D4AF37]/40 text-[#14B8A6] flex items-center justify-center shrink-0">
              <BarChart3 className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#102A43]">
                Treasury Batch Pipeline
              </h2>
              <p className="text-xs text-[#627D98]">
                Consolidated across all {batchPipeline.totalBatches} clearing batch
                {batchPipeline.totalBatches === 1 ? '' : 'es'} ·{' '}
                <span className="font-mono-num font-semibold text-[#243B53]">
                  {batchPipeline.totalCheques} Cheque
                  {batchPipeline.totalCheques === 1 ? '' : 's'}
                </span>{' '}
                · Total Value{' '}
                <span className="font-mono-num font-semibold text-[#243B53]">
                  {formatINR(batchPipeline.totalPipelineAmount)}
                </span>
              </p>
            </div>
          </div>

          {batchPipeline.totalBatches > 0 && (
            <div className="flex flex-wrap items-center gap-4 text-xs">
              {batchPipeline.governance.map((gov) => {
                const pct = Math.round(
                  (gov.count / batchPipeline.totalBatches) * 100
                );
                return (
                  <div key={gov.key} className="flex items-center gap-1.5">
                    <span
                      className={`w-2 h-2 rounded-full ${gov.barColor}`}
                      aria-hidden="true"
                    />
                    <span className="text-[#627D98]">{gov.label}:</span>
                    <span className={`font-mono-num font-semibold ${gov.textColor}`}>
                      {gov.count} ({pct}%)
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {batchPipeline.totalBatches === 0 && batchPipeline.totalCheques === 0 ? (
          <div className="py-6 text-center text-xs text-[#627D98]">
            No clearing batches created yet. Create a batch to track the treasury clearing pipeline.
          </div>
        ) : (
          <div className="pt-4 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left: Horizontal Bar Chart across All Batches & All Statuses */}
            <div className="lg:col-span-8 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="inline-flex p-0.5 bg-[#F4F7FA] border border-[#D9E2EC] rounded-md text-[11px]">
                    <button
                      type="button"
                      onClick={() => setPipelineViewMode('cheques')}
                      className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap ${
                        pipelineViewMode === 'cheques'
                          ? 'bg-white text-[#102A43] font-semibold shadow-2xs'
                          : 'font-medium text-[#627D98] hover:text-[#102A43]'
                      }`}
                    >
                      All Statuses ({batchPipeline.totalCheques} Cheques)
                    </button>
                    <button
                      type="button"
                      onClick={() => setPipelineViewMode('batches')}
                      className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap ${
                        pipelineViewMode === 'batches'
                          ? 'bg-white text-[#102A43] font-semibold shadow-2xs'
                          : 'font-medium text-[#627D98] hover:text-[#102A43]'
                      }`}
                    >
                      Batch Stages ({batchPipeline.totalBatches})
                    </button>
                  </div>
                  {pipelineViewMode === 'cheques' && filterStatus !== 'ALL' && (
                    <button
                      type="button"
                      onClick={() => setFilterStatus('ALL')}
                      className="text-[11px] font-medium text-[#176B87] hover:text-[#102A43] underline"
                    >
                      Show All Statuses
                    </button>
                  )}
                </div>
                <span className="text-[11px] font-semibold text-[#627D98] uppercase tracking-wider">
                  {pipelineViewMode === 'cheques'
                    ? 'Cheques · Value'
                    : 'Batches · Value'}
                </span>
              </div>

              {pipelineViewMode === 'cheques' ? (
                <div className="space-y-2">
                  {batchPipeline.chequeStages.map((row) => {
                    const pct =
                      batchPipeline.totalCheques > 0
                        ? Math.round(
                            (row.count / batchPipeline.totalCheques) * 100
                          )
                        : 0;
                    const barWidthPct =
                      row.count > 0
                        ? Math.max(
                            6,
                            Math.round(
                              (row.count / batchPipeline.maxChequeStageCount) *
                                100
                            )
                          )
                        : 0;
                    const canSelect = row.count > 0;
                    const isSelected =
                      batchScope === 'all' && filterStatus === row.key;

                    return (
                      <button
                        key={row.key}
                        type="button"
                        disabled={!canSelect}
                        onClick={() => {
                          if (!canSelect) return;
                          const nextStatus = isSelected ? 'ALL' : row.key;
                          setBatchScope('all');
                          setFilterStatus(nextStatus);
                          setSelectedIds([]);
                        }}
                        title={
                          canSelect
                            ? `${row.label}: ${row.count} cheque(s) across ${row.batchIds.size} batch(es). Click to view all batches in this status.`
                            : `No cheques in ${row.label} status`
                        }
                        className={`w-full grid grid-cols-12 items-center gap-3 text-left py-1 px-1.5 -mx-1.5 rounded transition-colors ${
                          isSelected
                            ? 'bg-[#14B8A6]/15 hover:bg-[#14B8A6]/20 cursor-pointer'
                            : canSelect
                            ? 'hover:bg-[#F4F7FA] cursor-pointer'
                            : 'opacity-55 cursor-default'
                        }`}
                      >
                        <div className="col-span-4 sm:col-span-3 flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${row.dotColor}`}
                            aria-hidden="true"
                          />
                          <span className="text-xs font-medium text-[#243B53] truncate">
                            {row.label}
                          </span>
                        </div>

                        <div className="col-span-4 sm:col-span-5">
                          <div className="h-2.5 w-full bg-[#F4F7FA] border border-[#D9E2EC]/60 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-300 ${row.barColor}`}
                              style={{ width: `${barWidthPct}%` }}
                            />
                          </div>
                        </div>

                        <div className="col-span-4 text-right font-mono-num text-xs whitespace-nowrap">
                          <span className={`font-semibold ${row.textColor}`}>
                            {row.count}
                          </span>
                          <span className="text-[#627D98] ml-1">({pct}%)</span>
                          <span className="hidden sm:inline text-[#627D98] ml-2">
                            · {formatIndianShort(row.amount)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-2">
                  {batchPipeline.stages.map((stage) => {
                    const pct =
                      batchPipeline.totalBatches > 0
                        ? Math.round(
                            (stage.count / batchPipeline.totalBatches) * 100
                          )
                        : 0;
                    const barWidthPct =
                      stage.count > 0
                        ? Math.max(
                            6,
                            Math.round(
                              (stage.count / batchPipeline.maxStageCount) * 100
                            )
                          )
                        : 0;
                    const canSelect = stage.batchIds.length > 0;
                    const isActiveStage =
                      Boolean(activeBatch?.id) &&
                      stage.batchIds.includes(activeBatch.id);

                    return (
                      <button
                        key={stage.key}
                        type="button"
                        disabled={!canSelect}
                        onClick={() => {
                          if (stage.batchIds.length > 0) {
                            const currentIdx = stage.batchIds.indexOf(
                              activeBatch?.id || ''
                            );
                            const nextId =
                              currentIdx >= 0
                                ? stage.batchIds[
                                    (currentIdx + 1) % stage.batchIds.length
                                  ]
                                : stage.batchIds[0];
                            onSelectBatch(nextId);
                            setBatchScope('active');
                            setSelectedIds([]);
                          }
                        }}
                        title={
                          canSelect
                            ? `View ${stage.label} batch in ledger`
                            : `No batches in ${stage.label} status`
                        }
                        className={`w-full grid grid-cols-12 items-center gap-3 text-left py-1 px-1.5 -mx-1.5 rounded transition-colors ${
                          isActiveStage
                            ? 'bg-[#14B8A6]/10 hover:bg-[#14B8A6]/15 cursor-pointer'
                            : canSelect
                            ? 'hover:bg-[#F4F7FA] cursor-pointer'
                            : 'opacity-55 cursor-default'
                        }`}
                      >
                        <div className="col-span-4 sm:col-span-3 flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${stage.dotColor}`}
                            aria-hidden="true"
                          />
                          <span className="text-xs font-medium text-[#243B53] truncate">
                            {stage.label}
                          </span>
                        </div>

                        <div className="col-span-4 sm:col-span-5">
                          <div className="h-2.5 w-full bg-[#F4F7FA] border border-[#D9E2EC]/60 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-300 ${stage.barColor}`}
                              style={{ width: `${barWidthPct}%` }}
                            />
                          </div>
                        </div>

                        <div className="col-span-4 text-right font-mono-num text-xs whitespace-nowrap">
                          <span className={`font-semibold ${stage.textColor}`}>
                            {stage.count}
                          </span>
                          <span className="text-[#627D98] ml-1">({pct}%)</span>
                          <span className="hidden sm:inline text-[#627D98] ml-2">
                            · {formatIndianShort(stage.amount)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right: Stacked Progress Indicator for Approval & Lock Readiness */}
            <div className="lg:col-span-4 lg:border-l lg:border-[#D9E2EC] lg:pl-6 space-y-3">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#627D98] uppercase tracking-wider">
                <span>Approval &amp; Lock Progress</span>
                <span className="font-mono-num text-[#102A43]">
                  {batchPipeline.totalBatches > 0
                    ? Math.round(
                        ((batchPipeline.governance[2]?.count || 0) /
                          batchPipeline.totalBatches) *
                          100
                      )
                    : 0}
                  % Locked
                </span>
              </div>

              {/* Segmented Pipeline Progress Bar */}
              <div
                className="h-3.5 w-full bg-[#F4F7FA] border border-[#D9E2EC]/60 rounded-full overflow-hidden flex"
                role="img"
                aria-label="Batch lock progress indicator"
              >
                {batchPipeline.totalBatches > 0 &&
                  batchPipeline.governance.map((gov) => {
                    const widthPct =
                      (gov.count / batchPipeline.totalBatches) * 100;
                    if (widthPct <= 0) return null;
                    return (
                      <div
                        key={gov.key}
                        style={{ width: `${widthPct}%` }}
                        title={`${gov.label}: ${gov.count} batch(es)`}
                        className={`h-full ${gov.barColor} transition-all duration-300`}
                      />
                    );
                  })}
              </div>

              <div className="space-y-2 pt-1">
                {batchPipeline.governance.map((gov) => {
                  const pct =
                    batchPipeline.totalBatches > 0
                      ? Math.round(
                          (gov.count / batchPipeline.totalBatches) * 100
                        )
                      : 0;
                  return (
                    <div
                      key={gov.key}
                      className="flex items-center justify-between text-xs"
                    >
                      <div className="flex items-center gap-2 text-[#243B53]">
                        <span
                          className={`w-2.5 h-2.5 rounded-xs ${gov.barColor}`}
                          aria-hidden="true"
                        />
                        <span>{gov.label}</span>
                      </div>
                      <div className="font-mono-num">
                        <span className={`font-semibold ${gov.textColor}`}>
                          {gov.count}
                        </span>
                        <span className="text-[#627D98] ml-1">({pct}%)</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Maker-Checker Audit & Batch Lock Control */}
      {activeBatch && (
        <section
          aria-label="Batch Audit & Maker-Checker Controls"
          className="bg-white border border-[#D9E2EC] rounded-lg p-5 shadow-xs"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-[#D9E2EC]">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center p-0.5 bg-[#F4F7FA] rounded-md border border-[#D9E2EC]">
                <button
                  type="button"
                  onClick={() => setBatchScope('active')}
                  className={`px-3 py-1.5 text-xs rounded transition-colors whitespace-nowrap ${
                    batchScope === 'active'
                      ? 'bg-white text-[#102A43] font-semibold shadow-2xs'
                      : 'font-medium text-[#627D98] hover:text-[#102A43]'
                  }`}
                >
                  Active Batch
                </button>
                <button
                  type="button"
                  onClick={() => setBatchScope('all')}
                  className={`px-3 py-1.5 text-xs rounded transition-colors whitespace-nowrap ${
                    batchScope === 'all'
                      ? 'bg-white text-[#102A43] font-semibold shadow-2xs'
                      : 'font-medium text-[#627D98] hover:text-[#102A43]'
                  }`}
                >
                  All Batches ({batches.length})
                </button>
              </div>

              {batchScope === 'active' && (
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Select clearing batch"
                    value={activeBatch.id}
                    onChange={(e) => {
                      onSelectBatch(e.target.value);
                      setSelectedIds([]);
                    }}
                    className="px-3 py-1.5 text-xs font-mono-num font-semibold text-[#102A43] bg-white border border-[#D9E2EC] rounded-md focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
                  >
                    {batches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.batchRef} ({formatIndianDate(b.depositDate)})
                        {b.isLocked ? ' — LOCKED' : ''}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => {
                      setNewBatchBankId(activeBatch.companyBankAccountId);
                      setShowNewBatchModal(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA] transition-colors whitespace-nowrap"
                  >
                    <FilePlus2 className="w-3.5 h-3.5 text-[#176B87]" aria-hidden="true" />
                    <span>New Batch</span>
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {batchScope === 'active' && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowAuditHistory((v) => !v)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-md transition-colors whitespace-nowrap ${
                      showAuditHistory
                        ? 'bg-[#102A43] text-white border-[#102A43]'
                        : 'bg-white text-[#243B53] border-[#D9E2EC] hover:bg-[#F4F7FA]'
                    }`}
                  >
                    <History className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      Activity History (
                      {
                        auditLogs.filter((l) => l.batchId === activeBatch.id)
                          .length
                      }
                      )
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setLockModalMode(activeBatch.isLocked ? 'unlock' : 'lock')
                    }
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                      activeBatch.isLocked
                        ? 'bg-[#16A34A]/10 text-[#16A34A] border-[#16A34A]/30 hover:bg-[#16A34A]/15 font-semibold'
                        : 'bg-white text-[#243B53] border-[#D9E2EC] hover:bg-[#F4F7FA]'
                    }`}
                  >
                    {activeBatch.isLocked ? (
                      <>
                        <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Locked · Checker Bypass to Unlock</span>
                      </>
                    ) : (
                      <>
                        <Lock className="w-3.5 h-3.5 text-[#D4AF37]" aria-hidden="true" />
                        <span>Lock Batch</span>
                      </>
                    )}
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={scopedReturnedCount === 0}
                onClick={() => onNavigateReturnAck(batchScope)}
                title={
                  scopedReturnedCount > 0
                    ? `Generate acknowledgement letter for ${scopedReturnedCount} returned cheque(s)`
                    : 'Mark at least one cheque as Returned / Bounced to enable acknowledgement generation'
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-[#DC2626] bg-[#DC2626]/10 border border-[#DC2626]/30 rounded-md hover:bg-[#DC2626]/15 disabled:bg-[#F4F7FA] disabled:text-[#627D98]/60 disabled:border-[#D9E2EC] disabled:cursor-not-allowed transition-colors whitespace-nowrap"
              >
                <FileCheck2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  Generate Return Cheque Acknowledgement
                  {scopedReturnedCount > 0 ? ` (${scopedReturnedCount})` : ''}
                </span>
              </button>

              <button
                type="button"
                onClick={onNavigatePrintMemo}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488] transition-colors whitespace-nowrap shadow-2xs"
              >
                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Preview &amp; Print Bank Memo</span>
              </button>

              {onNavigateLetters && (
                <button
                  type="button"
                  onClick={onNavigateLetters}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA] transition-colors whitespace-nowrap"
                >
                  <ScrollText className="w-3.5 h-3.5 text-[#176B87]" aria-hidden="true" />
                  <span>Letters / NOC &amp; DD</span>
                </button>
              )}
            </div>
          </div>

          {isBatchLocked && (
            <div className="mt-4 p-3 bg-[#102A43] border border-[#D4AF37]/40 text-white rounded-md text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#14B8A6] shrink-0" />
                <span>
                  <strong>Read-Only Batch Lock Active:</strong> Locked by{' '}
                  {activeBatch.lockedBy || activeBatch.checkerName}
                  {activeBatch.lockedAt
                    ? ` on ${new Date(activeBatch.lockedAt).toLocaleString('en-IN')}`
                    : ''}
                  . Batch fields, cheque amounts, and core details are read-only;{' '}
                  <strong className="text-[#14B8A6]">Status remains editable</strong> at any time.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setLockModalMode('unlock')}
                className="px-2.5 py-1 bg-[#176B87]/40 hover:bg-[#176B87]/70 border border-[#176B87] rounded text-[11px] font-medium text-white whitespace-nowrap shrink-0 self-start sm:self-auto"
              >
                Unlock via Password
              </button>
            </div>
          )}

          {batchScope === 'active' && showAuditHistory && (
            <div className="mt-4 p-4 bg-[#F4F7FA] border border-[#D9E2EC] rounded-md space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-[#102A43]">
                  Batch Activity History &amp; Audit Timeline · {activeBatch.batchRef}
                </div>
                <button
                  type="button"
                  onClick={() => setShowAuditHistory(false)}
                  className="text-[11px] text-[#627D98] hover:text-[#102A43]"
                >
                  Hide
                </button>
              </div>
              <div className="max-h-72 overflow-y-auto pr-1">
                <ActivityTimeline
                  entries={auditLogs.filter((l) => l.batchId === activeBatch.id)}
                  emptyMessage="No activity recorded for this batch yet."
                />
              </div>
            </div>
          )}

          {batchScope === 'active' && (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 pt-4">
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-[#627D98] mb-1">
                  {activeBatch.isLocked && (
                    <Lock className="w-3 h-3 text-[#627D98] shrink-0" aria-hidden="true" />
                  )}
                  <span>Deposit Schedule Date</span>
                </label>
                <input
                  type="date"
                  disabled={activeBatch.isLocked}
                  value={activeBatch.depositDate}
                  onChange={(e) =>
                    onUpdateBatch(activeBatch.id, { depositDate: e.target.value })
                  }
                  className="w-full px-3 py-1.5 text-xs font-mono-num border border-[#D9E2EC] rounded-md bg-white text-[#243B53] disabled:bg-[#F4F7FA] disabled:text-[#627D98] disabled:border-[#D9E2EC] disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
                />
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-[#627D98] mb-1">
                  {activeBatch.isLocked && (
                    <Lock className="w-3 h-3 text-[#627D98] shrink-0" aria-hidden="true" />
                  )}
                  <span>Prepared By (Maker)</span>
                </label>
                <input
                  type="text"
                  disabled={activeBatch.isLocked}
                  value={activeBatch.makerName}
                  onChange={(e) =>
                    onUpdateBatch(activeBatch.id, { makerName: e.target.value })
                  }
                  placeholder="Maker name & designation"
                  className="w-full px-3 py-1.5 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53] disabled:bg-[#F4F7FA] disabled:text-[#627D98] disabled:border-[#D9E2EC] disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
                />
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-[#627D98] mb-1">
                  {activeBatch.isLocked && (
                    <Lock className="w-3 h-3 text-[#627D98] shrink-0" aria-hidden="true" />
                  )}
                  <span>Verified / Approved By (Checker)</span>
                </label>
                <input
                  type="text"
                  disabled={activeBatch.isLocked}
                  value={activeBatch.checkerName}
                  onChange={(e) =>
                    onUpdateBatch(activeBatch.id, { checkerName: e.target.value })
                  }
                  placeholder="Checker name & designation"
                  className="w-full px-3 py-1.5 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53] disabled:bg-[#F4F7FA] disabled:text-[#627D98] disabled:border-[#D9E2EC] disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label
                    htmlFor="batch-status-select"
                    className="text-xs font-medium text-[#243B53]"
                  >
                    Batch Status
                  </label>
                  {activeBatch.isLocked && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#16A34A]">
                      <Unlock className="w-2.5 h-2.5" aria-hidden="true" />
                      <span>Editable</span>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <select
                    id="batch-status-select"
                    value={draftBatchStatus}
                    onChange={(e) => {
                      setDraftBatchStatus(e.target.value as BatchStatus);
                      setBatchStatusSaved(false);
                    }}
                    className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-semibold border border-[#D9E2EC] rounded-md bg-white text-[#102A43] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
                  >
                    <option value="Draft">Draft</option>
                    <option value="Submitted to Bank">Submitted to Bank</option>
                    <option value="Partially Realized">Partially Realized</option>
                    <option value="Cleared">Cleared</option>
                    <option value="Returned / Bounced">Returned / Bounced</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateBatch(activeBatch.id, { status: draftBatchStatus });
                      setBatchStatusSaved(true);
                      setTimeout(() => setBatchStatusSaved(false), 2500);
                    }}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-[#102A43] rounded-md hover:bg-[#176B87] transition-colors whitespace-nowrap shrink-0"
                  >
                    {batchStatusSaved ? 'Updated' : 'Update'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Filters & Tally/SAP Export Toolbar */}
      <section className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden shadow-xs">
        <div className="p-4 border-b border-[#D9E2EC] space-y-3">
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 flex-1">
              <div className="relative min-w-[240px] flex-1 max-w-sm">
                <Search
                  className="w-3.5 h-3.5 text-[#627D98] absolute left-3 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search party, cheque #, invoice, MICR..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53] placeholder:text-[#627D98] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
                />
              </div>

              <select
                aria-label="Filter by deposit bank account"
                value={filterBankId}
                onChange={(e) => setFilterBankId(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
              >
                <option value="ALL">All Deposit Accounts</option>
                {bankAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.bankName} — {acc.accountType}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by clearing type"
                value={filterClearingType}
                onChange={(e) => setFilterClearingType(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
              >
                <option value="ALL">All Clearing Types</option>
                <option value="High-Value Clearing">High-Value Clearing</option>
                <option value="Local CTS Clearing">Local CTS Clearing</option>
                <option value="Same-Bank Transfer">Same-Bank Transfer</option>
                <option value="Outstation">Outstation</option>
              </select>

              <select
                aria-label="Filter by status"
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
              >
                <option value="ALL">All Statuses</option>
                <option value="Draft">Draft</option>
                <option value="Submitted to Bank">Submitted to Bank</option>
                <option value="Cleared">Cleared</option>
                <option value="Returned / Bounced">Returned / Bounced</option>
                <option value="Settled / Recovered">Settled / Recovered</option>
                <option value="RECEIVED_VIA_NETBANKING">Received via Net Banking</option>
                <option value="Re-Deposited">Re-Deposited</option>
              </select>

              <select
                aria-label="Filter by compliance alerts"
                value={filterCompliance}
                onChange={(e) =>
                  setFilterCompliance(e.target.value as 'ALL' | 'ALERTS')
                }
                className="px-2.5 py-1.5 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
              >
                <option value="ALL">All Instruments</option>
                <option value="ALERTS">PDC / Stale / Duplicate Alerts</option>
              </select>

              <div className="flex items-center gap-1.5 text-xs text-[#627D98]">
                <span>Chq Date:</span>
                <input
                  type="date"
                  aria-label="Cheque date from"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="px-2 py-1 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
                />
                <span>to</span>
                <input
                  type="date"
                  aria-label="Cheque date to"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="px-2 py-1 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
                />
              </div>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#627D98] hover:text-[#102A43] transition-colors"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Reset</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowReconcileModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488] hover:text-white transition-colors whitespace-nowrap shadow-xs"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Upload Bank Statement</span>
              </button>
              <button
                type="button"
                onClick={() => exportChequesToCSV(filteredCheques, batches, bankAccounts)}
                disabled={filteredCheques.length === 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#176B87] bg-white border border-[#176B87]/35 rounded-md hover:bg-[#F4F7FA] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Export CSV (Tally / SAP)</span>
              </button>
            </div>
          </div>

          {recoveryNotice && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 bg-[#16A34A]/10 border border-[#16A34A]/30 rounded-md text-xs text-[#243B53]"
            >
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="w-4 h-4 text-[#16A34A] shrink-0"
                  aria-hidden="true"
                />
                <span>{recoveryNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setRecoveryNotice(null)}
                aria-label="Dismiss recovery alert"
                className="p-1 text-[#16A34A] hover:text-[#102A43] rounded hover:bg-[#16A34A]/15 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {reconcileAlert && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 bg-[#16A34A]/10 border border-[#16A34A]/30 rounded-md text-xs text-[#243B53]"
            >
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="w-4 h-4 text-[#16A34A] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  <strong className="font-semibold text-[#102A43]">
                    {[
                      reconcileAlert.clearedCount > 0
                        ? `${reconcileAlert.clearedCount} cheque${
                            reconcileAlert.clearedCount === 1 ? '' : 's'
                          } marked Cleared`
                        : '',
                      reconcileAlert.returnedCount > 0
                        ? `${reconcileAlert.returnedCount} cheque${
                            reconcileAlert.returnedCount === 1 ? '' : 's'
                          } marked Returned`
                        : '',
                      reconcileAlert.otherCount > 0
                        ? `${reconcileAlert.otherCount} other bank txn${
                            reconcileAlert.otherCount === 1 ? '' : 's'
                          } posted to Day Book`
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'Bank statement reconciled'}
                  </strong>{' '}
                  <span className="text-[#243B53]">
                    from {reconcileAlert.fileName}. Ledger &amp; Day Book have been
                    updated.
                  </span>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onNavigateDayBook && (
                  <button
                    type="button"
                    onClick={onNavigateDayBook}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#176B87] bg-white border border-[#176B87]/35 rounded hover:bg-[#F4F7FA] transition-colors whitespace-nowrap"
                  >
                    <span>Open Day Book</span>
                  </button>
                )}
                {scopedReturnedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => onNavigateReturnAck(batchScope)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#DC2626] bg-white border border-[#DC2626]/30 rounded hover:bg-[#DC2626]/5 transition-colors whitespace-nowrap"
                  >
                    <FileCheck2 className="w-3 h-3" aria-hidden="true" />
                    <span>Generate Return Cheque Acknowledgement</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setReconcileAlert(null)}
                  aria-label="Dismiss reconciliation alert"
                  className="p-1 text-[#16A34A] hover:text-[#102A43] rounded hover:bg-[#16A34A]/15 transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Bulk Action Bar when rows are selected */}
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2 bg-[#102A43] text-white rounded-md text-xs">
              <div className="font-medium">
                {selectedIds.length} instrument{selectedIds.length > 1 ? 's' : ''} selected
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleBulkStatus('Submitted to Bank')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#176B87] hover:bg-[#176B87]/80 border border-white/15 rounded text-xs font-medium transition-colors"
                >
                  <Send className="w-3 h-3" aria-hidden="true" />
                  <span>Mark Submitted</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkStatus('Cleared')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#14B8A6] hover:bg-[#0D9488] text-[#102A43] hover:text-white rounded text-xs font-semibold transition-colors"
                >
                  <Check className="w-3 h-3" aria-hidden="true" />
                  <span>Mark Cleared</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="px-2.5 py-1 text-[#D9E2EC] hover:text-white transition-colors"
                >
                  Clear Selection
                </button>
              </div>
            </div>
          )}
        </div>

        {/* High-Density Clearing Ledger Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#D9E2EC] bg-[#F4F7FA] text-[11px] font-semibold text-[#627D98] tracking-wide">
                <th className="py-2.5 pl-4 pr-2 w-9">
                  <input
                    type="checkbox"
                    aria-label="Select all visible cheques"
                    disabled={filteredCheques.length === 0}
                    checked={allSelected}
                    onChange={toggleSelectAll}
                    className="rounded border-[#D9E2EC] text-[#14B8A6] focus:ring-[#14B8A6]/40 disabled:opacity-40"
                  />
                </th>
                <th className="py-2.5 px-2.5 w-11">S.No</th>
                <th className="py-2.5 px-3">Cheque Date</th>
                <th className="py-2.5 px-3">Cheque # / MICR</th>
                <th className="py-2.5 px-3">Drawee Bank &amp; Branch</th>
                <th className="py-2.5 px-3">Party / Invoice Ref</th>
                <th className="py-2.5 px-3">Clearing &amp; Deposit A/c</th>
                <th className="py-2.5 px-3 text-right">Amount (₹)</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 pl-3 pr-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D9E2EC] text-xs">
              {filteredCheques.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 px-6 text-center">
                    <div className="max-w-md mx-auto space-y-2">
                      <p className="text-sm font-medium text-[#102A43]">
                        No cheques match the current view
                      </p>
                      <p className="text-xs text-[#627D98]">
                        {hasActiveFilters
                          ? 'Clear your search or filter criteria to inspect all instruments in this schedule.'
                          : 'Start logging corporate cheques into this clearing batch using high-speed keyboard entry.'}
                      </p>
                      <div className="pt-2 flex items-center justify-center gap-3">
                        {hasActiveFilters ? (
                          <button
                            type="button"
                            onClick={resetFilters}
                            className="px-3.5 py-1.5 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA]"
                          >
                            Reset Filters
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={onNavigateRapidEntry}
                            className="px-3.5 py-1.5 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488] hover:text-white transition-colors"
                          >
                            Open Rapid Cheque Entry
                          </button>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                (() => {
                  const totalPages = Math.max(
                    1,
                    Math.ceil(filteredCheques.length / ledgerPageSize)
                  );
                  const safePage = Math.min(ledgerPage, totalPages);
                  const startIdx = (safePage - 1) * ledgerPageSize;
                  const paginatedCheques = filteredCheques.slice(
                    startIdx,
                    startIdx + ledgerPageSize
                  );
                  return paginatedCheques.map((chq, idx) => {
                  const batch = batchMap.get(chq.batchId);
                  const depositAcc = bankMap.get(chq.companyBankAccountId);
                  const dateEval = evaluateChequeDate(
                    chq.chequeDate,
                    batch?.depositDate || '2026-11-17'
                  );
                  const isDup = Boolean(
                    findDuplicateCheque(cheques, chq.chequeNumber, chq.draweeBank, chq.id)
                  );
                  const isHighVal = chq.amount >= 200000;
                  const isRowLocked = Boolean(batch?.isLocked);
                  const schedMatch =
                    chq.scheduleId && chq.scheduleItemId
                      ? scheduleItemMap.get(`${chq.scheduleId}::${chq.scheduleItemId}`)
                      : undefined;
                  const canDeferOrHoldRow =
                    chq.status === 'Draft' &&
                    !isRowLocked &&
                    Boolean(schedMatch);

                  return (
                    <tr
                      key={chq.id}
                      className={`hover:bg-[#F4F7FA]/80 transition-colors ${
                        dateEval.flag !== 'VALID' || isDup
                          ? 'bg-[#F59E0B]/5'
                          : ''
                      }`}
                    >
                      <td className="py-2.5 pl-4 pr-2 align-top">
                        <input
                          type="checkbox"
                          aria-label={`Select cheque ${chq.chequeNumber}`}
                          checked={selectedIds.includes(chq.id)}
                          onChange={() => toggleSelectOne(chq.id)}
                          className="mt-0.5 rounded border-[#D9E2EC] text-[#14B8A6] focus:ring-[#14B8A6]/40"
                        />
                      </td>
                      <td className="py-2.5 px-2.5 align-top font-mono-num text-[#627D98]">
                        {String(startIdx + idx + 1).padStart(2, '0')}
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="font-mono-num font-medium text-[#243B53] whitespace-nowrap">
                          {formatIndianDate(chq.chequeDate)}
                        </div>
                        <ComplianceIndicator
                          flag={dateEval.flag}
                          isDuplicate={isDup}
                          isHighValue={false}
                        />
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="font-mono-num font-semibold text-[#102A43]">
                          {chq.chequeNumber}
                        </div>
                        <div className="font-mono-num text-[11px] text-[#627D98]">
                          MICR {chq.micrCode}
                        </div>
                        {(chq.presentationCount ?? 1) > 1 && (
                          <div className="text-[10px] font-semibold text-[#176B87] mt-0.5">
                            {chq.presentationCount}
                            {chq.presentationCount === 2
                              ? 'nd'
                              : chq.presentationCount === 3
                              ? 'rd'
                              : 'th'}{' '}
                            Presentation
                          </div>
                        )}
                        {chq.installmentNumber === 1 &&
                          (chq.status === 'Returned / Bounced' ||
                            chq.hasBounceHistory) && (
                            <span className="mt-0.5 inline-block px-1.5 py-0.5 rounded bg-[#DC2626]/10 border border-[#DC2626]/30 text-[9px] font-bold text-[#DC2626]">
                              1ST DUE BOUNCED
                            </span>
                          )}
                        {chq.status === 'Returned / Bounced' &&
                          (chq.maxPresentationsReached ||
                            (chq.presentationCount ?? 1) >=
                              maxPresentationsAllowed) && (
                            <span className="mt-0.5 ml-1 inline-block px-1.5 py-0.5 rounded bg-[#102A43] text-white text-[9px] font-bold">
                              DEPOSIT LOCKED
                            </span>
                          )}
                        {chq.replacesChequeNumber && (
                          <div className="text-[10px] font-medium text-[#16A34A] mt-0.5 font-mono-num">
                            Replaces #{chq.replacesChequeNumber}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="font-medium text-[#243B53]">{chq.draweeBank}</div>
                        <div className="text-[11px] text-[#627D98]">{chq.draweeBranch}</div>
                      </td>
                      <td className="py-2.5 px-3 align-top max-w-[230px]">
                        {onOpenCustomerDocuments ? (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenCustomerDocuments({
                                customerKey: getCustomerKey(
                                  chq.customerCode,
                                  chq.partyName
                                ),
                                linkChequeId: chq.id,
                              })
                            }
                            title={`Open Customer Profile & Documents for ${chq.partyName}`}
                            className="font-medium text-[#102A43] hover:text-[#176B87] hover:underline truncate text-left block max-w-full"
                          >
                            {chq.partyName}
                          </button>
                        ) : (
                          <div
                            className="font-medium text-[#102A43] truncate"
                            title={chq.partyName}
                          >
                            {chq.partyName}
                          </div>
                        )}
                        <div className="text-[11px] text-[#627D98] flex items-center gap-1.5 truncate">
                          <span className="font-mono-num">{chq.customerCode || '—'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-num">{chq.invoiceRef || '—'}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <div className="text-[#243B53] font-medium whitespace-nowrap">
                          {chq.clearingType}
                        </div>
                        <div className="text-[11px] text-[#627D98] truncate max-w-[175px]">
                          {depositAcc
                            ? `${depositAcc.bankName.replace(' Ltd.', '')} · ${depositAcc.accountNumber.slice(-4)}`
                            : '—'}
                          {isHighVal ? ' · ≥₹2L' : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 align-top text-right">
                        <div className="font-mono-num font-semibold text-[#102A43] whitespace-nowrap">
                          {formatINR(chq.amount)}
                        </div>
                        {chq.status === 'Returned / Bounced' && chq.penaltyAmount ? (
                          <div className="font-mono-num text-[11px] text-[#DC2626] whitespace-nowrap">
                            Penalty: {formatINR(chq.penaltyAmount)}
                          </div>
                        ) : null}
                        {(chq.recoveredAmount ?? 0) > 0 && (
                          <div className="font-mono-num text-[10px] text-[#16A34A] whitespace-nowrap">
                            Paid: {formatINR(chq.recoveredAmount ?? 0)}
                            {(chq.recoveredAmount ?? 0) < chq.amount &&
                              ` · Bal: ${formatINR(
                                Math.max(0, chq.amount - (chq.recoveredAmount ?? 0))
                              )}`}
                          </div>
                        )}
                        {(chq.bounceChargesCollected ?? 0) > 0 && (
                          <div className="font-mono-num text-[10px] text-[#627D98] whitespace-nowrap">
                            Chgs Coll: {formatINR(chq.bounceChargesCollected ?? 0)}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <select
                          aria-label={`Status for cheque ${chq.chequeNumber}`}
                          value={chq.status}
                          onChange={(e) => {
                            const nextStatus = e.target.value as ChequeStatus;
                            if (nextStatus === 'Returned / Bounced') {
                              setBounceTarget(chq);
                            } else {
                              onUpdateChequeStatus([chq.id], nextStatus);
                            }
                          }}
                          className={`px-2 py-1 text-[11px] font-semibold rounded border bg-white focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 ${
                            chq.status === 'Cleared' ||
                            chq.status === 'Settled / Recovered' ||
                            chq.status === 'RECEIVED_VIA_NETBANKING'
                              ? 'border-[#16A34A]/40 text-[#16A34A]'
                              : chq.status === 'Re-Deposited'
                              ? 'border-[#176B87]/40 text-[#176B87]'
                              : chq.status === 'Submitted to Bank'
                              ? 'border-[#2563EB]/40 text-[#2563EB]'
                              : chq.status === 'Returned / Bounced'
                              ? 'border-[#DC2626]/40 text-[#DC2626]'
                              : 'border-[#64748B]/40 text-[#64748B]'
                          }`}
                        >
                          <option value="Draft">Draft</option>
                          <option value="Submitted to Bank">Submitted to Bank</option>
                          <option value="Cleared">Cleared</option>
                          <option value="Returned / Bounced">Returned / Bounced</option>
                          <option value="Settled / Recovered">Settled / Recovered</option>
                          <option value="RECEIVED_VIA_NETBANKING">Received via Net Banking</option>
                          <option value="Re-Deposited">Re-Deposited</option>
                        </select>
                        {chq.status === 'Returned / Bounced' && (
                          <div className="mt-1 space-y-1">
                            <button
                              type="button"
                              onClick={() => setBounceTarget(chq)}
                              title="Edit Reason of Return"
                              className="block text-left text-[11px] text-[#DC2626] hover:text-[#B91C1C] underline decoration-dotted max-w-[165px] truncate"
                            >
                              {chq.bounceReason || 'Specify Reason of Return'}
                            </button>
                            {onExecuteRecoveryAction && (
                              <button
                                type="button"
                                onClick={() => setRecoveryTarget(chq)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold text-[#102A43] bg-[#14B8A6] hover:bg-[#0D9488] hover:text-white rounded transition-colors whitespace-nowrap"
                              >
                                <Wallet className="w-2.5 h-2.5" aria-hidden="true" />
                                <span>Mark Received / Action</span>
                              </button>
                            )}
                          </div>
                        )}
                        {(chq.status === 'Settled / Recovered' ||
                          chq.status === 'RECEIVED_VIA_NETBANKING') && (
                          <div className="mt-1 space-y-0.5 text-[10px] text-[#627D98]">
                            <div className="font-mono-num truncate max-w-[165px] text-[#16A34A] font-medium">
                              {chq.settledViaMode || chq.recoveryMode || 'Net Banking'}
                              {chq.replacementChequeNumber
                                ? ` (#${chq.replacementChequeNumber})`
                                : chq.recoveryRef
                                ? ` · ${chq.recoveryRef}`
                                : ''}
                            </div>
                            {chq.hasBounceHistory && chq.bounceReason && (
                              <div className="text-[10px] text-[#DC2626]/80 truncate max-w-[165px]">
                                Prev Bounce: {chq.bounceReason}
                              </div>
                            )}
                            {(chq.recoveredAmount ?? 0) < chq.amount &&
                              onExecuteRecoveryAction && (
                                <button
                                  type="button"
                                  onClick={() => setRecoveryTarget(chq)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold text-[#B45309] bg-[#F59E0B]/10 border border-[#F59E0B]/40 hover:bg-[#F59E0B]/20 rounded transition-colors whitespace-nowrap"
                                >
                                  <Wallet className="w-2.5 h-2.5" aria-hidden="true" />
                                  <span>Add Part Payment</span>
                                </button>
                              )}
                          </div>
                        )}
                        {chq.status === 'Re-Deposited' && chq.reDepositedToBatchRef && (
                          <div className="mt-1 text-[10px] font-mono-num text-[#176B87] truncate max-w-[165px]">
                            Moved → {chq.reDepositedToBatchRef}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pl-3 pr-4 align-top text-right">
                        <div className="inline-flex items-center justify-end gap-1">
                          {(chq.status === 'Returned / Bounced' ||
                            (chq.status === 'Settled / Recovered' &&
                              (chq.recoveredAmount ?? 0) < chq.amount)) &&
                            onExecuteRecoveryAction && (
                              <button
                                type="button"
                                onClick={() => setRecoveryTarget(chq)}
                                title="Record Recovery / Action"
                                className="p-1.5 text-[#176B87] hover:text-[#102A43] hover:bg-[#F4F7FA] rounded transition-colors"
                              >
                                <Wallet className="w-3.5 h-3.5" />
                              </button>
                            )}
                          {chq.status === 'Draft' && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateChequeStatus([chq.id], 'Submitted to Bank')
                              }
                              title="Mark Submitted to Bank"
                              className="p-1.5 text-[#627D98] hover:text-[#2563EB] hover:bg-[#2563EB]/10 rounded transition-colors"
                            >
                              <Send className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {(chq.status === 'Draft' ||
                            chq.status === 'Submitted to Bank') && (
                            <button
                              type="button"
                              onClick={() => onUpdateChequeStatus([chq.id], 'Cleared')}
                              title="Mark Cleared"
                              className="p-1.5 text-[#627D98] hover:text-[#16A34A] hover:bg-[#16A34A]/10 rounded transition-colors"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {chq.status !== 'Returned / Bounced' &&
                            chq.status !== 'Settled / Recovered' &&
                            chq.status !== 'Re-Deposited' && (
                              <button
                                type="button"
                                onClick={() => setBounceTarget(chq)}
                                title="Record Return / Bounce"
                                className="p-1.5 text-[#627D98] hover:text-[#DC2626] hover:bg-[#DC2626]/10 rounded transition-colors"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                              </button>
                            )}
                          {onOpenCustomerDocuments && (() => {
                            const cKey = getCustomerKey(
                              chq.customerCode,
                              chq.partyName
                            );
                            const chqDocCount = documents.filter(
                              (d) =>
                                d.linkedChequeId === chq.id ||
                                (!d.linkedChequeId && d.customerKey === cKey)
                            ).length;
                            return (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenCustomerDocuments({
                                    customerKey: cKey,
                                    linkChequeId: chq.id,
                                  })
                                }
                                title="Customer Documents & Attachments"
                                className="inline-flex items-center gap-0.5 p-1.5 text-[#627D98] hover:text-[#176B87] hover:bg-[#176B87]/10 rounded transition-colors"
                              >
                                <Paperclip className="w-3.5 h-3.5" />
                                {chqDocCount > 0 && (
                                  <span className="text-[10px] font-mono-num font-semibold text-[#176B87]">
                                    {chqDocCount}
                                  </span>
                                )}
                              </button>
                            );
                          })()}
                          <button
                            type="button"
                            onClick={() => setHistoryDrawerCheque(chq)}
                            title="View Cheque Activity History"
                            className="p-1.5 text-[#627D98] hover:text-[#102A43] hover:bg-[#F4F7FA] rounded transition-colors"
                          >
                            <History className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onEditCheque(chq)}
                            title={
                              isRowLocked
                                ? 'Update Status (Core fields locked)'
                                : 'Edit Cheque'
                            }
                            className="p-1.5 text-[#627D98] hover:text-[#102A43] hover:bg-[#F4F7FA] rounded transition-colors"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          {isRowLocked ? (
                            <span
                              title="Batch locked: items cannot be deleted"
                              className="p-1.5 text-[#D4AF37] cursor-not-allowed inline-flex items-center"
                            >
                              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onDeleteCheque(chq.id)}
                              title="Delete Cheque"
                              className="p-1.5 text-[#627D98] hover:text-[#DC2626] hover:bg-[#DC2626]/10 rounded transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                        {canDeferOrHoldRow && schedMatch && (
                          <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1">
                            {onDeferScheduledCheque && (
                              <button
                                type="button"
                                onClick={() => {
                                  setDeferModalTarget({
                                    cheque: chq,
                                    schedule: schedMatch.schedule,
                                    item: schedMatch.item,
                                  });
                                  setDeferNewDate(schedMatch.item.effectiveDate);
                                  setDeferReason('Customer requested date shift');
                                  setDeferError(null);
                                }}
                                title="Reschedule / Defer PDC Date (auto-moves to new date's Draft batch)"
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded hover:bg-[#F4F7FA] whitespace-nowrap"
                              >
                                <CalendarClock className="w-2.5 h-2.5 text-[#176B87]" />
                                <span>Defer</span>
                              </button>
                            )}
                            {onHoldScheduledCheque && (
                              <button
                                type="button"
                                onClick={() => {
                                  setHoldModalTarget({
                                    cheque: chq,
                                    schedule: schedMatch.schedule,
                                    item: schedMatch.item,
                                  });
                                  setHoldExpectedDate(
                                    schedMatch.item.effectiveDate ||
                                      new Date().toISOString().slice(0, 10)
                                  );
                                  setHoldReason(
                                    'Do Not Deposit — Customer paying via Net Banking / UPI'
                                  );
                                  setHoldError(null);
                                }}
                                title="Do Not Deposit — Hold for Net Banking & remove from Draft batch"
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-medium text-[#B45309] bg-[#F59E0B]/10 border border-[#F59E0B]/30 rounded hover:bg-[#F59E0B]/20 whitespace-nowrap"
                              >
                                <PauseCircle className="w-2.5 h-2.5" />
                                <span>Hold NB</span>
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                });
                })()
              )}
            </tbody>
            {filteredCheques.length > 0 && (
              <tfoot>
                <tr className="border-t-2 border-[#D9E2EC] bg-[#F4F7FA] text-xs font-semibold text-[#102A43]">
                  <td colSpan={7} className="py-3 px-4 text-right">
                    Schedule Total ({filteredCheques.length} Instruments):
                  </td>
                  <td className="py-3 px-3 text-right font-mono-num whitespace-nowrap">
                    {formatINR(kpis.totalAmount)}
                  </td>
                  <td colSpan={2} className="py-3 px-3 text-xs font-normal text-[#627D98]">
                    {formatIndianShort(kpis.totalAmount)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* High-Volume Ledger Pagination Footer */}
        {filteredCheques.length > 0 && (() => {
          const totalPages = Math.max(
            1,
            Math.ceil(filteredCheques.length / ledgerPageSize)
          );
          const safePage = Math.min(ledgerPage, totalPages);
          const startRow = (safePage - 1) * ledgerPageSize + 1;
          const endRow = Math.min(
            filteredCheques.length,
            safePage * ledgerPageSize
          );
          return (
            <div className="px-4 py-3 border-t border-[#D9E2EC] bg-[#F4F7FA] flex flex-wrap items-center justify-between gap-3 text-xs text-[#627D98]">
              <div className="font-mono-num">
                Showing <strong className="text-[#102A43]">{startRow}</strong>–
                <strong className="text-[#102A43]">{endRow}</strong> of{' '}
                <strong className="text-[#102A43]">{filteredCheques.length}</strong>{' '}
                instrument{filteredCheques.length === 1 ? '' : 's'}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5">
                  <span>Rows:</span>
                  <select
                    aria-label="Rows per page"
                    value={ledgerPageSize}
                    onChange={(e) =>
                      setLedgerPageSize(Number(e.target.value) as 25 | 50 | 100)
                    }
                    className="px-2 py-1 text-xs font-mono-num border border-[#D9E2EC] rounded bg-white text-[#102A43]"
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </label>
                {totalPages > 1 && (
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded hover:bg-[#F4F7FA] disabled:opacity-45"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Prev</span>
                    </button>
                    <span className="font-mono-num px-1.5 text-[#102A43] font-semibold">
                      Page {safePage} / {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() =>
                        setLedgerPage((p) => Math.min(totalPages, p + 1))
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded hover:bg-[#F4F7FA] disabled:opacity-45"
                    >
                      <span>Next</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })()}
      </section>

      {/* Bounce Reason & Penalty Modal */}
      {bounceTarget && (
        <BounceModal
          cheque={bounceTarget}
          maxPresentationsAllowed={maxPresentationsAllowed}
          onClose={() => setBounceTarget(null)}
          onConfirm={(data) => {
            onUpdateChequeStatus([bounceTarget.id], 'Returned / Bounced', data);
            setBounceTarget(null);
          }}
        />
      )}

      {/* Lock Batch / Maker-Checker Password Bypass Modal */}
      {lockModalMode && activeBatch && (
        <BatchLockModal
          mode={lockModalMode}
          batch={activeBatch}
          chequeCount={
            cheques.filter((c) => c.batchId === activeBatch.id).length
          }
          batchTotalAmount={cheques
            .filter((c) => c.batchId === activeBatch.id)
            .reduce((sum, c) => sum + c.amount, 0)}
          corporateCheckerPassword={corporateCheckerPassword}
          onClose={() => setLockModalMode(null)}
          onConfirmLock={(password, actorName) => {
            onLockBatch(activeBatch.id, password, actorName);
            setSelectedIds([]);
            setLockModalMode(null);
          }}
          onConfirmUnlock={(actorRole, actorName, reason) => {
            onUnlockBatch(activeBatch.id, actorRole, actorName, reason);
            setLockModalMode(null);
          }}
        />
      )}

      {/* Create New Daily Clearing Batch Modal */}
      {showNewBatchModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#102A43]/60 backdrop-blur-[1px] p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md bg-white border border-[#D9E2EC] rounded-lg shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#102A43]">
                Create New Daily Clearing Batch
              </h3>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#243B53] mb-1">
                  Deposit Date
                </label>
                <input
                  type="date"
                  value={newBatchDate}
                  onChange={(e) => setNewBatchDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#D9E2EC] rounded-md text-[#243B53] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#243B53] mb-1">
                  Primary Deposit Bank Account
                </label>
                <select
                  value={newBatchBankId}
                  onChange={(e) => setNewBatchBankId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-[#D9E2EC] rounded-md text-[#243B53] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
                >
                  {bankAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.bankName} — {acc.accountType} ({acc.accountNumber})
                    </option>
                  ))}
                </select>
              </div>
              <div className="p-3 bg-[#F4F7FA] border border-[#D9E2EC] rounded-md text-xs text-[#627D98] flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
                <span>
                  A sequential FY batch reference (e.g. CLR/2026-27/NOV/0043) will be
                  assigned automatically.
                </span>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewBatchModal(false)}
                className="px-4 py-2 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onCreateBatch(newBatchDate, newBatchBankId);
                  setShowNewBatchModal(false);
                }}
                className="px-4 py-2 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488] hover:text-white transition-colors"
              >
                Create Batch
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Bank Statement Auto-Reconciliation Modal */}
      {showReconcileModal && (
        <BankStatementReconcileModal
          cheques={cheques}
          batches={batches}
          bankAccounts={bankAccounts}
          customers={customers}
          existingDayBookEntries={dayBookEntries}
          existingStatements={reconciledStatements}
          onQuickAddBankAccount={onQuickAddBankAccount}
          onConfirmReconcile={(payload) => {
            onReconcileReturnedCheques(payload);
            const clearedCount = payload.chequeUpdates.filter(
              (u) => u.matchType === 'CLEARED' || u.targetStatus === 'Cleared'
            ).length;
            const returnedCount = payload.chequeUpdates.length - clearedCount;
            setReconcileAlert({
              clearedCount,
              returnedCount,
              otherCount: payload.otherTransactions.length,
              fileName: payload.fileName,
            });
            setShowReconcileModal(false);
          }}
          onClose={() => setShowReconcileModal(false)}
        />
      )}

      {/* Cheque Activity History Slide-Over Drawer */}
      {historyDrawerCheque && (
        <ChequeActivityDrawer
          cheque={historyDrawerCheque}
          batch={batchMap.get(historyDrawerCheque.batchId)}
          logs={auditLogs.filter((l) => l.chequeId === historyDrawerCheque.id)}
          onClose={() => setHistoryDrawerCheque(null)}
        />
      )}

      {/* Re-Deposit & Replacement / Recovery Action Modal */}
      {recoveryTarget && onExecuteRecoveryAction && (
        <RecoveryActionModal
          cheque={recoveryTarget}
          batches={batches}
          bankAccounts={bankAccounts}
          activeBatchId={activeBatchId}
          maxPresentationsAllowed={maxPresentationsAllowed}
          existingCheques={cheques}
          existingDayBookEntries={dayBookEntries}
          onClose={() => setRecoveryTarget(null)}
          onSubmit={(submission) => {
            onExecuteRecoveryAction(recoveryTarget.id, submission);
            const msg =
              submission.choice === 'RE_PRESENT'
                ? `Cheque #${recoveryTarget.chequeNumber} moved to Re-Deposit (${
                    (recoveryTarget.presentationCount || 1) + 1
                  }${
                    (recoveryTarget.presentationCount || 1) + 1 === 2
                      ? 'nd'
                      : (recoveryTarget.presentationCount || 1) + 1 === 3
                      ? 'rd'
                      : 'th'
                  }-time presentation).`
                : submission.choice === 'REPLACEMENT_CHEQUE'
                ? `Replacement cheque #${submission.newChequeNumber} saved and #${recoveryTarget.chequeNumber} marked Settled / Recovered.`
                : `Marked bounced cheque #${recoveryTarget.chequeNumber} received via ${
                    submission.paymentMode ||
                    (submission.choice === 'CASH' ? 'Cash' : 'Net Banking')
                  } (${formatINR(submission.receivedAmount)} principal${
                    submission.bounceChargesCollected > 0
                      ? ` + ${formatINR(submission.bounceChargesCollected)} penalty`
                      : ''
                  }) & posted CR to Day Book.`;
            setRecoveryNotice(msg);
            setRecoveryTarget(null);
          }}
        />
      )}

      {/* Direct Defer PDC Date Modal from Draft Batch */}
      {deferModalTarget && (() => {
        const preview = deferNewDate
          ? resolveEffectiveWorkingDate(deferNewDate, true, bankHolidays)
          : null;
        const staleDays = preview
          ? daysDiffIso(preview.effectiveDate, deferModalTarget.item.originalDate)
          : 0;
        const isStaleBlocked = staleDays > 90;

        return (
          <div
            className="fixed inset-0 z-50 bg-[#102A43]/60 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="dash-defer-pdc-title"
          >
            <div className="bg-white border border-[#D9E2EC] rounded-lg max-w-md w-full overflow-hidden shadow-xl">
              <div className="px-5 py-3.5 border-b border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-[#176B87]" />
                  <h3
                    id="dash-defer-pdc-title"
                    className="text-sm font-semibold text-[#102A43]"
                  >
                    Reschedule / Defer PDC from Draft Batch
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setDeferModalTarget(null)}
                  className="p-1 text-[#627D98] hover:text-[#102A43] rounded"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 text-xs">
                <div className="p-3 bg-[#F4F7FA] border border-[#D9E2EC] rounded-md space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#627D98]">Party:</span>
                    <strong className="text-[#102A43]">
                      {deferModalTarget.schedule.customerName}
                    </strong>
                  </div>
                  <div className="flex justify-between font-mono-num">
                    <span className="text-[#627D98]">Cheque #:</span>
                    <strong className="text-[#102A43]">
                      {deferModalTarget.item.chequeNumber} ·{' '}
                      {formatINR(deferModalTarget.item.amount)}
                    </strong>
                  </div>
                  <div className="flex justify-between font-mono-num">
                    <span className="text-[#627D98]">Original Leaf Date:</span>
                    <strong className="text-[#243B53]">
                      {formatIndianDate(deferModalTarget.item.originalDate)}
                    </strong>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#243B53] mb-1">
                    Requested New Deposit Date <span className="text-[#DC2626]">*</span>
                  </label>
                  <input
                    type="date"
                    value={deferNewDate}
                    onChange={(e) => {
                      setDeferNewDate(e.target.value);
                      setDeferError(null);
                    }}
                    className="w-full px-3 py-2 text-xs font-mono-num border border-[#D9E2EC] rounded-md bg-white text-[#102A43]"
                  />
                  {preview && (
                    <div className="mt-1.5 text-[11px] space-y-0.5">
                      <div className="text-[#243B53]">
                        Auto-Moves to Draft Batch Date:{' '}
                        <strong className="font-mono-num text-[#102A43]">
                          {formatIndianDate(preview.effectiveDate)}
                        </strong>
                        {preview.shiftReason && (
                          <span className="ml-1.5 text-[#B45309]">
                            ({preview.shiftReason})
                          </span>
                        )}
                      </div>
                      <div
                        className={`font-mono-num ${
                          isStaleBlocked ? 'text-[#DC2626] font-semibold' : 'text-[#627D98]'
                        }`}
                      >
                        Instrument Age from Original Date: {staleDays} / 90 days max
                      </div>
                    </div>
                  )}
                </div>

                {isStaleBlocked && (
                  <div className="p-2.5 bg-[#DC2626]/10 border border-[#DC2626]/30 rounded text-[11px] text-[#DC2626] flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      RBI 90-day stale cheque guard: Cannot defer beyond 90 days from {formatIndianDate(deferModalTarget.item.originalDate)}.
                    </span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-[#243B53] mb-1">
                    Reason / Audit Note <span className="text-[#DC2626]">*</span>
                  </label>
                  <input
                    type="text"
                    value={deferReason}
                    onChange={(e) => setDeferReason(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53]"
                  />
                </div>

                {deferError && (
                  <p className="text-xs text-[#DC2626] font-medium">{deferError}</p>
                )}
              </div>

              <div className="px-5 py-3.5 border-t border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeferModalTarget(null)}
                  className="px-4 py-2 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!deferNewDate || !deferReason.trim() || isStaleBlocked}
                  onClick={() => {
                    if (!onDeferScheduledCheque || !deferModalTarget) return;
                    const res = onDeferScheduledCheque({
                      scheduleId: deferModalTarget.schedule.id,
                      scheduledChequeId: deferModalTarget.item.id,
                      newDate: deferNewDate,
                      reason: deferReason.trim(),
                    });
                    if (res && !res.ok) {
                      setDeferError(res.error || 'Could not defer PDC.');
                      return;
                    }
                    setRecoveryNotice(
                      `Deferred Cheque #${deferModalTarget.item.chequeNumber} (${deferModalTarget.schedule.customerName}) and auto-moved to ${formatIndianDate(preview?.effectiveDate || deferNewDate)} Draft batch.`
                    );
                    setDeferModalTarget(null);
                  }}
                  className="px-4 py-2 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488] disabled:opacity-45 transition-colors"
                >
                  Move to New Date Batch
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Direct Do Not Deposit / Hold for Net Banking Modal from Draft Batch */}
      {holdModalTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#102A43]/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dash-hold-nb-title"
        >
          <div className="bg-white border border-[#D9E2EC] rounded-lg max-w-md w-full overflow-hidden shadow-xl">
            <div className="px-5 py-3.5 border-b border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <PauseCircle className="w-4 h-4 text-[#B45309]" />
                <h3
                  id="dash-hold-nb-title"
                  className="text-sm font-semibold text-[#102A43]"
                >
                  Do Not Deposit — Hold for Net Banking
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setHoldModalTarget(null)}
                className="p-1 text-[#627D98] hover:text-[#102A43] rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="p-3 bg-[#F59E0B]/10 border border-[#F59E0B]/30 rounded-md text-[#243B53]">
                Cheque <strong>#{holdModalTarget.item.chequeNumber}</strong> (
                <strong className="font-mono-num">
                  {formatINR(holdModalTarget.item.amount)}
                </strong>
                ) for <strong>{holdModalTarget.schedule.customerName}</strong> will be immediately removed from this Draft clearing batch and held until Net Banking UTR is recorded.
              </div>

              <div>
                <label className="block text-xs font-medium text-[#243B53] mb-1">
                  Expected Net Banking Payment Date
                </label>
                <input
                  type="date"
                  value={holdExpectedDate}
                  onChange={(e) => setHoldExpectedDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono-num border border-[#D9E2EC] rounded-md bg-white text-[#102A43]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#243B53] mb-1">
                  Hold Reason <span className="text-[#DC2626]">*</span>
                </label>
                <input
                  type="text"
                  value={holdReason}
                  onChange={(e) => {
                    setHoldReason(e.target.value);
                    setHoldError(null);
                  }}
                  className="w-full px-3 py-2 text-xs border border-[#D9E2EC] rounded-md bg-white text-[#243B53]"
                />
              </div>

              {holdError && (
                <p className="text-xs text-[#DC2626] font-medium">{holdError}</p>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-[#D9E2EC] bg-[#F4F7FA] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setHoldModalTarget(null)}
                className="px-4 py-2 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!holdReason.trim()}
                onClick={() => {
                  if (!onHoldScheduledCheque || !holdModalTarget) return;
                  const res = onHoldScheduledCheque({
                    scheduleId: holdModalTarget.schedule.id,
                    scheduledChequeId: holdModalTarget.item.id,
                    expectedPaymentDate: holdExpectedDate || undefined,
                    reason: holdReason.trim(),
                  });
                  if (res && !res.ok) {
                    setHoldError(res.error || 'Could not place cheque on hold.');
                    return;
                  }
                  setRecoveryNotice(
                    `Removed Cheque #${holdModalTarget.item.chequeNumber} (${holdModalTarget.schedule.customerName}) from Draft batch and placed on Net Banking Hold.`
                  );
                  setHoldModalTarget(null);
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-[#B45309] rounded-md hover:bg-[#92400E] disabled:opacity-45 transition-colors"
              >
                Remove from Batch &amp; Hold
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Building2,
  CalendarCheck2,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileCheck2,
  FilePlus2,
  History,
  Landmark,
  LayoutDashboard,
  Menu,
  Plus,
  Printer,
  ScrollText,
  ShieldCheck,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { AddCompanyModal } from './components/AddCompanyModal';
import { BankHolidayDrawer } from './components/BankHolidayDrawer';
import { ReconcileConfirmPayload } from './components/BankStatementReconcileModal';
import { CustomerScheduleView } from './components/CustomerScheduleView';
import {
  CustomerInitialSelection,
  CustomersView,
} from './components/CustomersView';
import { DashboardView } from './components/DashboardView';
import {
  DayBookView,
  ManualDayBookSubmission,
} from './components/DayBookView';
import { DocumentPreviewModal } from './components/DocumentPreviewModal';
import { EodReportView } from './components/EodReportView';
import {
  LetterAuditPayload,
  LettersCertificatesView,
} from './components/LettersCertificatesView';
import { OverdueReturnedChequeModal } from './components/OverdueReturnedChequeModal';
import { PrintMemoView } from './components/PrintMemoView';
import { RapidEntryView } from './components/RapidEntryView';
import {
  RecoveryActionModal,
  RecoveryActionSubmission,
} from './components/RecoveryActionModal';
import {
  ChecklistFocusTarget,
  ChequeRecoveryPatch,
  ReturnAnalyticsView,
} from './components/ReturnAnalyticsView';
import { ReturnAckView } from './components/ReturnAckView';
import { SettingsView } from './components/SettingsView';
import { SystemAuditLogView } from './components/SystemAuditLogView';
import { deleteDocumentBlob } from './services/documentBlobStore';
import {
  appendDeduplicatedDayBookEntries,
  buildDayBookDedupeKey,
  exportFullBackupJson,
  loadTreasuryState,
  parseBackupJsonState,
  ParsedBackupResult,
  resetTreasuryState,
  saveTreasuryState,
  subscribeToLocalTreasuryUpdates,
} from './services/treasuryStore';
import {
  BankHoliday,
  ChequeEntry,
  ChequeStatus,
  ClearingBatch,
  CompanyBankAccount,
  CompanyWorkspace,
  CorporateProfile,
  CustomerChequeSchedule,
  CustomerDocument,
  CustomerProfile,
  DayBookEntry,
  EodBankSnapshot,
  EodClosureRecord,
  ReconciledStatementRecord,
  RecoveryPaymentMode,
  RecoveryPaymentRecord,
  RecoveryStatus,
  ScheduledChequeStatus,
  SystemAuditLogEntry,
  TreasuryState,
  UserRole,
} from './types/treasury';
import {
  daysDiffIso,
  getDefaultIndianBankHolidays,
  recalculateScheduleDates,
  resolveEffectiveWorkingDate,
  toIsoDate,
} from './utils/bankHolidays';
import {
  deleteScheduleDraftChequesFromCompany,
  deferScheduledChequeInCompany,
  holdScheduledChequeInCompany,
  syncAllSchedulesToDraftBatches,
  syncSingleScheduleToDraftBatches,
} from './utils/scheduleAutoBatch';
import {
  buildCustomerDirectory,
  getCustomerKey,
} from './utils/customerHelpers';
import {
  formatIndianDate,
  formatIndianShort,
  formatINR,
  generateBatchRef,
} from './utils/indianCurrency';
import {
  clearAlertTrackerForCheques,
  evaluateOverdueAlerts,
  OverdueChequeAlertItem,
  recordAlertShownForCheques,
} from './utils/returnedChequeAlerts';

type ActiveModule =
  | 'dashboard'
  | 'day-book'
  | 'eod-report'
  | 'entry'
  | 'schedules'
  | 'customers'
  | 'memo'
  | 'return-ack'
  | 'letters'
  | 'return-analytics'
  | 'audit-log'
  | 'settings';

function createAuditEntry(
  partial: Omit<SystemAuditLogEntry, 'id' | 'timestamp'> & { timestamp?: string }
): SystemAuditLogEntry {
  return {
    id: `syslog-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: partial.timestamp || new Date().toISOString(),
    ...partial,
  };
}

function applyBounceSideEffectsToCompany(params: {
  comp: CompanyWorkspace;
  cheques: ChequeEntry[];
  bouncedCheques: ChequeEntry[];
  now: string;
  actor: string;
}): {
  cheques: ChequeEntry[];
  customers: CustomerProfile[];
  chequeSchedules: CustomerChequeSchedule[];
  logs: SystemAuditLogEntry[];
} {
  const { comp, cheques, bouncedCheques, now, actor } = params;
  if (bouncedCheques.length === 0) {
    return {
      cheques,
      customers: comp.customers || [],
      chequeSchedules: comp.chequeSchedules || [],
      logs: [],
    };
  }

  const maxPres = comp.profile.maxPresentationsAllowed ?? 2;
  const bouncedIds = new Set(bouncedCheques.map((b) => b.id));
  const nextCheques = cheques.map((c) => {
    if (!bouncedIds.has(c.id)) return c;
    const presCount = c.presentationCount || 1;
    return {
      ...c,
      hasBounceHistory: true,
      maxPresentationsReached: presCount >= maxPres,
    };
  });

  // Identify 1st-installment bounces (directly or via linked schedule item)
  const scheduleItemDueMap = new Map<string, number>();
  for (const sch of comp.chequeSchedules || []) {
    for (let idx = 0; idx < (sch.cheques || []).length; idx++) {
      const item = sch.cheques[idx];
      const dueNo = item.dueNumber ?? idx + 1;
      scheduleItemDueMap.set(item.id, dueNo);
      if (item.clearingChequeId) {
        scheduleItemDueMap.set(item.clearingChequeId, dueNo);
      }
    }
  }

  const firstDueBouncedByKey = new Map<string, ChequeEntry>();
  const firstDueScheduleIds = new Set<string>();
  for (const b of bouncedCheques) {
    const inferredDue =
      b.installmentNumber ??
      (b.scheduleItemId ? scheduleItemDueMap.get(b.scheduleItemId) : undefined) ??
      scheduleItemDueMap.get(b.id);
    if (inferredDue === 1) {
      const cKey = getCustomerKey(b.customerCode, b.partyName);
      firstDueBouncedByKey.set(cKey, b);
      if (b.scheduleId) firstDueScheduleIds.add(b.scheduleId);
    }
  }

  let nextCustomers = [...(comp.customers || [])];
  let nextSchedules = comp.chequeSchedules || [];
  const logs: SystemAuditLogEntry[] = [];

  if (firstDueBouncedByKey.size > 0) {
    for (const [cKey, chq] of firstDueBouncedByKey.entries()) {
      const existingIdx = nextCustomers.findIndex(
        (cust) => getCustomerKey(cust.customerCode, cust.partyName) === cKey
      );
      const alreadyFlaggedForCheque =
        existingIdx >= 0 &&
        nextCustomers[existingIdx].firstDueBounceFlagged &&
        nextCustomers[existingIdx].firstDueBounceChequeId === chq.id;

      if (existingIdx >= 0) {
        const cur = nextCustomers[existingIdx];
        nextCustomers[existingIdx] = {
          ...cur,
          firstDueBounceFlagged: true,
          firstDueBounceFlaggedAt: cur.firstDueBounceFlaggedAt || now,
          firstDueBounceChequeId: chq.id,
          firstDueRiskClearedAt: undefined,
          riskTier: 'HIGH_RISK' as const,
          updatedAt: now,
        };
      } else {
        nextCustomers = [
          {
            id: `cust-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            partyName: chq.partyName,
            customerCode: chq.customerCode || '',
            mobileNumber: '',
            firstDueBounceFlagged: true,
            firstDueBounceFlaggedAt: now,
            firstDueBounceChequeId: chq.id,
            riskTier: 'HIGH_RISK' as const,
            updatedAt: now,
          },
          ...nextCustomers,
        ];
      }

      if (!alreadyFlaggedForCheque) {
        logs.push(
          createAuditEntry({
            timestamp: now,
            companyId: comp.id,
            companyName: comp.profile.companyName,
            chequeId: chq.id,
            chequeNumber: chq.chequeNumber,
            customerKey: cKey,
            customerName: chq.partyName,
            actionType: 'FIRST_DUE_BOUNCE_FLAGGED',
            actor,
            description: `Auto-flagged ${chq.partyName} as HIGH RISK (1ST DUE BOUNCED) after Installment #1 cheque #${chq.chequeNumber} bounced.`,
            newValue: '1ST DUE BOUNCED',
          })
        );
      }
    }

    nextSchedules = nextSchedules.map((sch) => {
      const sKey = getCustomerKey(sch.customerCode, sch.customerName);
      if (!firstDueBouncedByKey.has(sKey) && !firstDueScheduleIds.has(sch.id)) {
        return sch;
      }
      return {
        ...sch,
        cheques: (sch.cheques || []).map((item) =>
          item.status === 'Scheduled' || item.status === 'ON_HOLD_NETBANKING'
            ? { ...item, isFirstDueRiskFlagged: true }
            : item
        ),
      };
    });
  }

  return {
    cheques: nextCheques,
    customers: nextCustomers,
    chequeSchedules: nextSchedules,
    logs,
  };
}

export default function App() {
  const [state, setState] = useState<TreasuryState>(() => {
    const loaded = loadTreasuryState();
    const now = new Date().toISOString();
    let changed = false;
    const extraLogs: SystemAuditLogEntry[] = [];

    const normalizedCompanies = loaded.companies.map((comp) => {
      const hasUnbatched = (comp.chequeSchedules || []).some((sch) =>
        (sch.cheques || []).some((item) => item.status === 'Scheduled')
      );
      if (!hasUnbatched) return comp;
      changed = true;
      const actor =
        comp.profile.defaultMaker ||
        comp.profile.defaultChecker ||
        'Treasury Auto-Batch';
      const synced = syncAllSchedulesToDraftBatches({
        company: comp,
        holidays: comp.bankHolidays || [],
        now,
        actor,
        reasonLabel: 'Startup PDC Schedule Auto-Sync',
      });
      extraLogs.push(...synced.logs);
      return {
        ...comp,
        batches: synced.batches,
        cheques: synced.cheques,
        chequeSchedules: synced.chequeSchedules,
        activeBatchId: synced.activeBatchId,
      };
    });

    if (!changed) return loaded;
    return {
      ...loaded,
      companies: normalizedCompanies,
      auditLogs: [...extraLogs, ...(loaded.auditLogs || [])],
    };
  });
  const [activeModule, setActiveModule] = useState<ActiveModule>('dashboard');
  const [returnAckScope, setReturnAckScope] = useState<'active' | 'all'>('active');
  const [editingCheque, setEditingCheque] = useState<ChequeEntry | null>(null);
  const [eodRecoveryTarget, setEodRecoveryTarget] = useState<{
    companyId: string;
    cheque: ChequeEntry;
  } | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [showAddCompanyModal, setShowAddCompanyModal] = useState(false);
  const [showBankHolidayDrawer, setShowBankHolidayDrawer] = useState(false);
  const [currentUserRole, setCurrentUserRole] = useState<UserRole>('Admin');
  const [customerNavSelection, setCustomerNavSelection] =
    useState<CustomerInitialSelection | null>(null);
  const [checklistFocusTarget, setChecklistFocusTarget] =
    useState<ChecklistFocusTarget | null>(null);
  const [alertEvalNowMs, setAlertEvalNowMs] = useState(() => Date.now());
  const [deepLinkDoc, setDeepLinkDoc] = useState<CustomerDocument | null>(null);
  const headerBackupInputRef = useRef<HTMLInputElement | null>(null);
  const [backupNotice, setBackupNotice] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [pendingRestore, setPendingRestore] = useState<
    (Extract<ParsedBackupResult, { ok: true }> & { fileName: string }) | null
  >(null);

  const skipNextLocalSaveRef = useRef(false);

  const resolveDeepLinkDocument = (targetState: TreasuryState) => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const docId = params.get('doc');
    const compId = params.get('company');
    const token = params.get('token');
    if (!docId || !compId) return;
    const targetComp = targetState.companies.find((c) => c.id === compId);
    const foundDoc = targetComp?.documents?.find(
      (d) => d.id === docId && (!token || d.shareToken === token)
    );
    if (targetComp && foundDoc) {
      setState((prev) => {
        if (prev.activeCompanyId === targetComp.id) return prev;
        return { ...prev, activeCompanyId: targetComp.id };
      });
      setCustomerNavSelection({
        customerKey: foundDoc.customerKey,
        tab: 'documents',
      });
      setActiveModule('customers');
      setDeepLinkDoc(foundDoc);
    }
  };

  useEffect(() => {
    if (skipNextLocalSaveRef.current) {
      skipNextLocalSaveRef.current = false;
      return;
    }
    saveTreasuryState(state);
  }, [state]);

  // Keep open browser tabs on the same origin synchronized via localStorage events
  useEffect(() => {
    const unsubscribe = subscribeToLocalTreasuryUpdates((nextState) => {
      skipNextLocalSaveRef.current = true;
      setState(nextState);
    });
    return unsubscribe;
  }, []);

  // Support secure document share links (?doc=...&company=...&token=...)
  useEffect(() => {
    resolveDeepLinkDocument(state);
    // Run once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeCompany =
    state.companies.find((c) => c.id === state.activeCompanyId) ||
    state.companies[0];

  const updateActiveCompany = (
    updater: (company: CompanyWorkspace) => CompanyWorkspace
  ) => {
    setState((prev) => ({
      ...prev,
      companies: prev.companies.map((comp) =>
        comp.id === activeCompany.id ? updater(comp) : comp
      ),
    }));
  };

  const activeBatch =
    activeCompany.batches.find((b) => b.id === activeCompany.activeBatchId) ||
    activeCompany.batches[0];

  const activeBatchTotal = activeCompany.cheques
    .filter((c) => c.batchId === activeBatch?.id)
    .reduce((sum, c) => sum + c.amount, 0);

  const handleSwitchCompany = (companyId: string) => {
    setState((prev) => ({ ...prev, activeCompanyId: companyId }));
    setEditingCheque(null);
  };

  const handleCreateCompany = (workspace: CompanyWorkspace) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const initialBatch = workspace.batches[0];
      const newLogs: SystemAuditLogEntry[] = initialBatch
        ? [
            createAuditEntry({
              timestamp: now,
              companyId: workspace.id,
              companyName: workspace.profile.companyName,
              batchId: initialBatch.id,
              batchRef: initialBatch.batchRef,
              actionType: 'BATCH_CREATED',
              actor:
                workspace.profile.defaultMaker ||
                workspace.profile.defaultChecker ||
                'Treasury User',
              description: `Created company workspace "${workspace.profile.companyName}" with initial batch ${initialBatch.batchRef}.`,
              newValue: 'Draft',
            }),
          ]
        : [];
      return {
        ...prev,
        companies: [...prev.companies, workspace],
        activeCompanyId: workspace.id,
        auditLogs: [...newLogs, ...(prev.auditLogs || [])],
      };
    });
    setEditingCheque(null);
    setShowAddCompanyModal(false);
  };

  const handleDeleteCompany = (companyId: string) => {
    setState((prev) => {
      if (prev.companies.length <= 1) return prev;
      const remaining = prev.companies.filter((c) => c.id !== companyId);
      const nextActiveId =
        prev.activeCompanyId === companyId
          ? remaining[0].id
          : prev.activeCompanyId;
      return {
        ...prev,
        companies: remaining,
        activeCompanyId: nextActiveId,
      };
    });
    setEditingCheque(null);
  };

  const handleSelectBatch = (batchId: string) => {
    updateActiveCompany((comp) => ({ ...comp, activeBatchId: batchId }));
  };

  const handleCreateBatch = (depositDate: string, bankAccountId: string) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const nextSeq =
        targetComp.batches.length +
        (targetComp.id === 'comp-bharat-precision' ? 42 : 1);
      const newBatch: ClearingBatch = {
        id: `batch-${Date.now()}`,
        batchRef: generateBatchRef(depositDate, nextSeq),
        depositDate,
        companyBankAccountId: bankAccountId,
        makerName: targetComp.profile.defaultMaker,
        checkerName: targetComp.profile.defaultChecker,
        status: 'Draft',
        isLocked: false,
      };
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId: newBatch.id,
        batchRef: newBatch.batchRef,
        actionType: 'BATCH_CREATED',
        actor: targetComp.profile.defaultMaker,
        description: `Created clearing batch ${newBatch.batchRef} scheduled for ${formatIndianDate(depositDate)}.`,
        newValue: 'Draft',
      });
      return {
        ...prev,
        companies: prev.companies.map((c) =>
          c.id === targetComp.id
            ? {
                ...c,
                batches: [newBatch, ...c.batches],
                activeBatchId: newBatch.id,
              }
            : c
        ),
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleUpdateBatch = (batchId: string, patch: Partial<ClearingBatch>) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const existingBatch = targetComp.batches.find((b) => b.id === batchId);
      if (!existingBatch) return prev;

      const newLogs: SystemAuditLogEntry[] = [];
      const actor =
        existingBatch.checkerName ||
        targetComp.profile.defaultChecker ||
        'Treasury User';

      if (existingBatch.isLocked) {
        if (!patch.status || patch.status === existingBatch.status) return prev;
        const entry = {
          id: `aud-${Date.now()}`,
          action: 'STATUS_UPDATED' as const,
          actorRole: 'Checker' as const,
          actorName: actor,
          timestamp: now,
          reason: `Status changed to ${patch.status}`,
        };
        newLogs.push(
          createAuditEntry({
            timestamp: now,
            companyId: targetComp.id,
            companyName: targetComp.profile.companyName,
            batchId: existingBatch.id,
            batchRef: existingBatch.batchRef,
            actionType: 'BATCH_STATUS_CHANGED',
            actor,
            description: `Updated locked batch ${existingBatch.batchRef} status from ${existingBatch.status || 'Draft'} to ${patch.status}.`,
            oldValue: existingBatch.status || 'Draft',
            newValue: patch.status,
          })
        );
        return {
          ...prev,
          companies: prev.companies.map((c) =>
            c.id !== targetComp.id
              ? c
              : {
                  ...c,
                  batches: c.batches.map((b) =>
                    b.id !== batchId
                      ? b
                      : {
                          ...b,
                          status: patch.status,
                          auditTrail: [entry, ...(b.auditTrail || [])],
                        }
                  ),
                }
          ),
          auditLogs: [...newLogs, ...(prev.auditLogs || [])],
        };
      }

      // Unlocked batch edits
      if (patch.status && patch.status !== existingBatch.status) {
        newLogs.push(
          createAuditEntry({
            timestamp: now,
            companyId: targetComp.id,
            companyName: targetComp.profile.companyName,
            batchId: existingBatch.id,
            batchRef: existingBatch.batchRef,
            actionType: 'BATCH_STATUS_CHANGED',
            actor,
            description: `Updated batch ${existingBatch.batchRef} status from ${existingBatch.status || 'Draft'} to ${patch.status}.`,
            oldValue: existingBatch.status || 'Draft',
            newValue: patch.status,
          })
        );
      }

      const changedFields: string[] = [];
      if (patch.depositDate && patch.depositDate !== existingBatch.depositDate) {
        changedFields.push(
          `Deposit Date (${formatIndianDate(existingBatch.depositDate)} → ${formatIndianDate(patch.depositDate)})`
        );
      }
      if (patch.makerName !== undefined && patch.makerName !== existingBatch.makerName) {
        changedFields.push(`Maker (${patch.makerName})`);
      }
      if (patch.checkerName !== undefined && patch.checkerName !== existingBatch.checkerName) {
        changedFields.push(`Checker (${patch.checkerName})`);
      }
      if (patch.notes !== undefined && patch.notes !== existingBatch.notes) {
        changedFields.push('Notes');
      }

      if (changedFields.length > 0) {
        newLogs.push(
          createAuditEntry({
            timestamp: now,
            companyId: targetComp.id,
            companyName: targetComp.profile.companyName,
            batchId: existingBatch.id,
            batchRef: existingBatch.batchRef,
            actionType: 'BATCH_EDITED',
            actor: existingBatch.makerName || targetComp.profile.defaultMaker,
            description: `Edited batch ${existingBatch.batchRef}: ${changedFields.join(', ')}.`,
          })
        );
      }

      return {
        ...prev,
        companies: prev.companies.map((c) =>
          c.id !== targetComp.id
            ? c
            : {
                ...c,
                batches: c.batches.map((b) =>
                  b.id === batchId ? { ...b, ...patch } : b
                ),
              }
        ),
        auditLogs:
          newLogs.length > 0
            ? [...newLogs, ...(prev.auditLogs || [])]
            : prev.auditLogs,
      };
    });
  };

  const handleLockBatch = (
    batchId: string,
    password: string,
    actorName: string
  ) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const existingBatch = targetComp.batches.find((b) => b.id === batchId);
      if (!existingBatch) return prev;

      const entry = {
        id: `aud-${Date.now()}`,
        action: 'LOCKED' as const,
        actorRole: 'Checker' as const,
        actorName,
        timestamp: now,
      };
      const sysLog = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId: existingBatch.id,
        batchRef: existingBatch.batchRef,
        actionType: 'BATCH_LOCKED',
        actor: `${actorName} (Checker)`,
        description: `Locked batch ${existingBatch.batchRef} for print integrity.`,
        oldValue: 'Unlocked',
        newValue: 'Locked',
      });

      return {
        ...prev,
        companies: prev.companies.map((c) =>
          c.id !== targetComp.id
            ? c
            : {
                ...c,
                batches: c.batches.map((b) =>
                  b.id !== batchId
                    ? b
                    : {
                        ...b,
                        isLocked: true,
                        lockedAt: now,
                        lockedBy: actorName,
                        lockPassword: password,
                        auditTrail: [entry, ...(b.auditTrail || [])],
                      }
                ),
              }
        ),
        auditLogs: [sysLog, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleUnlockBatch = (
    batchId: string,
    actorRole: 'Maker' | 'Checker',
    actorName: string,
    reason: string
  ) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const existingBatch = targetComp.batches.find((b) => b.id === batchId);
      if (!existingBatch) return prev;

      const entry = {
        id: `aud-${Date.now()}`,
        action: 'UNLOCKED_BYPASS' as const,
        actorRole,
        actorName,
        timestamp: now,
        reason,
      };
      const sysLog = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId: existingBatch.id,
        batchRef: existingBatch.batchRef,
        actionType: 'BATCH_UNLOCKED',
        actor: `${actorName} (${actorRole})`,
        description: `Unlocked batch ${existingBatch.batchRef} via password bypass. Reason: ${reason}`,
        oldValue: 'Locked',
        newValue: 'Unlocked',
      });

      return {
        ...prev,
        companies: prev.companies.map((c) =>
          c.id !== targetComp.id
            ? c
            : {
                ...c,
                batches: c.batches.map((b) =>
                  b.id !== batchId
                    ? b
                    : {
                        ...b,
                        isLocked: false,
                        lockedAt: undefined,
                        auditTrail: [entry, ...(b.auditTrail || [])],
                      }
                ),
              }
        ),
        auditLogs: [sysLog, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleSaveCheque = (
    payload: Omit<ChequeEntry, 'id' | 'createdAt' | 'updatedAt'>,
    existingId?: string
  ) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const targetBatch = targetComp.batches.find((b) => b.id === payload.batchId);
      const actor =
        targetBatch?.makerName || targetComp.profile.defaultMaker || 'Treasury User';

      if (targetBatch?.isLocked) {
        if (!existingId) return prev;
        const oldCheque = targetComp.cheques.find((c) => c.id === existingId);
        if (!oldCheque) return prev;

        const newLogs: SystemAuditLogEntry[] = [];
        if (oldCheque.status !== payload.status) {
          newLogs.push(
            createAuditEntry({
              timestamp: now,
              companyId: targetComp.id,
              companyName: targetComp.profile.companyName,
              batchId: targetBatch.id,
              batchRef: targetBatch.batchRef,
              chequeId: oldCheque.id,
              chequeNumber: oldCheque.chequeNumber,
              actionType: 'CHEQUE_STATUS_CHANGED',
              actor,
              description: `Cheque #${oldCheque.chequeNumber} (${oldCheque.partyName}) status changed on locked batch: ${oldCheque.status} → ${payload.status}.`,
              oldValue: oldCheque.status,
              newValue: payload.status,
            })
          );
        }

        return {
          ...prev,
          companies: prev.companies.map((comp) =>
            comp.id !== targetComp.id
              ? comp
              : {
                  ...comp,
                  cheques: comp.cheques.map((c) => {
                    if (c.id !== existingId) return c;
                    return {
                      ...c,
                      status: payload.status,
                      clearedDate:
                        payload.status === 'Cleared'
                          ? payload.clearedDate || now.slice(0, 10)
                          : c.clearedDate,
                      bouncedDate:
                        payload.status === 'Returned / Bounced'
                          ? payload.bouncedDate || now.slice(0, 10)
                          : c.bouncedDate,
                      returnUpdatedTimestamp:
                        payload.status === 'Returned / Bounced'
                          ? c.status !== 'Returned / Bounced' ||
                            !c.returnUpdatedTimestamp
                            ? now
                            : c.returnUpdatedTimestamp
                          : c.returnUpdatedTimestamp,
                      bounceReason:
                        payload.status === 'Returned / Bounced'
                          ? payload.bounceReason ?? c.bounceReason
                          : c.bounceReason,
                      penaltyAmount:
                        payload.status === 'Returned / Bounced'
                          ? payload.penaltyAmount ?? c.penaltyAmount
                          : c.penaltyAmount,
                      updatedAt: now,
                    };
                  }),
                }
          ),
          auditLogs:
            newLogs.length > 0
              ? [...newLogs, ...(prev.auditLogs || [])]
              : prev.auditLogs,
        };
      }

      if (existingId) {
        const oldCheque = targetComp.cheques.find((c) => c.id === existingId);
        if (!oldCheque) return prev;
        const newLogs: SystemAuditLogEntry[] = [];

        if (oldCheque.status !== payload.status) {
          newLogs.push(
            createAuditEntry({
              timestamp: now,
              companyId: targetComp.id,
              companyName: targetComp.profile.companyName,
              batchId: targetBatch?.id,
              batchRef: targetBatch?.batchRef,
              chequeId: oldCheque.id,
              chequeNumber: payload.chequeNumber,
              actionType: 'CHEQUE_STATUS_CHANGED',
              actor,
              description: `Cheque #${payload.chequeNumber} (${payload.partyName}) status changed: ${oldCheque.status} → ${payload.status}.`,
              oldValue: oldCheque.status,
              newValue: payload.status,
            })
          );
        }

        const fieldChanges: string[] = [];
        if (oldCheque.amount !== payload.amount) {
          fieldChanges.push(
            `Amount (${formatINR(oldCheque.amount)} → ${formatINR(payload.amount)})`
          );
        }
        if (oldCheque.chequeNumber !== payload.chequeNumber) {
          fieldChanges.push(
            `Cheque No (#${oldCheque.chequeNumber} → #${payload.chequeNumber})`
          );
        }
        if (oldCheque.partyName !== payload.partyName) {
          fieldChanges.push(`Party (${payload.partyName})`);
        }
        if (oldCheque.chequeDate !== payload.chequeDate) {
          fieldChanges.push(`Date (${formatIndianDate(payload.chequeDate)})`);
        }
        if (oldCheque.draweeBank !== payload.draweeBank) {
          fieldChanges.push(`Drawee Bank (${payload.draweeBank})`);
        }

        if (fieldChanges.length > 0 || newLogs.length === 0) {
          newLogs.push(
            createAuditEntry({
              timestamp: now,
              companyId: targetComp.id,
              companyName: targetComp.profile.companyName,
              batchId: targetBatch?.id,
              batchRef: targetBatch?.batchRef,
              chequeId: oldCheque.id,
              chequeNumber: payload.chequeNumber,
              actionType: 'CHEQUE_EDITED',
              actor,
              description:
                fieldChanges.length > 0
                  ? `Edited cheque #${payload.chequeNumber} (${payload.partyName}): ${fieldChanges.join(', ')}.`
                  : `Updated cheque #${payload.chequeNumber} (${payload.partyName}) details.`,
            })
          );
        }

        const updatedChequesList = targetComp.cheques.map((c) =>
          c.id === existingId
            ? {
                ...c,
                ...payload,
                hasBounceHistory:
                  payload.status === 'Returned / Bounced'
                    ? true
                    : c.hasBounceHistory,
                returnUpdatedTimestamp:
                  payload.status === 'Returned / Bounced'
                    ? c.status !== 'Returned / Bounced' ||
                      !c.returnUpdatedTimestamp
                      ? now
                      : c.returnUpdatedTimestamp
                    : c.returnUpdatedTimestamp,
                updatedAt: now,
              }
            : c
        );
        const bouncedEdited = updatedChequesList.filter(
          (c) => c.id === existingId && c.status === 'Returned / Bounced'
        );
        const sideEffects = applyBounceSideEffectsToCompany({
          comp: targetComp,
          cheques: updatedChequesList,
          bouncedCheques: bouncedEdited,
          now,
          actor,
        });

        return {
          ...prev,
          companies: prev.companies.map((comp) =>
            comp.id !== targetComp.id
              ? comp
              : {
                  ...comp,
                  cheques: sideEffects.cheques,
                  customers: sideEffects.customers,
                  chequeSchedules: sideEffects.chequeSchedules,
                }
          ),
          auditLogs: [...sideEffects.logs, ...newLogs, ...(prev.auditLogs || [])],
        };
      } else {
        const newCheque: ChequeEntry = {
          ...payload,
          hasBounceHistory:
            payload.status === 'Returned / Bounced' ? true : undefined,
          returnUpdatedTimestamp:
            payload.status === 'Returned / Bounced' ? now : undefined,
          id: `chq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          createdAt: now,
          updatedAt: now,
        };
        const log = createAuditEntry({
          timestamp: now,
          companyId: targetComp.id,
          companyName: targetComp.profile.companyName,
          batchId: targetBatch?.id,
          batchRef: targetBatch?.batchRef,
          chequeId: newCheque.id,
          chequeNumber: newCheque.chequeNumber,
          actionType: 'CHEQUE_ADDED',
          actor,
          description: `Added cheque #${newCheque.chequeNumber} (${newCheque.partyName}, ${formatINR(newCheque.amount)}) to batch ${targetBatch?.batchRef || ''}.`,
          newValue: newCheque.status,
        });
        const nextChequesList = [...targetComp.cheques, newCheque];
        const sideEffects = applyBounceSideEffectsToCompany({
          comp: targetComp,
          cheques: nextChequesList,
          bouncedCheques:
            newCheque.status === 'Returned / Bounced' ? [newCheque] : [],
          now,
          actor,
        });
        return {
          ...prev,
          companies: prev.companies.map((comp) =>
            comp.id !== targetComp.id
              ? comp
              : {
                  ...comp,
                  cheques: sideEffects.cheques,
                  customers: sideEffects.customers,
                  chequeSchedules: sideEffects.chequeSchedules,
                }
          ),
          auditLogs: [...sideEffects.logs, log, ...(prev.auditLogs || [])],
        };
      }
    });
  };

  const handleUpdateChequeStatus = (
    chequeIds: string[],
    status: ChequeStatus,
    bounceData?: {
      bounceReason: string;
      penaltyAmount: number;
      bouncedDate: string;
      remarks: string;
    }
  ) => {
    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const batchMap = new Map(targetComp.batches.map((b) => [b.id, b]));
      const actor =
        targetComp.profile.defaultChecker ||
        targetComp.profile.defaultMaker ||
        'Treasury User';
      const newLogs: SystemAuditLogEntry[] = [];

      const nextCheques = targetComp.cheques.map((c) => {
        if (!chequeIds.includes(c.id)) return c;
        const b = batchMap.get(c.batchId);
        const reasonText =
          status === 'Returned / Bounced' && bounceData?.bounceReason
            ? ` (${bounceData.bounceReason})`
            : '';

        if (c.status !== status || (status === 'Returned / Bounced' && bounceData)) {
          newLogs.push(
            createAuditEntry({
              timestamp: now,
              companyId: targetComp.id,
              companyName: targetComp.profile.companyName,
              batchId: c.batchId,
              batchRef: b?.batchRef,
              chequeId: c.id,
              chequeNumber: c.chequeNumber,
              actionType: 'CHEQUE_STATUS_CHANGED',
              actor,
              description: `Cheque #${c.chequeNumber} (${c.partyName}, ${formatINR(c.amount)}) status changed: ${c.status} → ${status}${reasonText}.`,
              oldValue: c.status,
              newValue: status,
            })
          );
        }

        if (status === 'Returned / Bounced') {
          const nextReturnUpdatedAt =
            c.status !== 'Returned / Bounced' || !c.returnUpdatedTimestamp
              ? now
              : c.returnUpdatedTimestamp;
          const maxPres = targetComp.profile.maxPresentationsAllowed ?? 2;
          return {
            ...c,
            status,
            hasBounceHistory: true,
            maxPresentationsReached: (c.presentationCount || 1) >= maxPres,
            bounceReason: bounceData ? bounceData.bounceReason : c.bounceReason,
            penaltyAmount: bounceData
              ? bounceData.penaltyAmount
              : c.penaltyAmount,
            bouncedDate: bounceData
              ? bounceData.bouncedDate
              : c.bouncedDate || today,
            returnUpdatedTimestamp: nextReturnUpdatedAt,
            remarks:
              bounceData && bounceData.remarks
                ? bounceData.remarks
                : c.remarks,
            updatedAt: now,
          };
        }
        return {
          ...c,
          status,
          clearedDate: status === 'Cleared' ? today : c.clearedDate,
          updatedAt: now,
        };
      });

      if (status !== 'Returned / Bounced') {
        clearAlertTrackerForCheques(chequeIds);
      }

      const linkedStatus: ScheduledChequeStatus | null =
        status === 'Cleared'
          ? 'Cleared'
          : status === 'Returned / Bounced'
          ? 'Returned / Bounced'
          : status === 'Draft' ||
            status === 'Submitted to Bank' ||
            status === 'Re-Deposited'
          ? 'In Clearing'
          : null;

      const updatedIdSet = new Set(chequeIds);
      const baseNextSchedules = linkedStatus
        ? (targetComp.chequeSchedules || []).map((sch) => ({
            ...sch,
            cheques: (sch.cheques || []).map((item) =>
              item.clearingChequeId && updatedIdSet.has(item.clearingChequeId)
                ? { ...item, status: linkedStatus }
                : item
            ),
          }))
        : targetComp.chequeSchedules;

      const sideEffects = applyBounceSideEffectsToCompany({
        comp: {
          ...targetComp,
          chequeSchedules: baseNextSchedules,
        },
        cheques: nextCheques,
        bouncedCheques:
          status === 'Returned / Bounced'
            ? nextCheques.filter((c) => updatedIdSet.has(c.id))
            : [],
        now,
        actor,
      });

      const autoDayBookEntries: DayBookEntry[] = [];
      for (const c of targetComp.cheques) {
        if (!chequeIds.includes(c.id)) continue;
        const targetBankId =
          c.companyBankAccountId ||
          targetComp.bankAccounts.find((b) => b.isDefault)?.id ||
          targetComp.bankAccounts[0]?.id;
        if (!targetBankId) continue;

        if (status === 'Cleared' && c.status !== 'Cleared') {
          const narration = `Cheque Cleared #${c.chequeNumber} — ${c.partyName}`;
          autoDayBookEntries.push({
            id: `db-clr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            companyBankAccountId: targetBankId,
            txDate: today,
            voucherType: 'Receipt',
            direction: 'CR',
            amount: c.amount,
            partyName: c.partyName,
            narration,
            refNo: c.chequeNumber,
            source: 'CLEARED_CHEQUE',
            linkedChequeId: c.id,
            linkedChequeNumber: c.chequeNumber,
            dedupeKey: buildDayBookDedupeKey({
              companyBankAccountId: targetBankId,
              txDate: today,
              amount: c.amount,
              direction: 'CR',
              narration,
            }),
            createdAt: now,
            createdBy: actor,
          });
        } else if (status === 'Returned / Bounced' && bounceData) {
          const revDate = bounceData.bouncedDate || today;
          const revNarr = `Cheque Returned Reversal #${c.chequeNumber} (${bounceData.bounceReason})`;
          autoDayBookEntries.push({
            id: `db-ret-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            companyBankAccountId: targetBankId,
            txDate: revDate,
            voucherType: 'Payment',
            direction: 'DR',
            amount: c.amount,
            partyName: c.partyName,
            narration: revNarr,
            refNo: c.chequeNumber,
            source: 'RETURNED_CHEQUE',
            linkedChequeId: c.id,
            linkedChequeNumber: c.chequeNumber,
            dedupeKey: buildDayBookDedupeKey({
              companyBankAccountId: targetBankId,
              txDate: revDate,
              amount: c.amount,
              direction: 'DR',
              narration: revNarr,
            }),
            createdAt: now,
            createdBy: actor,
          });
          if (bounceData.penaltyAmount > 0) {
            const chgNarr = `Bank Return Charges — Chq #${c.chequeNumber} (${c.partyName})`;
            autoDayBookEntries.push({
              id: `db-chg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              companyBankAccountId: targetBankId,
              txDate: revDate,
              voucherType: 'Bank Charges',
              direction: 'DR',
              amount: bounceData.penaltyAmount,
              partyName: 'Bank Return Charges',
              narration: chgNarr,
              refNo: c.chequeNumber,
              source: 'RETURN_CHARGE',
              linkedChequeId: c.id,
              linkedChequeNumber: c.chequeNumber,
              dedupeKey: buildDayBookDedupeKey({
                companyBankAccountId: targetBankId,
                txDate: revDate,
                amount: bounceData.penaltyAmount,
                direction: 'DR',
                narration: chgNarr,
              }),
              createdAt: now,
              createdBy: actor,
            });
          }
        }
      }

      const mergedDayBook =
        autoDayBookEntries.length > 0
          ? appendDeduplicatedDayBookEntries(
              targetComp.dayBookEntries || [],
              autoDayBookEntries
            ).entries
          : targetComp.dayBookEntries || [];

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id === targetComp.id
            ? {
                ...comp,
                cheques: sideEffects.cheques,
                customers: sideEffects.customers,
                chequeSchedules: sideEffects.chequeSchedules,
                dayBookEntries: mergedDayBook,
              }
            : comp
        ),
        auditLogs:
          newLogs.length > 0 || sideEffects.logs.length > 0
            ? [...sideEffects.logs, ...newLogs, ...(prev.auditLogs || [])]
            : prev.auditLogs,
      };
    });
  };

  const handleReconcileReturnedCheques = (payload: ReconcileConfirmPayload) => {
    const {
      bankAccountId,
      fileName,
      fileHash,
      statementStartDate,
      statementEndDate,
      chequeUpdates,
      otherTransactions,
      statementOpeningBalance,
      statementClosingBalance,
      statementClosingDate,
      applyOpeningBalance,
    } = payload;

    if (
      chequeUpdates.length === 0 &&
      otherTransactions.length === 0 &&
      statementClosingBalance === undefined &&
      !fileHash
    ) {
      return;
    }

    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    const updateMap = new Map(chequeUpdates.map((u) => [u.chequeId, u]));

    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const batchMap = new Map(targetComp.batches.map((b) => [b.id, b]));
      const actor = targetComp.profile.defaultChecker || 'Treasury System';
      const affectedBatchStats = new Map<
        string,
        { cleared: number; returned: number }
      >();
      const newLogs: SystemAuditLogEntry[] = [];
      const reconciledStatusByChequeId = new Map<
        string,
        'Cleared' | 'Returned / Bounced'
      >();
      const incomingDayBookEntries: DayBookEntry[] = [];
      let totalCleared = 0;
      let totalReturned = 0;

      const resolvedBankId =
        bankAccountId ||
        targetComp.bankAccounts.find((b) => b.isDefault)?.id ||
        targetComp.bankAccounts[0]?.id ||
        '';

      const nextCheques = targetComp.cheques.map((c) => {
        const match = updateMap.get(c.id);
        if (!match) return c;

        const targetStatus: ChequeStatus =
          match.matchType === 'CLEARED' || match.targetStatus === 'Cleared'
            ? 'Cleared'
            : 'Returned / Bounced';

        // Never overwrite an already Returned or Settled cheque with Cleared
        if (
          targetStatus === 'Cleared' &&
          (c.status === 'Returned / Bounced' ||
            c.status === 'Settled / Recovered' ||
            c.status === 'RECEIVED_VIA_NETBANKING')
        ) {
          return c;
        }

        const stats = affectedBatchStats.get(c.batchId) || {
          cleared: 0,
          returned: 0,
        };
        const batchRef = batchMap.get(c.batchId)?.batchRef;
        const postBankId = resolvedBankId || c.companyBankAccountId;

        if (targetStatus === 'Cleared') {
          stats.cleared += 1;
          affectedBatchStats.set(c.batchId, stats);
          totalCleared += 1;
          const clearedDate = match.clearedDate || match.statementDate || today;
          const isOutwardReceipt = match.isCredit !== false;
          const txAmount = match.statementAmount || c.amount;
          const txNarr =
            match.statementNarration ||
            `Cheque Cleared #${c.chequeNumber} — ${c.partyName}`;

          if (postBankId) {
            incomingDayBookEntries.push({
              id: `db-clr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              companyBankAccountId: postBankId,
              txDate: clearedDate,
              voucherType: isOutwardReceipt ? 'Receipt' : 'Payment',
              direction: isOutwardReceipt ? 'CR' : 'DR',
              amount: txAmount,
              partyName: c.partyName,
              narration: txNarr,
              refNo: c.chequeNumber,
              source: 'CLEARED_CHEQUE',
              linkedChequeId: c.id,
              linkedChequeNumber: c.chequeNumber,
              statementFileName: fileName,
              dedupeKey: buildDayBookDedupeKey({
                companyBankAccountId: postBankId,
                txDate: clearedDate,
                amount: txAmount,
                direction: isOutwardReceipt ? 'CR' : 'DR',
                narration: txNarr,
              }),
              createdAt: now,
              createdBy: `${actor} (Auto-Reconciliation)`,
            });
          }

          newLogs.push(
            createAuditEntry({
              timestamp: now,
              companyId: targetComp.id,
              companyName: targetComp.profile.companyName,
              batchId: c.batchId,
              batchRef,
              chequeId: c.id,
              chequeNumber: c.chequeNumber,
              actionType: 'CHEQUE_STATUS_CHANGED',
              actor: `${actor} (Auto-Reconciliation)`,
              description: `Auto-updated cheque #${c.chequeNumber} (${c.partyName}) via statement "${fileName}": ${c.status} → Cleared (${clearedDate}).`,
              oldValue: c.status,
              newValue: 'Cleared',
            })
          );

          reconciledStatusByChequeId.set(c.id, 'Cleared');

          return {
            ...c,
            status: 'Cleared' as ChequeStatus,
            clearedDate,
            updatedAt: now,
          };
        }

        stats.returned += 1;
        affectedBatchStats.set(c.batchId, stats);
        totalReturned += 1;
        const reason = match.returnReason.trim() || 'Returned by Bank';
        const retDate = match.bouncedDate || match.statementDate || today;
        const retAmount = match.statementAmount || c.amount;
        const retDirection: 'CR' | 'DR' = match.isCredit ? 'CR' : 'DR';
        const retNarr =
          match.statementNarration ||
          `Cheque Returned Reversal #${c.chequeNumber} (${reason})`;

        if (postBankId) {
          // If statement contained BOTH the initial clearing credit AND return debit,
          // post both legs so bank running balance matches the bank statement to ₹0.00.
          if (match.hasPassedAndReturnedPair) {
            const passedDate = match.passedRowDate || retDate;
            const passedNarr =
              match.passedRowNarration ||
              `BY CLG #${c.chequeNumber} (${c.partyName})`;
            incomingDayBookEntries.push({
              id: `db-pair-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              companyBankAccountId: postBankId,
              txDate: passedDate,
              voucherType: 'Receipt',
              direction: 'CR',
              amount: retAmount,
              partyName: c.partyName,
              narration: passedNarr,
              refNo: c.chequeNumber,
              source: 'CLEARED_CHEQUE',
              linkedChequeId: c.id,
              linkedChequeNumber: c.chequeNumber,
              statementFileName: fileName,
              dedupeKey: buildDayBookDedupeKey({
                companyBankAccountId: postBankId,
                txDate: passedDate,
                amount: retAmount,
                direction: 'CR',
                narration: passedNarr,
              }),
              createdAt: now,
              createdBy: `${actor} (Auto-Reconciliation)`,
            });
          }

          incomingDayBookEntries.push({
            id: `db-ret-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            companyBankAccountId: postBankId,
            txDate: retDate,
            voucherType: retDirection === 'CR' ? 'Receipt' : 'Payment',
            direction: retDirection,
            amount: retAmount,
            partyName: c.partyName,
            narration: retNarr,
            refNo: c.chequeNumber,
            source: 'RETURNED_CHEQUE',
            linkedChequeId: c.id,
            linkedChequeNumber: c.chequeNumber,
            statementFileName: fileName,
            dedupeKey: buildDayBookDedupeKey({
              companyBankAccountId: postBankId,
              txDate: retDate,
              amount: retAmount,
              direction: retDirection,
              narration: retNarr,
            }),
            createdAt: now,
            createdBy: `${actor} (Auto-Reconciliation)`,
          });

          if (match.associatedChargeAmount && match.associatedChargeAmount > 0) {
            const chgDate = match.associatedChargeDate || retDate;
            const chgNarr =
              match.associatedChargeNarration ||
              `Bank Return Charges — Chq #${c.chequeNumber} (${c.partyName})`;
            incomingDayBookEntries.push({
              id: `db-chg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              companyBankAccountId: postBankId,
              txDate: chgDate,
              voucherType: 'Bank Charges',
              direction: 'DR',
              amount: match.associatedChargeAmount,
              partyName: 'Bank Return Charges',
              narration: chgNarr,
              refNo: c.chequeNumber,
              source: 'RETURN_CHARGE',
              linkedChequeId: c.id,
              linkedChequeNumber: c.chequeNumber,
              statementFileName: fileName,
              dedupeKey: buildDayBookDedupeKey({
                companyBankAccountId: postBankId,
                txDate: chgDate,
                amount: match.associatedChargeAmount,
                direction: 'DR',
                narration: chgNarr,
              }),
              createdAt: now,
              createdBy: `${actor} (Auto-Reconciliation)`,
            });
          }
        }

        newLogs.push(
          createAuditEntry({
            timestamp: now,
            companyId: targetComp.id,
            companyName: targetComp.profile.companyName,
            batchId: c.batchId,
            batchRef,
            chequeId: c.id,
            chequeNumber: c.chequeNumber,
            actionType: 'CHEQUE_STATUS_CHANGED',
            actor: `${actor} (Auto-Reconciliation)`,
            description: `Auto-updated cheque #${c.chequeNumber} (${c.partyName}) via statement "${fileName}": ${c.status} → Returned / Bounced (${reason}).`,
            oldValue: c.status,
            newValue: 'Returned / Bounced',
          })
        );

        reconciledStatusByChequeId.set(c.id, 'Returned / Bounced');

        const maxPres = targetComp.profile.maxPresentationsAllowed ?? 2;
        return {
          ...c,
          status: 'Returned / Bounced' as ChequeStatus,
          hasBounceHistory: true,
          maxPresentationsReached: (c.presentationCount || 1) >= maxPres,
          bounceReason: reason,
          bouncedDate: retDate,
          returnUpdatedTimestamp:
            c.status !== 'Returned / Bounced' || !c.returnUpdatedTimestamp
              ? now
              : c.returnUpdatedTimestamp,
          penaltyAmount:
            match.associatedChargeAmount ?? c.penaltyAmount,
          updatedAt: now,
        };
      });

      // Post all manually reviewed Other Bank Statement Transactions into Day Book
      if (resolvedBankId) {
        for (const tx of otherTransactions) {
          incomingDayBookEntries.push({
            id: `db-stmt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            companyBankAccountId: resolvedBankId,
            txDate: tx.txDate || today,
            voucherType: tx.voucherType,
            direction: tx.direction,
            amount: tx.amount,
            partyName: tx.partyOrLedger,
            narration: tx.narration,
            refNo: tx.refNo,
            source: 'BANK_STATEMENT',
            statementFileName: fileName,
            statementRunningBalance: tx.statementRunningBalance,
            dedupeKey: buildDayBookDedupeKey({
              companyBankAccountId: resolvedBankId,
              txDate: tx.txDate || today,
              amount: tx.amount,
              direction: tx.direction,
              narration: tx.narration,
            }),
            createdAt: now,
            createdBy: `${actor} (Bank Statement)`,
          });
        }
      }

      const dayBookMerge = appendDeduplicatedDayBookEntries(
        targetComp.dayBookEntries || [],
        incomingDayBookEntries
      );

      // Update selected bank account with Statement Closing Balance (and Opening Balance if requested)
      const nextBankAccounts = targetComp.bankAccounts.map((acc) => {
        if (acc.id !== resolvedBankId) return acc;
        return {
          ...acc,
          openingBalance:
            applyOpeningBalance && statementOpeningBalance !== undefined
              ? statementOpeningBalance
              : acc.openingBalance ?? 0,
          statementClosingBalance:
            statementClosingBalance !== undefined
              ? statementClosingBalance
              : acc.statementClosingBalance,
          statementClosingDate:
            statementClosingBalance !== undefined
              ? statementClosingDate || today
              : acc.statementClosingDate,
          lastReconciledFileName: fileName,
          lastReconciledAt: now,
        };
      });

      const nextBatches = targetComp.batches.map((b) => {
        const stats = affectedBatchStats.get(b.id);
        if (!stats || (stats.cleared === 0 && stats.returned === 0)) return b;
        const parts: string[] = [];
        if (stats.cleared > 0) {
          parts.push(
            `${stats.cleared} cheque${stats.cleared === 1 ? '' : 's'} marked Cleared`
          );
        }
        if (stats.returned > 0) {
          parts.push(
            `${stats.returned} cheque${stats.returned === 1 ? '' : 's'} marked Returned`
          );
        }
        const entry = {
          id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          action: 'STATUS_UPDATED' as const,
          actorRole: 'Checker' as const,
          actorName: actor,
          timestamp: now,
          reason: `Bank statement reconciliation (${fileName}): ${parts.join(', ')}`,
        };
        return {
          ...b,
          auditTrail: [entry, ...(b.auditTrail || [])],
        };
      });

      // Summary Bank Statement Upload log entry
      const batchRefsList = Array.from(affectedBatchStats.keys())
        .map((bid) => batchMap.get(bid)?.batchRef)
        .filter(Boolean)
        .join(', ');

      const summaryParts: string[] = [];
      if (totalCleared > 0) {
        summaryParts.push(
          `${totalCleared} cheque${totalCleared === 1 ? '' : 's'} marked Cleared`
        );
      }
      if (totalReturned > 0) {
        summaryParts.push(
          `${totalReturned} cheque${totalReturned === 1 ? '' : 's'} marked Returned`
        );
      }
      if (dayBookMerge.addedCount > 0) {
        summaryParts.push(
          `${dayBookMerge.addedCount} Day Book entr${
            dayBookMerge.addedCount === 1 ? 'y' : 'ies'
          } posted`
        );
      }
      if (dayBookMerge.skippedCount > 0) {
        summaryParts.push(
          `${dayBookMerge.skippedCount} duplicate${
            dayBookMerge.skippedCount === 1 ? '' : 's'
          } skipped`
        );
      }

      const uploadSummaryLog = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId:
          affectedBatchStats.size === 1
            ? Array.from(affectedBatchStats.keys())[0]
            : undefined,
        batchRef: batchRefsList || undefined,
        actionType: 'BANK_STATEMENT_UPLOADED',
        actor,
        description: `Reconciled bank statement "${fileName}": ${
          summaryParts.length > 0
            ? summaryParts.join(', ')
            : 'closing balance synced'
        }.`,
        metadata: {
          fileName,
          updatedCount: totalCleared + totalReturned,
          clearedCount: totalCleared,
          returnedCount: totalReturned,
          dayBookPosted: dayBookMerge.addedCount,
          dayBookDuplicatesSkipped: dayBookMerge.skippedCount,
        },
      });

      const baseSchedulesAfterReconcile =
        reconciledStatusByChequeId.size > 0
          ? (targetComp.chequeSchedules || []).map((sch) => ({
              ...sch,
              cheques: (sch.cheques || []).map((item) => {
                const synced = item.clearingChequeId
                  ? reconciledStatusByChequeId.get(item.clearingChequeId)
                  : undefined;
                return synced ? { ...item, status: synced } : item;
              }),
            }))
          : targetComp.chequeSchedules;

      const reconciledBouncedCheques = nextCheques.filter(
        (c) => reconciledStatusByChequeId.get(c.id) === 'Returned / Bounced'
      );
      const bounceEffects = applyBounceSideEffectsToCompany({
        comp: {
          ...targetComp,
          chequeSchedules: baseSchedulesAfterReconcile || [],
        },
        cheques: nextCheques,
        bouncedCheques: reconciledBouncedCheques,
        now,
        actor: `${actor} (Auto-Reconciliation)`,
      });

      const existingStatements = targetComp.reconciledStatements || [];
      const nextStatements: ReconciledStatementRecord[] =
        fileHash &&
        !existingStatements.some(
          (s) =>
            s.fileHash === fileHash &&
            s.companyBankAccountId === resolvedBankId
        )
          ? [
              {
                id: `stmt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                companyBankAccountId: resolvedBankId,
                fileName,
                fileHash,
                uploadedAt: now,
                uploadedBy: actor,
                statementStartDate,
                statementEndDate,
                openingBalance: statementOpeningBalance,
                closingBalance: statementClosingBalance,
              },
              ...existingStatements,
            ]
          : existingStatements;

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id === targetComp.id
            ? {
                ...comp,
                bankAccounts: nextBankAccounts,
                cheques: bounceEffects.cheques,
                customers: bounceEffects.customers,
                batches: nextBatches,
                chequeSchedules: bounceEffects.chequeSchedules,
                dayBookEntries: dayBookMerge.entries,
                reconciledStatements: nextStatements,
              }
            : comp
        ),
        auditLogs: [
          uploadSummaryLog,
          ...bounceEffects.logs,
          ...newLogs,
          ...(prev.auditLogs || []),
        ],
      };
    });
  };

  const handleDeleteCheque = (chequeId: string) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const target = targetComp.cheques.find((c) => c.id === chequeId);
      if (!target) return prev;
      const batch = targetComp.batches.find((b) => b.id === target.batchId);
      if (batch?.isLocked) return prev;

      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId: batch?.id,
        batchRef: batch?.batchRef,
        chequeId: target.id,
        chequeNumber: target.chequeNumber,
        actionType: 'CHEQUE_DELETED',
        actor: batch?.makerName || targetComp.profile.defaultMaker,
        description: `Deleted cheque #${target.chequeNumber} (${target.partyName}, ${formatINR(target.amount)}) from batch ${batch?.batchRef || ''}.`,
        oldValue: target.status,
      });

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                cheques: comp.cheques.filter((c) => c.id !== chequeId),
                chequeSchedules: (comp.chequeSchedules || []).map((sch) => ({
                  ...sch,
                  cheques: (sch.cheques || []).map((item) =>
                    item.clearingChequeId === chequeId
                      ? {
                          ...item,
                          status: 'Scheduled' as ScheduledChequeStatus,
                          clearingBatchId: undefined,
                          clearingBatchRef: undefined,
                          clearingChequeId: undefined,
                          sentToClearingAt: undefined,
                        }
                      : item
                  ),
                })),
              }
        ),
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
    if (editingCheque?.id === chequeId) {
      setEditingCheque(null);
    }
  };

  const handleEditCheque = (cheque: ChequeEntry) => {
    setEditingCheque(cheque);
    setActiveModule('entry');
  };

  const handleUpdateReturnReason = (chequeId: string, reason: string) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const target = targetComp.cheques.find((c) => c.id === chequeId);
      if (!target) return prev;
      const batch = targetComp.batches.find((b) => b.id === target.batchId);

      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId: batch?.id,
        batchRef: batch?.batchRef,
        chequeId: target.id,
        chequeNumber: target.chequeNumber,
        actionType: 'CHEQUE_EDITED',
        actor: targetComp.profile.defaultChecker || 'Treasury Desk',
        description: `Updated Return Reason on cheque #${target.chequeNumber} (${target.partyName}).`,
        oldValue: target.bounceReason || 'Unspecified',
        newValue: reason,
      });

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                cheques: comp.cheques.map((c) =>
                  c.id === chequeId
                    ? {
                        ...c,
                        bounceReason: reason,
                        returnUpdatedTimestamp:
                          c.returnUpdatedTimestamp || now,
                        updatedAt: now,
                      }
                    : c
                ),
              }
        ),
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleLogReturnAck = (details: {
    kind: 'PDF_DOWNLOADED' | 'PRINTED';
    chequeIds: string[];
    bankNames: string;
    batchId?: string;
    batchRef?: string;
    includeChequeNumber?: boolean;
    filename?: string;
  }) => {
    const now = new Date().toISOString();
    const chqNoMode =
      details.includeChequeNumber === false ? 'WITHOUT_CHQ_NO' : 'WITH_CHQ_NO';
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const actionLabel =
        details.kind === 'PDF_DOWNLOADED'
          ? 'Downloaded A4 PDF'
          : 'Sent to Printer';
      const actor =
        currentUserRole === 'Admin'
          ? `${targetComp.profile.defaultChecker || 'Treasury Admin'} (Admin)`
          : `${targetComp.profile.defaultMaker || 'Treasury Executive'} (Maker)`;
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId: details.batchId,
        batchRef: details.batchRef,
        documentTitle: details.filename,
        actionType: 'RETURN_ACK_GENERATED',
        actor,
        description: `${actionLabel} Return Cheque Acknowledgement Letter [${chqNoMode}] for ${details.chequeIds.length} returned cheque${
          details.chequeIds.length === 1 ? '' : 's'
        } (${details.bankNames}).`,
        newValue: chqNoMode,
        metadata: {
          chequeCount: details.chequeIds.length,
          mode: details.kind,
          chqNoMode,
          ...(details.filename ? { filename: details.filename } : {}),
        },
      });
      return {
        ...prev,
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleLogPdfExport = (details: {
    documentType: string;
    exportChannel: 'PDF_DOWNLOADED' | 'PRINTED';
    includeChequeNumber: boolean;
    filename?: string;
    batchId?: string;
    batchRef?: string;
    customerName?: string;
    itemCount?: number;
  }) => {
    const now = new Date().toISOString();
    const chqNoMode = details.includeChequeNumber
      ? 'WITH_CHQ_NO'
      : 'WITHOUT_CHQ_NO';
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const actor =
        currentUserRole === 'Admin'
          ? `${targetComp.profile.defaultChecker || 'Treasury Admin'} (Admin)`
          : `${targetComp.profile.defaultMaker || 'Treasury Executive'} (Maker)`;
      const verb =
        details.exportChannel === 'PDF_DOWNLOADED'
          ? 'Exported PDF'
          : 'Sent to Browser Print';
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId: details.batchId,
        batchRef: details.batchRef,
        customerName: details.customerName,
        documentTitle: details.filename || details.documentType,
        actionType: 'PDF_EXPORTED',
        actor,
        description: `${verb}: ${details.documentType}${
          details.filename ? ` (${details.filename})` : ''
        } [${chqNoMode}${
          details.itemCount !== undefined
            ? ` · ${details.itemCount} item(s)`
            : ''
        }].`,
        newValue: chqNoMode,
        metadata: {
          chqNoMode,
          documentType: details.documentType,
          exportChannel: details.exportChannel,
          ...(details.filename ? { filename: details.filename } : {}),
          ...(details.itemCount !== undefined
            ? { itemCount: details.itemCount }
            : {}),
        },
      });
      return {
        ...prev,
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleCloseAndLockEod = (payload: {
    eodDate: string;
    dateFrom: string;
    dateTo: string;
    remarks: string;
    filteredTransactionCount: number;
    filteredTotalAmount: number;
    bankSnapshots: EodBankSnapshot[];
  }) => {
    if (currentUserRole !== 'Admin') return;
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const actor = `${
        targetComp.profile.defaultChecker || 'Treasury Admin'
      } (Admin)`;
      const closure: EodClosureRecord = {
        id: `eod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        eodDate: payload.eodDate,
        dateFrom: payload.dateFrom,
        dateTo: payload.dateTo,
        closedAt: now,
        closedBy: actor,
        remarks: payload.remarks,
        filteredTransactionCount: payload.filteredTransactionCount,
        filteredTotalAmount: payload.filteredTotalAmount,
        bankSnapshots: payload.bankSnapshots,
      };
      const periodLabel =
        payload.dateFrom === payload.dateTo
          ? formatIndianDate(payload.dateFrom)
          : `${formatIndianDate(payload.dateFrom)} - ${formatIndianDate(payload.dateTo)}`;
      const bankSummaryText = payload.bankSnapshots
        .map(
          (b) => `${b.accountName}: ${formatINR(b.systemClosingBalance)}`
        )
        .join(' | ');
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        actionType: 'EOD_REPORT_CLOSED',
        actor,
        description: `Closed & Locked EOD Report for ${periodLabel} (${payload.filteredTransactionCount} txns, ${formatINR(payload.filteredTotalAmount)}). Closing Balances: ${bankSummaryText}. Remarks: ${payload.remarks}`,
        newValue: `LOCKED (${periodLabel})`,
        metadata: {
          eodDate: payload.eodDate,
          dateFrom: payload.dateFrom,
          dateTo: payload.dateTo,
          filteredTransactionCount: payload.filteredTransactionCount,
          filteredTotalAmount: payload.filteredTotalAmount,
        },
      });
      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                eodClosures: [closure, ...(comp.eodClosures || [])],
              }
        ),
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleLogLetterGenerated = (details: LetterAuditPayload) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const actionLabel =
        details.actionMode === 'PDF_DOWNLOADED' ? 'Downloaded PDF' : 'Printed';
      const isNoc = details.letterType === 'NOC';
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        customerName: isNoc ? details.subjectPartyOrBank : undefined,
        documentTitle: `${isNoc ? 'NOC' : 'DD Cancellation'} (${details.refNo})`,
        actionType: isNoc
          ? 'NOC_LETTER_GENERATED'
          : 'DD_CANCELLATION_GENERATED',
        actor:
          currentUserRole === 'Admin'
            ? `${targetComp.profile.defaultChecker || 'Treasury Admin'} (Admin)`
            : `${targetComp.profile.defaultMaker || 'Treasury Executive'} (Maker)`,
        description: `${actionLabel} ${
          isNoc
            ? `No Objection Certificate for ${details.subjectPartyOrBank}`
            : `Bank DD Cancellation Letter to ${details.subjectPartyOrBank}`
        }${
          details.instrumentOrAccountRef
            ? ` (${isNoc ? 'A/c' : 'DD #'}: ${details.instrumentOrAccountRef})`
            : ''
        } for ${formatINR(details.amount)} [Ref: ${details.refNo}].`,
        newValue: `${formatINR(details.amount)} · ${details.refNo}`,
      });
      return {
        ...prev,
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleUpdateChequeRecovery = (
    companyId: string,
    chequeId: string,
    patch: ChequeRecoveryPatch
  ) => {
    const now = new Date().toISOString();
    if (patch.bankCollectionStatus === 'Collected from Bank') {
      clearAlertTrackerForCheques([chequeId]);
    }
    setState((prev) => {
      const targetComp = prev.companies.find((c) => c.id === companyId);
      if (!targetComp) return prev;
      const oldCheque = targetComp.cheques.find((c) => c.id === chequeId);
      if (!oldCheque) return prev;
      const batch = targetComp.batches.find((b) => b.id === oldCheque.batchId);

      const notes: string[] = [];
      if (
        patch.bankCollectionStatus &&
        patch.bankCollectionStatus !==
          (oldCheque.bankCollectionStatus || 'Pending Collection')
      ) {
        notes.push(
          `Bank Collection: ${oldCheque.bankCollectionStatus || 'Pending Collection'} → ${patch.bankCollectionStatus}`
        );
      }
      if (
        patch.recoveredAmount !== undefined &&
        patch.recoveredAmount !== (oldCheque.recoveredAmount ?? 0)
      ) {
        notes.push(
          `Recovered Amount: ${formatINR(oldCheque.recoveredAmount ?? 0)} → ${formatINR(patch.recoveredAmount)}${
            patch.recoveryMode ? ` via ${patch.recoveryMode}` : ''
          }${patch.recoveryRef ? ` (${patch.recoveryRef})` : ''}`
        );
      } else if (patch.recoveryRef && patch.recoveryRef !== oldCheque.recoveryRef) {
        notes.push(`Ref: ${patch.recoveryRef}`);
      }

      const sysLog = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId: batch?.id,
        batchRef: batch?.batchRef,
        chequeId: oldCheque.id,
        chequeNumber: oldCheque.chequeNumber,
        actionType: 'RECOVERY_UPDATED',
        actor: targetComp.profile.defaultMaker || 'Treasury Executive',
        description:
          notes.length > 0
            ? `Updated collection/recovery for cheque #${oldCheque.chequeNumber} (${oldCheque.partyName}): ${notes.join('; ')}.`
            : `Updated recovery details for cheque #${oldCheque.chequeNumber} (${oldCheque.partyName}).`,
        oldValue:
          oldCheque.recoveryStatus ||
          oldCheque.bankCollectionStatus ||
          'Unrecovered',
        newValue:
          patch.recoveryStatus ||
          patch.bankCollectionStatus ||
          oldCheque.recoveryStatus,
      });

      return {
        ...prev,
        companies: prev.companies.map((comp) => {
          if (comp.id !== companyId) return comp;
          return {
            ...comp,
            cheques: comp.cheques.map((c) =>
              c.id === chequeId ? { ...c, ...patch, updatedAt: now } : c
            ),
          };
        }),
        auditLogs: [sysLog, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleExecuteRecoveryAction = (
    companyId: string,
    chequeId: string,
    submission: RecoveryActionSubmission
  ) => {
    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    clearAlertTrackerForCheques([chequeId]);

    setState((prev) => {
      const targetComp = prev.companies.find((c) => c.id === companyId);
      if (!targetComp) return prev;
      const oldCheque = targetComp.cheques.find((c) => c.id === chequeId);
      if (!oldCheque) return prev;
      const sourceBatch = targetComp.batches.find(
        (b) => b.id === oldCheque.batchId
      );
      const actor =
        targetComp.profile.defaultMaker ||
        targetComp.profile.defaultChecker ||
        'Treasury Executive';

      const newLogs: SystemAuditLogEntry[] = [];
      let nextBatches = targetComp.batches;
      let nextCheques = targetComp.cheques;
      let nextActiveBatchId = targetComp.activeBatchId;

      const resolveOrCreateBatch = (
        batchMode: 'existing' | 'new',
        targetBatchId?: string,
        depositDate?: string,
        bankAccountId?: string
      ): ClearingBatch => {
        if (batchMode === 'existing' && targetBatchId) {
          const found = nextBatches.find((b) => b.id === targetBatchId);
          if (found) return found;
        }
        const depDate = depositDate || today;
        const resolvedBank =
          bankAccountId ||
          oldCheque.companyBankAccountId ||
          targetComp.bankAccounts[0]?.id ||
          '';
        const existingDraftForDate = nextBatches.find(
          (b) =>
            !b.isLocked &&
            (b.status || 'Draft') === 'Draft' &&
            b.depositDate === depDate &&
            (b.companyBankAccountId || '') === (resolvedBank || '')
        );
        if (existingDraftForDate) {
          return existingDraftForDate;
        }
        const seq =
          nextBatches.length +
          (targetComp.id === 'comp-bharat-precision' ? 42 : 1);
        const createdBatch: ClearingBatch = {
          id: `batch-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          batchRef: generateBatchRef(depDate, seq),
          depositDate: depDate,
          companyBankAccountId: resolvedBank,
          makerName: targetComp.profile.defaultMaker,
          checkerName: targetComp.profile.defaultChecker,
          status: 'Draft',
          isLocked: false,
        };
        nextBatches = [createdBatch, ...nextBatches];
        nextActiveBatchId = createdBatch.id;
        newLogs.push(
          createAuditEntry({
            timestamp: now,
            companyId: targetComp.id,
            companyName: targetComp.profile.companyName,
            batchId: createdBatch.id,
            batchRef: createdBatch.batchRef,
            actionType: 'BATCH_CREATED',
            actor,
            description: `Created deposit batch ${createdBatch.batchRef} (${formatIndianDate(depDate)}) during returned cheque recovery/re-deposit.`,
            newValue: 'Draft',
          })
        );
        return createdBatch;
      };

      const buildUpdatedPayments = (
        newRecord: RecoveryPaymentRecord
      ): RecoveryPaymentRecord[] => {
        const existing = oldCheque.recoveryPayments || [];
        if (
          existing.length === 0 &&
          (oldCheque.recoveredAmount ?? 0) > 0
        ) {
          const legacyRec: RecoveryPaymentRecord = {
            id: `pay-legacy-${Date.now()}`,
            mode:
              oldCheque.recoveryMode === 'Cash'
                ? 'Cash'
                : oldCheque.recoveryMode === 'Replacement Cheque'
                ? 'Replacement Cheque'
                : 'NEFT / RTGS / UPI',
            refNumber: oldCheque.recoveryRef || 'Prior Payment',
            paymentDate: oldCheque.recoveryDate || today,
            amount: oldCheque.recoveredAmount ?? 0,
            bounceChargesCollected: oldCheque.bounceChargesCollected,
            recordedAt: oldCheque.updatedAt || now,
          };
          return [legacyRec, newRecord];
        }
        return [...existing, newRecord];
      };

      let nextSchedules = targetComp.chequeSchedules || [];
      let nextDayBook = targetComp.dayBookEntries || [];

      if (
        submission.choice === 'NEFT_RTGS_UPI' ||
        submission.choice === 'CASH'
      ) {
        const paymentMode: RecoveryPaymentMode =
          submission.paymentMode ||
          (submission.choice === 'CASH' ? 'Cash' : 'NEFT');
        const receivingBankId =
          submission.receivingBankAccountId ||
          (paymentMode === 'Cash'
            ? 'CASH'
            : oldCheque.companyBankAccountId ||
              targetComp.bankAccounts.find((b) => b.isDefault)?.id ||
              targetComp.bankAccounts[0]?.id ||
              'CASH');
        const cleanUtr = (submission.refNumber || '').trim();

        // Guard unique UTR for digital payments
        if (paymentMode !== 'Cash' && cleanUtr) {
          const dupInRecovery = targetComp.cheques.some((ch) =>
            (ch.recoveryPayments || []).some(
              (p) =>
                p.mode !== 'Cash' &&
                p.refNumber?.trim().toUpperCase() === cleanUtr.toUpperCase()
            )
          );
          const dupInDayBook = (targetComp.dayBookEntries || []).some(
            (db) => db.refNo?.trim().toUpperCase() === cleanUtr.toUpperCase()
          );
          if (dupInRecovery || dupInDayBook) {
            return prev;
          }
        }

        const principalAmt = submission.receivedAmount;
        const penaltyAmt = submission.bounceChargesCollected || 0;

        // Post separate Day Book CR entries for Principal & Penalty
        const incomingDayBook: DayBookEntry[] = [];
        const principalEntryId = `db-nbr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const principalNarr = `Bounce Recovery (${paymentMode}${cleanUtr ? ` UTR ${cleanUtr}` : ''}) — Chq #${oldCheque.chequeNumber} (${oldCheque.partyName})`;
        incomingDayBook.push({
          id: principalEntryId,
          companyBankAccountId: receivingBankId,
          txDate: submission.paymentDate,
          voucherType: 'Receipt',
          direction: 'CR',
          amount: principalAmt,
          partyName: oldCheque.partyName,
          narration: principalNarr,
          refNo: cleanUtr || oldCheque.chequeNumber,
          source:
            paymentMode === 'Cash'
              ? 'BOUNCE_RECOVERY_CASH'
              : 'BOUNCE_RECOVERY_NETBANKING',
          linkedChequeId: oldCheque.id,
          linkedChequeNumber: oldCheque.chequeNumber,
          dedupeKey: `${buildDayBookDedupeKey({
            companyBankAccountId: receivingBankId,
            txDate: submission.paymentDate,
            amount: principalAmt,
            direction: 'CR',
            narration: principalNarr,
          })}|${cleanUtr || principalEntryId}`,
          createdAt: now,
          createdBy: actor,
        });

        let penaltyEntryId: string | undefined;
        if (penaltyAmt > 0) {
          penaltyEntryId = `db-nbp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const penaltyNarr = `Bounce Penalty Collected (${paymentMode}${cleanUtr ? ` UTR ${cleanUtr}` : ''}) — Chq #${oldCheque.chequeNumber} (${oldCheque.partyName})`;
          incomingDayBook.push({
            id: penaltyEntryId,
            companyBankAccountId: receivingBankId,
            txDate: submission.paymentDate,
            voucherType: 'Receipt',
            direction: 'CR',
            amount: penaltyAmt,
            partyName: oldCheque.partyName,
            narration: penaltyNarr,
            refNo: cleanUtr || oldCheque.chequeNumber,
            source: 'BOUNCE_PENALTY_RECOVERY',
            linkedChequeId: oldCheque.id,
            linkedChequeNumber: oldCheque.chequeNumber,
            dedupeKey: `${buildDayBookDedupeKey({
              companyBankAccountId: receivingBankId,
              txDate: submission.paymentDate,
              amount: penaltyAmt,
              direction: 'CR',
              narration: penaltyNarr,
            })}|${cleanUtr || penaltyEntryId}`,
            createdAt: now,
            createdBy: actor,
          });
        }

        nextDayBook = appendDeduplicatedDayBookEntries(
          nextDayBook,
          incomingDayBook
        ).entries;

        const payRecord: RecoveryPaymentRecord = {
          id: `pay-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          mode: paymentMode,
          refNumber: cleanUtr || `CASH-${oldCheque.chequeNumber}`,
          receivingBankAccountId: receivingBankId,
          paymentDate: submission.paymentDate,
          amount: principalAmt,
          principalAmount: principalAmt,
          penaltyAmount: penaltyAmt > 0 ? penaltyAmt : undefined,
          bounceChargesCollected: penaltyAmt > 0 ? penaltyAmt : undefined,
          dayBookPrincipalId: principalEntryId,
          dayBookPenaltyId: penaltyEntryId,
          remarks: submission.remarks,
          recordedAt: now,
        };
        const updatedPayments = buildUpdatedPayments(payRecord);
        const totalPaid = Math.min(
          oldCheque.amount,
          updatedPayments.reduce((s, p) => s + p.amount, 0)
        );
        const remainingBal = Math.max(0, oldCheque.amount - totalPaid);
        const totalCharges =
          (oldCheque.bounceChargesCollected ?? 0) + penaltyAmt;
        const recoveryStatus: RecoveryStatus =
          remainingBal === 0
            ? 'Recovered / Settled'
            : totalPaid > 0
            ? 'Partially Recovered'
            : 'Unrecovered';

        const nextChequeStatus: ChequeStatus =
          remainingBal === 0
            ? 'RECEIVED_VIA_NETBANKING'
            : 'Settled / Recovered';

        nextCheques = nextCheques.map((c) =>
          c.id !== chequeId
            ? c
            : {
                ...c,
                status: nextChequeStatus,
                hasBounceHistory: true,
                recoveryStatus,
                recoveredAmount: totalPaid,
                penaltyRecoveredAmount:
                  totalCharges > 0 ? totalCharges : c.penaltyRecoveredAmount,
                recoveryDate: submission.paymentDate,
                recoveryMode: paymentMode,
                recoveryRef: payRecord.refNumber,
                recoveryPayments: updatedPayments,
                settledAt: remainingBal === 0 ? now : c.settledAt,
                settledViaMode: paymentMode,
                bounceChargesCollected:
                  totalCharges > 0 ? totalCharges : c.bounceChargesCollected,
                bankCollectionStatus:
                  submission.bankCollectionStatus ||
                  c.bankCollectionStatus ||
                  'Collected from Bank',
                collectedFromBankDate:
                  (submission.bankCollectionStatus || c.bankCollectionStatus) ===
                  'Collected from Bank'
                    ? c.collectedFromBankDate || submission.paymentDate
                    : c.collectedFromBankDate,
                remarks: submission.remarks || c.remarks,
                updatedAt: now,
              }
        );

        if (remainingBal === 0) {
          nextSchedules = nextSchedules.map((sch) => ({
            ...sch,
            cheques: (sch.cheques || []).map((item) =>
              item.clearingChequeId === oldCheque.id ||
              (oldCheque.scheduleItemId && item.id === oldCheque.scheduleItemId)
                ? {
                    ...item,
                    status: 'RECEIVED_VIA_NETBANKING' as ScheduledChequeStatus,
                    settlementMode: paymentMode,
                    settlementUtr: payRecord.refNumber,
                    settlementDate: submission.paymentDate,
                    settlementBankAccountId: receivingBankId,
                    settlementDayBookId: principalEntryId,
                  }
                : item
            ),
          }));
        }

        newLogs.push(
          createAuditEntry({
            timestamp: now,
            companyId: targetComp.id,
            companyName: targetComp.profile.companyName,
            batchId: sourceBatch?.id,
            batchRef: sourceBatch?.batchRef,
            chequeId: oldCheque.id,
            chequeNumber: oldCheque.chequeNumber,
            actionType: 'BOUNCE_SETTLED_VIA_NETBANKING',
            actor,
            description: `Marked bounced cheque #${oldCheque.chequeNumber} (${oldCheque.partyName}) as ${nextChequeStatus} via ${paymentMode} (Ref: ${payRecord.refNumber}): Principal ${formatINR(principalAmt)}${
              penaltyAmt > 0 ? ` + Penalty ${formatINR(penaltyAmt)}` : ''
            }. Paid ${formatINR(totalPaid)} / Bal ${formatINR(remainingBal)}. Bounce history preserved & Day Book CR posted.`,
            oldValue: oldCheque.status,
            newValue: nextChequeStatus,
          })
        );
      } else if (submission.choice === 'REPLACEMENT_CHEQUE') {
        let linkedBatch: ClearingBatch | undefined;
        let createdRepCheque: ChequeEntry | undefined;

        if (submission.batchMode !== 'none') {
          linkedBatch = resolveOrCreateBatch(
            submission.batchMode,
            submission.targetBatchId,
            submission.newBatchDepositDate,
            submission.newBatchBankAccountId
          );
          createdRepCheque = {
            id: `chq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            batchId: linkedBatch.id,
            companyBankAccountId:
              linkedBatch.companyBankAccountId ||
              oldCheque.companyBankAccountId,
            chequeDate: submission.newChequeDate,
            chequeNumber: submission.newChequeNumber,
            micrCode: oldCheque.micrCode,
            draweeBank: submission.bankName,
            draweeBranch: submission.branchName,
            clearingType: oldCheque.clearingType,
            partyName: oldCheque.partyName,
            customerCode: oldCheque.customerCode,
            invoiceRef: oldCheque.invoiceRef,
            amount: submission.amount,
            status: 'Draft',
            presentationCount: 1,
            scheduleId: oldCheque.scheduleId,
            scheduleItemId: oldCheque.scheduleItemId,
            installmentNumber: oldCheque.installmentNumber,
            replacesChequeId: oldCheque.id,
            replacesChequeNumber: oldCheque.chequeNumber,
            remarks:
              submission.remarks ||
              `Replacement cheque for bounced Chq #${oldCheque.chequeNumber}`,
            createdAt: now,
            updatedAt: now,
          };
          nextCheques = [...nextCheques, createdRepCheque];
          newLogs.push(
            createAuditEntry({
              timestamp: now,
              companyId: targetComp.id,
              companyName: targetComp.profile.companyName,
              batchId: linkedBatch.id,
              batchRef: linkedBatch.batchRef,
              chequeId: createdRepCheque.id,
              chequeNumber: createdRepCheque.chequeNumber,
              actionType: 'CHEQUE_ADDED',
              actor,
              description: `Added replacement cheque #${createdRepCheque.chequeNumber} (${submission.bankName}, ${formatINR(submission.amount)}) to batch ${linkedBatch.batchRef} replacing bounced #${oldCheque.chequeNumber}.`,
              newValue: 'Draft',
            })
          );
        }

        const payRecord: RecoveryPaymentRecord = {
          id: `pay-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          mode: 'Replacement Cheque',
          refNumber: `Chq #${submission.newChequeNumber} (${submission.bankName})`,
          paymentDate: submission.newChequeDate,
          amount: submission.amount,
          bounceChargesCollected:
            submission.bounceChargesCollected > 0
              ? submission.bounceChargesCollected
              : undefined,
          remarks: submission.remarks,
          recordedAt: now,
        };
        const updatedPayments = buildUpdatedPayments(payRecord);
        const totalPaid = Math.min(
          oldCheque.amount,
          updatedPayments.reduce((s, p) => s + p.amount, 0)
        );
        const remainingBal = Math.max(0, oldCheque.amount - totalPaid);
        const totalCharges =
          (oldCheque.bounceChargesCollected ?? 0) +
          submission.bounceChargesCollected;
        const recoveryStatus: RecoveryStatus =
          remainingBal === 0 ? 'Recovered / Settled' : 'Partially Recovered';

        nextCheques = nextCheques.map((c) =>
          c.id !== chequeId
            ? c
            : {
                ...c,
                status: 'Settled / Recovered' as ChequeStatus,
                hasBounceHistory: true,
                recoveryStatus,
                recoveredAmount: totalPaid,
                recoveryDate: submission.newChequeDate,
                recoveryMode: 'Replacement Cheque',
                recoveryRef: `#${submission.newChequeNumber}`,
                recoveryPayments: updatedPayments,
                bounceChargesCollected:
                  totalCharges > 0 ? totalCharges : c.bounceChargesCollected,
                replacementChequeNumber: submission.newChequeNumber,
                replacementChequeDate: submission.newChequeDate,
                replacementBankName: submission.bankName,
                replacementChequeId: createdRepCheque?.id,
                bankCollectionStatus: 'Collected from Bank',
                collectedFromBankDate: c.collectedFromBankDate || today,
                remarks: submission.remarks || c.remarks,
                updatedAt: now,
              }
        );

        newLogs.push(
          createAuditEntry({
            timestamp: now,
            companyId: targetComp.id,
            companyName: targetComp.profile.companyName,
            batchId: sourceBatch?.id,
            batchRef: sourceBatch?.batchRef,
            chequeId: oldCheque.id,
            chequeNumber: oldCheque.chequeNumber,
            actionType: 'RECOVERY_UPDATED',
            actor,
            description: `Replaced bounced cheque #${oldCheque.chequeNumber} (${oldCheque.partyName}) with new cheque #${submission.newChequeNumber} (${submission.bankName}, ${formatINR(submission.amount)})${
              linkedBatch ? ` in batch ${linkedBatch.batchRef}` : ''
            }.`,
            oldValue: oldCheque.status,
            newValue: 'Settled / Recovered',
          })
        );
      } else if (submission.choice === 'RE_PRESENT') {
        // Hard-lock check: presentation limit, 90-day stale check, or fatal bounce reason
        const maxPres = targetComp.profile.maxPresentationsAllowed ?? 2;
        const curPresCount = oldCheque.presentationCount || 1;
        const targetDepDate =
          submission.batchMode === 'existing' && submission.targetBatchId
            ? nextBatches.find((b) => b.id === submission.targetBatchId)
                ?.depositDate || today
            : submission.newBatchDepositDate || today;
        const isStale = daysDiffIso(targetDepDate, oldCheque.chequeDate) > 90;
        const isFatalReason =
          /account\s*closed|payment\s*stopped|stop\s*payment|signature|deceased|insolvent|frozen/i.test(
            oldCheque.bounceReason || ''
          );
        if (curPresCount >= maxPres || isStale || isFatalReason) {
          return prev;
        }

        const targetBatch = resolveOrCreateBatch(
          submission.batchMode,
          submission.targetBatchId,
          submission.newBatchDepositDate,
          submission.newBatchBankAccountId
        );
        const nextPresCount = curPresCount + 1;
        const presSuffix =
          nextPresCount === 2 ? 'nd' : nextPresCount === 3 ? 'rd' : 'th';
        const clonedCheque: ChequeEntry = {
          id: `chq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          batchId: targetBatch.id,
          companyBankAccountId:
            targetBatch.companyBankAccountId || oldCheque.companyBankAccountId,
          chequeDate: oldCheque.chequeDate,
          chequeNumber: oldCheque.chequeNumber,
          micrCode: oldCheque.micrCode,
          draweeBank: oldCheque.draweeBank,
          draweeBranch: oldCheque.draweeBranch,
          clearingType: oldCheque.clearingType,
          partyName: oldCheque.partyName,
          customerCode: oldCheque.customerCode,
          invoiceRef: oldCheque.invoiceRef,
          amount: oldCheque.amount,
          status: 'Draft',
          presentationCount: nextPresCount,
          scheduleId: oldCheque.scheduleId,
          scheduleItemId: oldCheque.scheduleItemId,
          installmentNumber: oldCheque.installmentNumber,
          hasBounceHistory: true,
          rootChequeId: oldCheque.rootChequeId || oldCheque.id,
          parentChequeId: oldCheque.id,
          reDepositedFromChequeId: oldCheque.id,
          remarks:
            submission.remarks ||
            `${nextPresCount}${presSuffix} Presentation (Re-deposited from ${sourceBatch?.batchRef || 'prior batch'})`,
          createdAt: now,
          updatedAt: now,
        };

        nextCheques = nextCheques
          .map((c) =>
            c.id !== chequeId
              ? c
              : {
                  ...c,
                  status: 'Re-Deposited' as ChequeStatus,
                  hasBounceHistory: true,
                  reDepositedToBatchId: targetBatch.id,
                  reDepositedToBatchRef: targetBatch.batchRef,
                  reDepositedChequeId: clonedCheque.id,
                  bankCollectionStatus: 'Collected from Bank' as const,
                  collectedFromBankDate: c.collectedFromBankDate || today,
                  remarks: submission.remarks || c.remarks,
                  updatedAt: now,
                }
          )
          .concat(clonedCheque);

        nextSchedules = nextSchedules.map((sch) => ({
          ...sch,
          cheques: (sch.cheques || []).map((item) =>
            item.clearingChequeId === oldCheque.id ||
            (oldCheque.scheduleItemId && item.id === oldCheque.scheduleItemId)
              ? {
                  ...item,
                  status: 'In Clearing' as ScheduledChequeStatus,
                  clearingBatchId: targetBatch.id,
                  clearingBatchRef: targetBatch.batchRef,
                  clearingChequeId: clonedCheque.id,
                }
              : item
          ),
        }));

        newLogs.push(
          createAuditEntry({
            timestamp: now,
            companyId: targetComp.id,
            companyName: targetComp.profile.companyName,
            batchId: sourceBatch?.id,
            batchRef: sourceBatch?.batchRef,
            chequeId: oldCheque.id,
            chequeNumber: oldCheque.chequeNumber,
            actionType: 'CHEQUE_REDEPOSITED',
            actor,
            description: `Moved bounced cheque #${oldCheque.chequeNumber} (${oldCheque.partyName}, ${formatINR(oldCheque.amount)}) to Re-Deposit (${nextPresCount}${presSuffix}-time presentation) in batch ${targetBatch.batchRef}.`,
            oldValue: oldCheque.status,
            newValue: 'Re-Deposited',
          })
        );

        newLogs.push(
          createAuditEntry({
            timestamp: now,
            companyId: targetComp.id,
            companyName: targetComp.profile.companyName,
            batchId: targetBatch.id,
            batchRef: targetBatch.batchRef,
            chequeId: clonedCheque.id,
            chequeNumber: clonedCheque.chequeNumber,
            actionType: 'CHEQUE_REDEPOSITED',
            actor,
            description: `Scheduled ${nextPresCount}${presSuffix}-time presentation of cheque #${clonedCheque.chequeNumber} (${clonedCheque.partyName}, ${formatINR(clonedCheque.amount)}) in batch ${targetBatch.batchRef}.`,
            newValue: `Draft (${nextPresCount}${presSuffix} Presentation)`,
          })
        );
      }

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== companyId
            ? comp
            : {
                ...comp,
                batches: nextBatches,
                cheques: nextCheques,
                chequeSchedules: nextSchedules,
                dayBookEntries: nextDayBook,
                activeBatchId: nextActiveBatchId,
              }
        ),
        auditLogs: [...newLogs, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleSaveProfile = (profile: CorporateProfile) => {
    updateActiveCompany((comp) => ({ ...comp, profile }));
  };

  const handleAddBankAccount = (
    account: Omit<CompanyBankAccount, 'id'>
  ): string => {
    const newId = `acc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const newAcc: CompanyBankAccount = {
      ...account,
      openingBalance: account.openingBalance ?? 0,
      id: newId,
    };
    updateActiveCompany((comp) => ({
      ...comp,
      bankAccounts: [...comp.bankAccounts, newAcc],
    }));
    return newId;
  };

  const handleAddManualDayBookEntry = (submission: ManualDayBookSubmission) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const actor =
        currentUserRole === 'Admin'
          ? `${targetComp.profile.defaultChecker || 'Treasury Admin'} (Admin)`
          : `${targetComp.profile.defaultMaker || 'Treasury Operator'} (Maker)`;
      const entry: DayBookEntry = {
        id: `db-man-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        companyBankAccountId: submission.companyBankAccountId,
        txDate: submission.txDate,
        voucherType: submission.voucherType,
        direction: submission.direction,
        amount: submission.amount,
        partyName: submission.partyName,
        narration: submission.narration,
        refNo: submission.refNo,
        source: 'MANUAL',
        dedupeKey: `${buildDayBookDedupeKey({
          companyBankAccountId: submission.companyBankAccountId,
          txDate: submission.txDate,
          amount: submission.amount,
          direction: submission.direction,
          narration: submission.narration,
        })}|manual-${Date.now()}`,
        createdAt: now,
        createdBy: actor,
      };
      const bank = targetComp.bankAccounts.find(
        (b) => b.id === submission.companyBankAccountId
      );
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        actionType: 'DAY_BOOK_POSTED',
        actor,
        description: `Manual Day Book ${submission.voucherType} (${submission.direction}) of ${formatINR(submission.amount)} for ${submission.partyName} in ${bank ? bank.bankName : 'Cash Book'}.`,
        newValue: `${submission.direction} ${formatINR(submission.amount)}`,
      });
      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                dayBookEntries: [...(comp.dayBookEntries || []), entry],
              }
        ),
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleDeleteDayBookEntry = (entryId: string) => {
    updateActiveCompany((comp) => ({
      ...comp,
      dayBookEntries: (comp.dayBookEntries || []).filter(
        (e) => e.id !== entryId
      ),
    }));
  };

  const handleUpdateBankAccount = (
    id: string,
    patch: Partial<CompanyBankAccount>
  ) => {
    updateActiveCompany((comp) => ({
      ...comp,
      bankAccounts: comp.bankAccounts.map((acc) => {
        if (patch.isDefault) {
          return acc.id === id
            ? { ...acc, ...patch, isDefault: true }
            : { ...acc, isDefault: false };
        }
        return acc.id === id ? { ...acc, ...patch } : acc;
      }),
    }));
  };

  const handleDeleteBankAccount = (id: string) => {
    updateActiveCompany((comp) => ({
      ...comp,
      bankAccounts: comp.bankAccounts.filter((acc) => acc.id !== id),
    }));
  };

  const handleResetDemoData = () => {
    const fresh = resetTreasuryState();
    setState(fresh);
    setEditingCheque(null);
    setActiveModule('dashboard');
  };

  const handleExportFullBackup = () => {
    const result = exportFullBackupJson(state);
    setBackupNotice({
      type: 'success',
      message: `Full JSON backup downloaded (${result.filename}) — ${result.companyCount} ${result.companyCount === 1 ? 'company' : 'companies'}, ${result.batchCount} batches, ${result.chequeCount} cheques, and ${result.dayBookCount} Day Book entries.`,
    });
  };

  const handleRestoreBackupFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseBackupJsonState(text);
      if (!parsed.ok) {
        setBackupNotice({ type: 'error', message: parsed.error });
        return;
      }
      setPendingRestore({ ...parsed, fileName: file.name });
    } catch {
      setBackupNotice({
        type: 'error',
        message: 'Failed to read the selected backup file.',
      });
    }
  };

  const handleConfirmRestoreBackup = () => {
    if (!pendingRestore) return;
    const restored = pendingRestore.state;
    setState(restored);
    saveTreasuryState(restored);
    setEditingCheque(null);
    setCustomerNavSelection(null);
    setBackupNotice({
      type: 'success',
      message: `Backup restored locally from "${pendingRestore.fileName}" — ${pendingRestore.companyCount} ${pendingRestore.companyCount === 1 ? 'company' : 'companies'}, ${pendingRestore.batchCount} batches, ${pendingRestore.chequeCount} cheques, and ${pendingRestore.dayBookCount} Day Book entries loaded.`,
    });
    setPendingRestore(null);
  };

  const currentActorName =
    currentUserRole === 'Admin'
      ? activeCompany.profile.defaultChecker || 'Treasury Admin'
      : activeCompany.profile.defaultMaker || 'Treasury Operator';

  const handleSaveCustomerProfile = (
    companyId: string,
    profile: CustomerProfile
  ) => {
    const key = getCustomerKey(profile.customerCode, profile.partyName);
    setState((prev) => ({
      ...prev,
      companies: prev.companies.map((comp) => {
        if (comp.id !== companyId) return comp;
        const existing = comp.customers || [];
        const matchIdx = existing.findIndex(
          (c) =>
            c.id === profile.id ||
            getCustomerKey(c.customerCode, c.partyName) === key
        );
        const nextCustomers =
          matchIdx >= 0
            ? existing.map((c, idx) => (idx === matchIdx ? profile : c))
            : [profile, ...existing];
        return {
          ...comp,
          customers: nextCustomers,
        };
      }),
    }));
  };

  const handleUploadCustomerDocuments = (
    companyId: string,
    docs: CustomerDocument[]
  ) => {
    if (docs.length === 0) return;
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp = prev.companies.find((c) => c.id === companyId);
      if (!targetComp) return prev;
      const newLogs = docs.map((doc) =>
        createAuditEntry({
          timestamp: doc.uploadedAt || now,
          companyId: targetComp.id,
          companyName: targetComp.profile.companyName,
          batchId: doc.linkedBatchId,
          batchRef: doc.linkedBatchRef,
          chequeId: doc.linkedChequeId,
          chequeNumber: doc.linkedChequeNumber,
          customerKey: doc.customerKey,
          customerName: doc.customerName,
          documentId: doc.id,
          documentTitle: doc.title,
          actionType: 'DOCUMENT_UPLOADED',
          actor: doc.uploadedBy,
          description: `Uploaded ${doc.docType} "${doc.title}" (${doc.fileName}) for ${doc.customerName}${doc.linkedChequeNumber ? ` (linked to Chq #${doc.linkedChequeNumber})` : ''}.`,
          newValue: doc.docType,
        })
      );
      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== companyId
            ? comp
            : {
                ...comp,
                documents: [...docs, ...(comp.documents || [])],
              }
        ),
        auditLogs: [...newLogs, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleDeleteCustomerDocument = (
    companyId: string,
    doc: CustomerDocument
  ) => {
    if (currentUserRole !== 'Admin') return;
    const now = new Date().toISOString();
    void deleteDocumentBlob(doc.id);
    setState((prev) => {
      const targetComp = prev.companies.find((c) => c.id === companyId);
      if (!targetComp) return prev;
      const actor = `${targetComp.profile.defaultChecker || 'Treasury Admin'} (Admin)`;
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId: doc.linkedBatchId,
        batchRef: doc.linkedBatchRef,
        chequeId: doc.linkedChequeId,
        chequeNumber: doc.linkedChequeNumber,
        customerKey: doc.customerKey,
        customerName: doc.customerName,
        documentId: doc.id,
        documentTitle: doc.title,
        actionType: 'DOCUMENT_DELETED',
        actor,
        description: `Deleted ${doc.docType} "${doc.title}" (${doc.fileName}) from ${doc.customerName}'s document vault (Admin action).`,
        oldValue: doc.title,
        newValue: 'Deleted',
      });
      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== companyId
            ? comp
            : {
                ...comp,
                documents: (comp.documents || []).filter(
                  (d) => d.id !== doc.id
                ),
              }
        ),
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleRecordDocumentShare = (
    companyId: string,
    params: {
      customerKey: string;
      customerName: string;
      documents: CustomerDocument[];
      recipientPhone: string;
      channel: 'WhatsApp Web' | 'Direct File Share' | 'Copy Link';
    }
  ) => {
    const now = new Date().toISOString();
    const sharedIds = new Set(params.documents.map((d) => d.id));
    setState((prev) => {
      const targetComp = prev.companies.find((c) => c.id === companyId);
      if (!targetComp) return prev;
      const actor =
        currentUserRole === 'Admin'
          ? `${targetComp.profile.defaultChecker || 'Treasury Admin'} (Admin)`
          : `${targetComp.profile.defaultMaker || 'Treasury Operator'} (Maker)`;
      const titles = params.documents.map((d) => `"${d.title}"`).join(', ');
      const firstDoc = params.documents[0];
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        batchId: firstDoc?.linkedBatchId,
        batchRef: firstDoc?.linkedBatchRef,
        chequeId: firstDoc?.linkedChequeId,
        chequeNumber: firstDoc?.linkedChequeNumber,
        customerKey: params.customerKey,
        customerName: params.customerName,
        documentId: firstDoc?.id,
        documentTitle:
          params.documents.length === 1
            ? firstDoc.title
            : `${params.documents.length} Documents`,
        actionType: 'DOCUMENT_SHARED',
        actor,
        description: `Shared ${params.documents.length} document${params.documents.length === 1 ? '' : 's'} (${titles}) with ${params.customerName} via ${params.channel} (${params.recipientPhone}).`,
        newValue: `${params.channel} → ${params.recipientPhone}`,
      });
      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== companyId
            ? comp
            : {
                ...comp,
                documents: (comp.documents || []).map((d) =>
                  sharedIds.has(d.id)
                    ? {
                        ...d,
                        shareCount: (d.shareCount ?? 0) + 1,
                        lastSharedAt: now,
                        lastSharedTo: params.recipientPhone,
                      }
                    : d
                ),
              }
        ),
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleSaveSchedule = (
    payload: Omit<CustomerChequeSchedule, 'id' | 'createdAt' | 'updatedAt'>,
    existingId?: string
  ) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const existingSchedules = targetComp.chequeSchedules || [];
      const existing = existingId
        ? existingSchedules.find((s) => s.id === existingId)
        : undefined;

      const totalVal = (payload.cheques || []).reduce(
        (sum, item) => sum + item.amount,
        0
      );

      if (existing) {
        const draftUpdated: CustomerChequeSchedule = {
          ...existing,
          ...payload,
          id: existing.id,
          createdAt: existing.createdAt,
          updatedAt: now,
        };
        const synced = syncSingleScheduleToDraftBatches({
          company: targetComp,
          schedule: draftUpdated,
          holidays: targetComp.bankHolidays || [],
          now,
          actor: currentActorName,
          reasonLabel: `Schedule Update — ${draftUpdated.customerName}`,
        });
        const log = createAuditEntry({
          timestamp: now,
          companyId: targetComp.id,
          companyName: targetComp.profile.companyName,
          customerName: synced.schedule.customerName,
          actionType: 'SCHEDULE_UPDATED',
          actor: currentActorName,
          description: `Updated PDC/EMI cheque schedule for ${synced.schedule.customerName} (${synced.schedule.loanRefNo}) — ${synced.schedule.cheques.length} cheques (${formatINR(totalVal)})${
            synced.assignedCount > 0
              ? `; auto-assigned ${synced.assignedCount} due(s) into bank Draft batches`
              : ''
          }.`,
        });
        return {
          ...prev,
          companies: prev.companies.map((comp) =>
            comp.id !== targetComp.id
              ? comp
              : {
                  ...comp,
                  batches: synced.batches,
                  cheques: synced.cheques,
                  activeBatchId: synced.activeBatchId,
                  chequeSchedules: existingSchedules.map((s) =>
                    s.id === existing.id ? synced.schedule : s
                  ),
                }
          ),
          auditLogs: [log, ...synced.logs, ...(prev.auditLogs || [])],
        };
      }

      const createdDraft: CustomerChequeSchedule = {
        ...payload,
        id: `sch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: now,
        updatedAt: now,
      };
      const synced = syncSingleScheduleToDraftBatches({
        company: targetComp,
        schedule: createdDraft,
        holidays: targetComp.bankHolidays || [],
        now,
        actor: currentActorName,
        reasonLabel: `New Schedule — ${createdDraft.customerName}`,
      });
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        customerName: synced.schedule.customerName,
        actionType: 'SCHEDULE_CREATED',
        actor: currentActorName,
        description: `Created PDC/EMI cheque schedule for ${synced.schedule.customerName} (${synced.schedule.loanRefNo}) — ${synced.schedule.cheques.length} cheques (${formatINR(totalVal)})${
          synced.assignedCount > 0
            ? ` and auto-inserted ${synced.assignedCount} PDC(s) into holiday-adjusted bank Draft batches`
            : ''
        }.`,
      });
      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                batches: synced.batches,
                cheques: synced.cheques,
                activeBatchId: synced.activeBatchId,
                chequeSchedules: [synced.schedule, ...existingSchedules],
              }
        ),
        auditLogs: [log, ...synced.logs, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleDeleteSchedule = (scheduleId: string) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const existing = (targetComp.chequeSchedules || []).find(
        (s) => s.id === scheduleId
      );
      if (!existing) return prev;

      for (const doc of existing.scannedDocuments || []) {
        void deleteDocumentBlob(doc.id);
      }

      const cleaned = deleteScheduleDraftChequesFromCompany({
        company: targetComp,
        scheduleId,
      });

      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        customerName: existing.customerName,
        actionType: 'SCHEDULE_DELETED',
        actor: currentActorName,
        description: `Deleted PDC/EMI cheque schedule for ${existing.customerName} (${existing.loanRefNo}) and cleared unlocked Draft batch entries.`,
      });

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                batches: cleaned.batches,
                cheques: cleaned.cheques,
                activeBatchId: cleaned.activeBatchId,
                chequeSchedules: cleaned.chequeSchedules,
              }
        ),
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleAddBankHoliday = (holiday: Omit<BankHoliday, 'id'>) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const currentHolidays = targetComp.bankHolidays || [];
      const existsIdx = currentHolidays.findIndex(
        (h) => h.date === holiday.date
      );
      const nextHoliday: BankHoliday = {
        ...holiday,
        id:
          existsIdx >= 0
            ? currentHolidays[existsIdx].id
            : `hol-${holiday.date}-${Math.random().toString(36).slice(2, 6)}`,
      };
      const nextHolidays =
        existsIdx >= 0
          ? currentHolidays.map((h, idx) =>
              idx === existsIdx ? nextHoliday : h
            )
          : [...currentHolidays, nextHoliday];
      const recalcSchedules = recalculateScheduleDates(
        targetComp.chequeSchedules || [],
        nextHolidays
      );
      const synced = syncAllSchedulesToDraftBatches({
        company: { ...targetComp, chequeSchedules: recalcSchedules },
        holidays: nextHolidays,
        now,
        actor: currentActorName,
        reasonLabel: `Bank Holiday Update (${holiday.name})`,
      });
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        actionType: 'BANK_HOLIDAY_UPDATED',
        actor: currentActorName,
        description: `Added bank holiday "${holiday.name}" (${formatIndianDate(holiday.date)}) and shifted Draft clearing batches accordingly.`,
      });
      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                bankHolidays: nextHolidays,
                batches: synced.batches,
                cheques: synced.cheques,
                activeBatchId: synced.activeBatchId,
                chequeSchedules: synced.chequeSchedules,
              }
        ),
        auditLogs: [log, ...synced.logs, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleDeleteBankHoliday = (holidayId: string) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const targetHol = (targetComp.bankHolidays || []).find(
        (h) => h.id === holidayId
      );
      if (!targetHol) return prev;
      const nextHolidays = (targetComp.bankHolidays || []).filter(
        (h) => h.id !== holidayId
      );
      const recalcSchedules = recalculateScheduleDates(
        targetComp.chequeSchedules || [],
        nextHolidays
      );
      const synced = syncAllSchedulesToDraftBatches({
        company: { ...targetComp, chequeSchedules: recalcSchedules },
        holidays: nextHolidays,
        now,
        actor: currentActorName,
        reasonLabel: `Bank Holiday Removed (${targetHol.name})`,
      });
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        actionType: 'BANK_HOLIDAY_UPDATED',
        actor: currentActorName,
        description: `Removed bank holiday "${targetHol.name}" (${formatIndianDate(targetHol.date)}) and recalculated Draft clearing batches.`,
      });
      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                bankHolidays: nextHolidays,
                batches: synced.batches,
                cheques: synced.cheques,
                activeBatchId: synced.activeBatchId,
                chequeSchedules: synced.chequeSchedules,
              }
        ),
        auditLogs: [log, ...synced.logs, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleRestoreDefaultHolidays = () => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const defaults = getDefaultIndianBankHolidays();
      const recalcSchedules = recalculateScheduleDates(
        targetComp.chequeSchedules || [],
        defaults
      );
      const synced = syncAllSchedulesToDraftBatches({
        company: { ...targetComp, chequeSchedules: recalcSchedules },
        holidays: defaults,
        now,
        actor: currentActorName,
        reasonLabel: 'Restored Default Indian Bank Holidays',
      });
      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        actionType: 'BANK_HOLIDAY_UPDATED',
        actor: currentActorName,
        description: `Restored default Indian & Tamil Nadu bank holiday calendar (${defaults.length} dates) and updated Draft clearing batches.`,
      });
      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                bankHolidays: defaults,
                batches: synced.batches,
                cheques: synced.cheques,
                activeBatchId: synced.activeBatchId,
                chequeSchedules: synced.chequeSchedules,
              }
        ),
        auditLogs: [log, ...synced.logs, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleDeferScheduledCheque = (params: {
    scheduleId: string;
    scheduledChequeId: string;
    newDate: string;
    reason: string;
  }): { ok: boolean; error?: string } => {
    const now = new Date().toISOString();
    const previewRes = deferScheduledChequeInCompany({
      company: activeCompany,
      scheduleId: params.scheduleId,
      scheduledChequeId: params.scheduledChequeId,
      newDate: params.newDate,
      reason: params.reason,
      holidays: activeCompany.bankHolidays || [],
      now,
      actor: currentActorName,
    });
    if (!previewRes.ok) {
      return { ok: false, error: previewRes.error };
    }

    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const res = deferScheduledChequeInCompany({
        company: targetComp,
        scheduleId: params.scheduleId,
        scheduledChequeId: params.scheduledChequeId,
        newDate: params.newDate,
        reason: params.reason,
        holidays: targetComp.bankHolidays || [],
        now,
        actor: currentActorName,
      });
      if (!res.ok) return prev;

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                batches: res.batches,
                cheques: res.cheques,
                chequeSchedules: res.chequeSchedules,
                activeBatchId: res.activeBatchId,
              }
        ),
        auditLogs: [...res.logs, ...(prev.auditLogs || [])],
      };
    });

    return { ok: true };
  };

  const handleHoldScheduledCheque = (params: {
    scheduleId: string;
    scheduledChequeId: string;
    expectedPaymentDate?: string;
    reason: string;
  }): { ok: boolean; error?: string } => {
    const now = new Date().toISOString();
    const previewRes = holdScheduledChequeInCompany({
      company: activeCompany,
      scheduleId: params.scheduleId,
      scheduledChequeId: params.scheduledChequeId,
      expectedPaymentDate: params.expectedPaymentDate,
      reason: params.reason,
      now,
      actor: currentActorName,
    });
    if (!previewRes.ok) {
      return { ok: false, error: previewRes.error };
    }

    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const res = holdScheduledChequeInCompany({
        company: targetComp,
        scheduleId: params.scheduleId,
        scheduledChequeId: params.scheduledChequeId,
        expectedPaymentDate: params.expectedPaymentDate,
        reason: params.reason,
        now,
        actor: currentActorName,
      });
      if (!res.ok) return prev;

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                batches: res.batches,
                cheques: res.cheques,
                chequeSchedules: res.chequeSchedules,
                activeBatchId: res.activeBatchId,
              }
        ),
        auditLogs: [...res.logs, ...(prev.auditLogs || [])],
      };
    });

    return { ok: true };
  };

  const handleReleaseScheduledHold = (params: {
    scheduleId: string;
    scheduledChequeId: string;
  }) => {
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];
      const sch = (targetComp.chequeSchedules || []).find(
        (s) => s.id === params.scheduleId
      );
      const item = sch?.cheques.find((i) => i.id === params.scheduledChequeId);
      if (!sch || !item || item.status !== 'ON_HOLD_NETBANKING') return prev;

      const updatedSch: CustomerChequeSchedule = {
        ...sch,
        updatedAt: now,
        cheques: sch.cheques.map((c) =>
          c.id !== params.scheduledChequeId
            ? c
            : {
                ...c,
                status: 'Scheduled' as ScheduledChequeStatus,
                holdReason: undefined,
                holdExpectedPaymentDate: undefined,
              }
        ),
      };

      const synced = syncSingleScheduleToDraftBatches({
        company: targetComp,
        schedule: updatedSch,
        holidays: targetComp.bankHolidays || [],
        now,
        actor: currentActorName,
        reasonLabel: `Hold Released — PDC #${item.chequeNumber}`,
      });

      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        chequeNumber: item.chequeNumber,
        customerName: sch.customerName,
        actionType: 'PDC_HOLD_RELEASED',
        actor: currentActorName,
        description: `Released Net Banking Hold on PDC #${item.chequeNumber} (${sch.customerName}) and auto-assigned back into Draft clearing batch.`,
        oldValue: 'ON_HOLD_NETBANKING',
        newValue: 'In Clearing (Draft Batch)',
      });

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                batches: synced.batches,
                cheques: synced.cheques,
                activeBatchId: synced.activeBatchId,
                chequeSchedules: (comp.chequeSchedules || []).map((s) =>
                  s.id === sch.id ? synced.schedule : s
                ),
              }
        ),
        auditLogs: [log, ...synced.logs, ...(prev.auditLogs || [])],
      };
    });
  };

  const handleSettleOnHoldScheduledCheque = (params: {
    scheduleId: string;
    scheduledChequeId: string;
    paymentMode: RecoveryPaymentMode;
    utrNumber: string;
    receivingBankAccountId: string;
    paymentDate: string;
    amount: number;
    leafDisposition: 'Returned to Customer' | 'Cancelled & Filed';
    notes?: string;
  }): { ok: boolean; error?: string } => {
    const sch = (activeCompany.chequeSchedules || []).find(
      (s) => s.id === params.scheduleId
    );
    const item = sch?.cheques.find((i) => i.id === params.scheduledChequeId);
    if (!sch || !item) {
      return { ok: false, error: 'Scheduled cheque item not found.' };
    }
    const cleanUtr = params.utrNumber.trim();
    if (params.paymentMode !== 'Cash' && cleanUtr.length < 4) {
      return {
        ok: false,
        error: 'UTR / Bank Reference Number is required for digital settlement.',
      };
    }
    if (params.paymentMode !== 'Cash') {
      const dupInRecovery = activeCompany.cheques.some((ch) =>
        (ch.recoveryPayments || []).some(
          (p) =>
            p.mode !== 'Cash' &&
            p.refNumber?.trim().toUpperCase() === cleanUtr.toUpperCase()
        )
      );
      const dupInDayBook = (activeCompany.dayBookEntries || []).some(
        (db) => db.refNo?.trim().toUpperCase() === cleanUtr.toUpperCase()
      );
      if (dupInRecovery || dupInDayBook) {
        return {
          ok: false,
          error: `UTR "${cleanUtr}" already exists in Day Book or Recovery Ledger.`,
        };
      }
    }

    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp =
        prev.companies.find((c) => c.id === prev.activeCompanyId) ||
        prev.companies[0];

      const bankId =
        params.paymentMode === 'Cash'
          ? 'CASH'
          : params.receivingBankAccountId ||
            sch.companyBankAccountId ||
            targetComp.bankAccounts.find((b) => b.isDefault)?.id ||
            targetComp.bankAccounts[0]?.id ||
            'CASH';

      const narration = `Held PDC Settled (${params.paymentMode} UTR ${cleanUtr}) — Leaf #${item.chequeNumber} (${sch.customerName})`;
      const dbEntryId = `db-hnb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const dbEntry: DayBookEntry = {
        id: dbEntryId,
        companyBankAccountId: bankId,
        txDate: params.paymentDate,
        voucherType: 'Receipt',
        direction: 'CR',
        amount: params.amount,
        partyName: sch.customerName,
        narration,
        refNo: cleanUtr || item.chequeNumber,
        source: 'PDC_HOLD_NETBANKING',
        linkedChequeNumber: item.chequeNumber,
        dedupeKey: `${buildDayBookDedupeKey({
          companyBankAccountId: bankId,
          txDate: params.paymentDate,
          amount: params.amount,
          direction: 'CR',
          narration,
        })}|${cleanUtr || dbEntryId}`,
        createdAt: now,
        createdBy: currentActorName,
      };

      const nextDayBook = appendDeduplicatedDayBookEntries(
        targetComp.dayBookEntries || [],
        [dbEntry]
      ).entries;

      const finalStatus: ScheduledChequeStatus =
        params.leafDisposition === 'Returned to Customer' ||
        params.leafDisposition === 'Cancelled & Filed'
          ? 'RECEIVED_VIA_NETBANKING'
          : 'CANCELLED_LEAF_RETURNED';

      const nextSchedules = (targetComp.chequeSchedules || []).map((s) =>
        s.id !== params.scheduleId
          ? s
          : {
              ...s,
              updatedAt: now,
              cheques: s.cheques.map((c) =>
                c.id !== params.scheduledChequeId
                  ? c
                  : {
                      ...c,
                      status: finalStatus,
                      settlementMode: params.paymentMode,
                      settlementUtr: cleanUtr || 'CASH',
                      settlementDate: params.paymentDate,
                      settlementBankAccountId: bankId,
                      physicalLeafDisposition: params.leafDisposition,
                      settlementDayBookId: dbEntryId,
                    }
              ),
            }
      );

      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        chequeNumber: item.chequeNumber,
        customerName: sch.customerName,
        actionType: 'PDC_SETTLED_ON_HOLD',
        actor: currentActorName,
        description: `Settled held PDC #${item.chequeNumber} (${sch.customerName}) via ${params.paymentMode} (${formatINR(params.amount)}, Ref: ${cleanUtr}), posted CR to Day Book, and closed leaf as "${params.leafDisposition}".`,
        oldValue: item.status,
        newValue: `${finalStatus} (${params.leafDisposition})`,
      });

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== targetComp.id
            ? comp
            : {
                ...comp,
                chequeSchedules: nextSchedules,
                dayBookEntries: nextDayBook,
              }
        ),
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });

    return { ok: true };
  };

  const handleClearCustomerFirstDueFlag = (
    companyId: string,
    customerKey: string
  ) => {
    if (currentUserRole !== 'Admin') return;
    const now = new Date().toISOString();
    setState((prev) => {
      const targetComp = prev.companies.find((c) => c.id === companyId);
      if (!targetComp) return prev;
      let clearedPartyName = customerKey;
      const nextCustomers = (targetComp.customers || []).map((cust) => {
        if (getCustomerKey(cust.customerCode, cust.partyName) !== customerKey) {
          return cust;
        }
        clearedPartyName = cust.partyName;
        return {
          ...cust,
          firstDueBounceFlagged: false,
          firstDueRiskClearedAt: now,
          riskTier: 'STANDARD' as const,
          updatedAt: now,
        };
      });

      const nextSchedules = (targetComp.chequeSchedules || []).map((sch) => {
        if (getCustomerKey(sch.customerCode, sch.customerName) !== customerKey) {
          return sch;
        }
        return {
          ...sch,
          cheques: (sch.cheques || []).map((item) => ({
            ...item,
            isFirstDueRiskFlagged: false,
          })),
        };
      });

      const log = createAuditEntry({
        timestamp: now,
        companyId: targetComp.id,
        companyName: targetComp.profile.companyName,
        customerKey,
        customerName: clearedPartyName,
        actionType: 'FIRST_DUE_FLAG_CLEARED',
        actor: `${currentActorName} (Admin)`,
        description: `Admin cleared 1st-Due Bounce high-risk flag for ${clearedPartyName}.`,
        oldValue: '1ST DUE BOUNCED',
        newValue: 'Cleared',
      });

      return {
        ...prev,
        companies: prev.companies.map((comp) =>
          comp.id !== companyId
            ? comp
            : {
                ...comp,
                customers: nextCustomers,
                chequeSchedules: nextSchedules,
              }
        ),
        auditLogs: [log, ...(prev.auditLogs || [])],
      };
    });
  };

  const overdueEvaluation = useMemo(
    () => evaluateOverdueAlerts(state.companies, alertEvalNowMs),
    [state.companies, alertEvalNowMs]
  );

  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        setAlertEvalNowMs(Date.now());
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    const safetyInterval = window.setInterval(() => {
      setAlertEvalNowMs(Date.now());
    }, 30000);

    let wakeupTimer: number | null = null;
    if (overdueEvaluation.nextWakeupMs !== null) {
      wakeupTimer = window.setTimeout(() => {
        setAlertEvalNowMs(Date.now());
      }, overdueEvaluation.nextWakeupMs);
    }

    return () => {
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.clearInterval(safetyInterval);
      if (wakeupTimer !== null) {
        window.clearTimeout(wakeupTimer);
      }
    };
  }, [overdueEvaluation.nextWakeupMs]);

  const snoozeDueOverdueAlerts = (itemsToSnooze: OverdueChequeAlertItem[]) => {
    if (itemsToSnooze.length === 0) return;
    const snoozedAtMs = Date.now();
    const snoozedIso = new Date(snoozedAtMs).toISOString();
    const chequeIdSet = new Set(itemsToSnooze.map((i) => i.cheque.id));

    recordAlertShownForCheques(Array.from(chequeIdSet), snoozedAtMs);
    setState((prev) => ({
      ...prev,
      companies: prev.companies.map((comp) => {
        const hasMatch = comp.cheques.some((c) => chequeIdSet.has(c.id));
        if (!hasMatch) return comp;
        return {
          ...comp,
          cheques: comp.cheques.map((c) =>
            chequeIdSet.has(c.id)
              ? { ...c, lastAlertShownTime: snoozedIso }
              : c
          ),
        };
      }),
    }));
    setAlertEvalNowMs(snoozedAtMs);
  };

  const handleMarkOverdueChequeCollected = (
    companyId: string,
    chequeId: string
  ) => {
    const today = new Date().toISOString().slice(0, 10);
    handleUpdateChequeRecovery(companyId, chequeId, {
      bankCollectionStatus: 'Collected from Bank',
      collectedFromBankDate: today,
    });
    setAlertEvalNowMs(Date.now());
  };

  const handleViewOverdueInChecklist = (item: OverdueChequeAlertItem) => {
    snoozeDueOverdueAlerts(overdueEvaluation.dueAlertItems);
    setChecklistFocusTarget({
      companyId: item.companyId,
      chequeId: item.cheque.id,
      requestedAt: Date.now(),
    });
    setActiveModule('return-analytics');
  };

  const overdueReturnedCount = overdueEvaluation.overdueItems.length;

  const todayIso = toIsoDate(new Date());
  const dueTodayScheduleCount = (activeCompany.chequeSchedules || []).reduce(
    (sum, sch) =>
      sum +
      (sch.cheques || []).filter(
        (chq) =>
          (chq.status === 'Scheduled' || chq.status === 'In Clearing') &&
          chq.effectiveDate <= todayIso
      ).length,
    0
  );

  const companyReturnedCount = activeCompany.cheques.filter(
    (c) => c.status === 'Returned / Bounced'
  ).length;

  const activeCustomerCount = buildCustomerDirectory(activeCompany).length;

  const navItems: {
    id: ActiveModule;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
    urgentOverdueCount?: number;
  }[] = [
    { id: 'dashboard', label: 'Clearing Dashboard', icon: LayoutDashboard },
    {
      id: 'day-book',
      label: 'Day Book',
      icon: BookOpen,
      count: (activeCompany.dayBookEntries || []).length,
    },
    {
      id: 'eod-report',
      label: 'EOD Report',
      icon: ClipboardCheck,
    },
    { id: 'entry', label: 'Rapid Cheque Entry', icon: FilePlus2 },
    {
      id: 'schedules',
      label: 'Customer Schedule',
      icon: CalendarCheck2,
      count: dueTodayScheduleCount,
    },
    {
      id: 'customers',
      label: 'Customers',
      icon: Users,
      count: activeCustomerCount,
    },
    { id: 'memo', label: 'Bank Deposit Memo', icon: Printer },
    {
      id: 'return-ack',
      label: 'Return Acknowledgement',
      icon: FileCheck2,
      count: companyReturnedCount,
    },
    {
      id: 'letters',
      label: 'Letters / NOC & DD',
      icon: ScrollText,
    },
    {
      id: 'return-analytics',
      label: 'Return Analytics',
      icon: BarChart3,
      urgentOverdueCount: overdueReturnedCount,
    },
    {
      id: 'audit-log',
      label: 'System Audit Log',
      icon: History,
      count: (state.auditLogs || []).length,
    },
    { id: 'settings', label: 'Corporate & Banks', icon: Building2 },
  ];

  const moduleTitleMap: Record<ActiveModule, string> = {
    dashboard: 'Clearing Schedule & Realization Ledger',
    'day-book': 'Day Book (Bank & Cash Book) & Multi-Bank Closing Balance Tally',
    'eod-report': 'End of Day (EOD) Report & Multi-Bank Reconciliation',
    entry: editingCheque ? 'Edit Instrument' : 'High-Speed Keyboard Cheque Entry',
    schedules: 'Customer PDC / EMI Cheque Schedule & Daily Deposit Planner',
    customers: 'Customer Profiles, Document Vault & WhatsApp Sharing',
    memo: 'Official A4 Bank Deposit Memo (PDF)',
    'return-ack': 'Returned Cheque Bank Acknowledgement Letter (PDF)',
    letters: 'Official Letters & Certificates (NOC & DD Cancellation)',
    'return-analytics': 'Returned Cheques Smart Analytics & Field Checklist',
    'audit-log': 'Global System Audit Log & Activity History',
    settings: 'Corporate Entity & Multi-Bank Treasury Setup',
  };

  return (
    <div className="min-h-screen flex bg-[#F4F7FA] text-[#243B53]">
      {/* Executive Deep Navy Sidebar (Hidden in Print) */}
      <aside
        className={`no-print fixed inset-y-0 left-0 z-40 w-[248px] bg-[#102A43] text-[#F4F7FA] flex flex-col justify-between border-r border-[#176B87]/25 transition-transform duration-200 lg:static lg:translate-x-0 shrink-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="px-5 py-5 border-b border-white/10 flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-md bg-[#176B87]/35 border border-[#D4AF37]/60 flex items-center justify-center shrink-0 shadow-xs">
                <Landmark className="w-4 h-4 text-[#D4AF37]" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <span className="font-display text-sm font-bold tracking-tight text-white whitespace-nowrap truncate block">
                  ClearLedger
                </span>
                <span className="text-[10px] font-medium tracking-wider uppercase text-[#14B8A6] block leading-none mt-0.5">
                  Corporate Treasury
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="lg:hidden p-1 text-[#D9E2EC] hover:text-white"
              aria-label="Close navigation"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <nav className="p-3 space-y-1" aria-label="Primary">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeModule === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id !== 'entry') setEditingCheque(null);
                    setActiveModule(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-md text-xs transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-[#14B8A6] text-[#102A43] font-semibold shadow-xs'
                      : 'font-medium text-[#D9E2EC] hover:text-white hover:bg-[#176B87]/35'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isActive ? 'text-[#102A43]' : 'text-[#9FB3C8]'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="flex-1 text-left">{item.label}</span>
                  {item.urgentOverdueCount !== undefined &&
                    item.urgentOverdueCount > 0 && (
                      <span
                        title="Returned cheques overdue 12+ hours"
                        className="overdue-blink-badge text-[10px] font-mono-num font-bold px-1.5 py-0.5 rounded bg-[#DC2626] text-white"
                      >
                        {item.urgentOverdueCount} 12h+
                      </span>
                    )}
                  {item.count !== undefined && item.count > 0 && (
                    <span
                      className={`text-[10px] font-mono-num font-semibold px-1.5 py-0.5 rounded ${
                        isActive
                          ? 'bg-[#102A43]/15 text-[#102A43]'
                          : item.id === 'return-ack'
                          ? 'bg-[#DC2626]/25 text-red-200'
                          : 'text-[#D9E2EC]/90'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Active Corporate Switcher & Batch Context Footer in Sidebar */}
        <div className="p-4 border-t border-white/10 space-y-3 text-xs bg-[#0B1F33]/50">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#9FB3C8] flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D4AF37]" aria-hidden="true" />
                <span>Active Corporate Entity</span>
              </span>
              <span className="text-[10px] font-mono-num text-[#D4AF37]">
                {state.companies.length} {state.companies.length === 1 ? 'Co.' : 'Cos.'}
              </span>
            </div>
            <select
              aria-label="Switch active company"
              value={activeCompany.id}
              onChange={(e) => handleSwitchCompany(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-medium text-white bg-[#176B87]/30 border border-[#176B87]/60 rounded-md focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/60 truncate"
            >
              {state.companies.map((comp) => (
                <option key={comp.id} value={comp.id} className="bg-[#102A43] text-white">
                  {comp.profile.companyName}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowAddCompanyModal(true)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-[#F4F7FA] bg-[#176B87]/30 hover:bg-[#176B87]/50 border border-[#176B87]/60 rounded-md transition-colors"
            >
              <Plus className="w-3.5 h-3.5 text-[#14B8A6]" aria-hidden="true" />
              <span>Add New Company</span>
            </button>
          </div>

          <div className="pt-2.5 border-t border-white/10 space-y-1 text-[11px] text-[#9FB3C8]">
            <div className="flex justify-between gap-2">
              <span>Batch</span>
              <span className="font-mono-num text-white">
                {activeBatch?.batchRef}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span>Batch Total</span>
              <span className="font-mono-num text-[#14B8A6] font-semibold">
                {formatIndianShort(activeBatchTotal)}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span>Bank Accounts</span>
              <span className="font-mono-num text-white">
                {activeCompany.bankAccounts.length}
              </span>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile Nav Backdrop */}
      {mobileNavOpen && (
        <div
          className="no-print fixed inset-0 z-30 bg-[#102A43]/60 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Main Workspace Viewport */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract (Hidden on Print) */}
        <header className="no-print h-14 bg-white border-b border-[#D9E2EC] px-4 sm:px-6 flex items-center justify-between gap-6 shrink-0 shadow-2xs">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-[#627D98] hover:text-[#102A43] rounded-md hover:bg-[#F4F7FA]"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-[#627D98] min-w-0 truncate">
              <span className="font-medium text-[#243B53] whitespace-nowrap truncate max-w-[220px]">
                {activeCompany.profile.companyName}
              </span>
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-[#102A43] truncate">
                {moduleTitleMap[activeModule]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleExportFullBackup}
              title="Download full JSON backup of all companies, cheques, batches, and audit logs"
              className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA] transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 text-[#176B87]" aria-hidden="true" />
              <span>Export Full Backup (JSON)</span>
            </button>

            <input
              ref={headerBackupInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void handleRestoreBackupFile(file);
                }
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => headerBackupInputRef.current?.click()}
              title="Restore all company data from a saved JSON backup"
              className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA] transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5 text-[#176B87]" aria-hidden="true" />
              <span>Restore Backup (JSON)</span>
            </button>

            {/* Active User Role Toggle (Admin vs Maker) */}
            <div
              className="inline-flex items-center rounded-md border border-[#D9E2EC] bg-[#F4F7FA] p-0.5 text-[11px]"
              role="group"
              aria-label="Session User Role"
            >
              <button
                type="button"
                onClick={() => setCurrentUserRole('Admin')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded font-medium transition-colors ${
                  currentUserRole === 'Admin'
                    ? 'bg-[#102A43] text-white shadow-2xs'
                    : 'text-[#627D98] hover:text-[#102A43]'
                }`}
              >
                <ShieldCheck className={`w-3 h-3 ${currentUserRole === 'Admin' ? 'text-[#14B8A6]' : ''}`} aria-hidden="true" />
                <span>Admin</span>
              </button>
              <button
                type="button"
                onClick={() => setCurrentUserRole('Maker')}
                className={`px-2.5 py-1 rounded font-medium transition-colors ${
                  currentUserRole === 'Maker'
                    ? 'bg-[#102A43] text-white shadow-2xs'
                    : 'text-[#627D98] hover:text-[#102A43]'
                }`}
              >
                Maker
              </button>
            </div>

            {activeModule !== 'entry' ? (
              <button
                type="button"
                onClick={() => {
                  setEditingCheque(null);
                  setActiveModule('entry');
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488] transition-colors whitespace-nowrap shrink-0 shadow-2xs"
              >
                <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Log Cheque</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveModule('memo')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488] transition-colors whitespace-nowrap shrink-0 shadow-2xs"
              >
                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Print Deposit Memo</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Content Canvas */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1600px] w-full mx-auto print:p-0 print:max-w-none">
          {backupNotice && (
            <div
              role="status"
              className={`no-print mb-5 px-4 py-3 rounded-lg border text-xs flex items-center justify-between gap-3 ${
                backupNotice.type === 'success'
                  ? 'bg-[#16A34A]/10 border-[#16A34A]/30 text-[#102A43]'
                  : 'bg-[#DC2626]/10 border-[#DC2626]/30 text-[#DC2626]'
              }`}
            >
              <div className="flex items-center gap-2">
                {backupNotice.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#DC2626] shrink-0" />
                )}
                <span>{backupNotice.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setBackupNotice(null)}
                className="p-1 opacity-70 hover:opacity-100"
                aria-label="Dismiss backup notice"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {activeModule === 'dashboard' && (
            <DashboardView
              key={activeCompany.id}
              batches={activeCompany.batches}
              activeBatchId={activeCompany.activeBatchId}
              bankAccounts={activeCompany.bankAccounts}
              cheques={activeCompany.cheques}
              corporateCheckerPassword={
                activeCompany.profile.checkerPassword || 'TREASURY2026'
              }
              maxPresentationsAllowed={
                activeCompany.profile.maxPresentationsAllowed ?? 2
              }
              reconciledStatements={activeCompany.reconciledStatements || []}
              onSelectBatch={handleSelectBatch}
              onCreateBatch={handleCreateBatch}
              onUpdateBatch={handleUpdateBatch}
              onLockBatch={handleLockBatch}
              onUnlockBatch={handleUnlockBatch}
              onUpdateChequeStatus={handleUpdateChequeStatus}
              onDeleteCheque={handleDeleteCheque}
              onEditCheque={handleEditCheque}
              onNavigateRapidEntry={() => {
                setEditingCheque(null);
                setActiveModule('entry');
              }}
              onNavigatePrintMemo={() => setActiveModule('memo')}
              onNavigateReturnAck={(scope) => {
                setReturnAckScope(scope);
                setActiveModule('return-ack');
              }}
              onNavigateLetters={() => setActiveModule('letters')}
              onNavigateDayBook={() => setActiveModule('day-book')}
              onReconcileReturnedCheques={handleReconcileReturnedCheques}
              customers={activeCompany.customers || []}
              dayBookEntries={activeCompany.dayBookEntries || []}
              onQuickAddBankAccount={handleAddBankAccount}
              onExecuteRecoveryAction={(chequeId, submission) =>
                handleExecuteRecoveryAction(
                  activeCompany.id,
                  chequeId,
                  submission
                )
              }
              documents={activeCompany.documents || []}
              onOpenCustomerDocuments={({ customerKey, linkChequeId }) => {
                setCustomerNavSelection({
                  customerKey,
                  tab: 'documents',
                  linkChequeId,
                });
                setActiveModule('customers');
              }}
              auditLogs={(state.auditLogs || []).filter(
                (l) => l.companyId === activeCompany.id
              )}
              chequeSchedules={activeCompany.chequeSchedules || []}
              bankHolidays={activeCompany.bankHolidays || []}
              onDeferScheduledCheque={handleDeferScheduledCheque}
              onHoldScheduledCheque={handleHoldScheduledCheque}
              onNavigateSchedules={() => setActiveModule('schedules')}
            />
          )}

          {activeModule === 'day-book' && (
            <DayBookView
              key={activeCompany.id}
              companyName={activeCompany.profile.companyName}
              bankAccounts={activeCompany.bankAccounts}
              cheques={activeCompany.cheques}
              batches={activeCompany.batches}
              customers={activeCompany.customers || []}
              dayBookEntries={activeCompany.dayBookEntries || []}
              reconciledStatements={activeCompany.reconciledStatements || []}
              onAddManualEntry={handleAddManualDayBookEntry}
              onDeleteEntry={handleDeleteDayBookEntry}
              onUpdateBankAccount={handleUpdateBankAccount}
              onQuickAddBankAccount={handleAddBankAccount}
              onConfirmReconcile={handleReconcileReturnedCheques}
            />
          )}

          {activeModule === 'eod-report' && (
            <EodReportView
              key={activeCompany.id}
              company={activeCompany}
              currentUserRole={currentUserRole}
              currentActorName={currentActorName}
              auditLogs={state.auditLogs || []}
              onQuickCollectMemo={(companyId, cheque) =>
                handleMarkOverdueChequeCollected(companyId, cheque.id)
              }
              onOpenRecoveryModal={(companyId, cheque) =>
                setEodRecoveryTarget({ companyId, cheque })
              }
              onCloseAndLockEod={handleCloseAndLockEod}
              onLogPdfExport={handleLogPdfExport}
            />
          )}

          {activeModule === 'schedules' && (
            <CustomerScheduleView
              key={activeCompany.id}
              company={activeCompany}
              schedules={activeCompany.chequeSchedules || []}
              bankAccounts={activeCompany.bankAccounts}
              customers={activeCompany.customers || []}
              cheques={activeCompany.cheques}
              dayBookEntries={activeCompany.dayBookEntries || []}
              batches={activeCompany.batches}
              holidays={activeCompany.bankHolidays || []}
              onSaveSchedule={handleSaveSchedule}
              onDeleteSchedule={handleDeleteSchedule}
              onOpenBankHolidays={() => setShowBankHolidayDrawer(true)}
              onDeferScheduledCheque={handleDeferScheduledCheque}
              onHoldScheduledCheque={handleHoldScheduledCheque}
              onReleaseScheduledHold={handleReleaseScheduledHold}
              onSettleHoldNetBanking={handleSettleOnHoldScheduledCheque}
              onLogPdfExport={handleLogPdfExport}
            />
          )}

          {activeModule === 'customers' && (
            <CustomersView
              key={activeCompany.id}
              company={activeCompany}
              auditLogs={state.auditLogs || []}
              currentUserRole={currentUserRole}
              currentActorName={currentActorName}
              initialSelection={customerNavSelection}
              onClearInitialSelection={() => setCustomerNavSelection(null)}
              onSaveCustomerProfile={(profile) =>
                handleSaveCustomerProfile(activeCompany.id, profile)
              }
              onClearFirstDueFlag={(customerKey) =>
                handleClearCustomerFirstDueFlag(activeCompany.id, customerKey)
              }
              onUploadDocuments={(docs) =>
                handleUploadCustomerDocuments(activeCompany.id, docs)
              }
              onDeleteDocument={(doc) =>
                handleDeleteCustomerDocument(activeCompany.id, doc)
              }
              onRecordDocumentShare={(params) =>
                handleRecordDocumentShare(activeCompany.id, params)
              }
              onLogPdfExport={handleLogPdfExport}
            />
          )}

          {activeModule === 'entry' && (
            <RapidEntryView
              key={activeCompany.id}
              batches={activeCompany.batches}
              activeBatchId={activeCompany.activeBatchId}
              bankAccounts={activeCompany.bankAccounts}
              allCheques={activeCompany.cheques}
              editingCheque={editingCheque}
              auditLogs={(state.auditLogs || []).filter(
                (l) => l.companyId === activeCompany.id
              )}
              onCancelEdit={() => setEditingCheque(null)}
              onSaveCheque={handleSaveCheque}
              onDeleteCheque={handleDeleteCheque}
              onStartEdit={handleEditCheque}
            />
          )}

          {activeModule === 'memo' && (
            <PrintMemoView
              key={activeCompany.id}
              profile={activeCompany.profile}
              bankAccounts={activeCompany.bankAccounts}
              batches={activeCompany.batches}
              activeBatchId={activeCompany.activeBatchId}
              cheques={activeCompany.cheques}
              onLogPdfExport={handleLogPdfExport}
            />
          )}

          {activeModule === 'return-ack' && (
            <ReturnAckView
              key={`${activeCompany.id}-${returnAckScope}`}
              profile={activeCompany.profile}
              bankAccounts={activeCompany.bankAccounts}
              batches={activeCompany.batches}
              activeBatchId={activeCompany.activeBatchId}
              cheques={activeCompany.cheques}
              initialScope={returnAckScope}
              onUpdateReturnReason={handleUpdateReturnReason}
              onLogReturnAck={handleLogReturnAck}
              onBackToDashboard={() => setActiveModule('dashboard')}
            />
          )}

          {activeModule === 'letters' && (
            <LettersCertificatesView
              key={activeCompany.id}
              profile={activeCompany.profile}
              bankAccounts={activeCompany.bankAccounts}
              customers={activeCompany.customers || []}
              cheques={activeCompany.cheques}
              onLogLetterGenerated={handleLogLetterGenerated}
            />
          )}

          {activeModule === 'return-analytics' && (
            <ReturnAnalyticsView
              key={activeCompany.id}
              companies={state.companies}
              activeCompany={activeCompany}
              auditLogs={state.auditLogs || []}
              checklistFocusTarget={checklistFocusTarget}
              onClearChecklistFocusTarget={() => setChecklistFocusTarget(null)}
              onUpdateChequeRecovery={handleUpdateChequeRecovery}
              onExecuteRecoveryAction={handleExecuteRecoveryAction}
              onNavigateReturnAck={() => {
                setReturnAckScope('all');
                setActiveModule('return-ack');
              }}
              onLogPdfExport={handleLogPdfExport}
            />
          )}

          {activeModule === 'audit-log' && (
            <SystemAuditLogView
              companies={state.companies}
              auditLogs={state.auditLogs || []}
            />
          )}

          {activeModule === 'settings' && (
            <SettingsView
              key={activeCompany.id}
              companies={state.companies}
              activeCompanyId={activeCompany.id}
              profile={activeCompany.profile}
              bankAccounts={activeCompany.bankAccounts}
              onSwitchCompany={handleSwitchCompany}
              onOpenAddCompany={() => setShowAddCompanyModal(true)}
              onDeleteCompany={handleDeleteCompany}
              onSaveProfile={handleSaveProfile}
              onAddBankAccount={handleAddBankAccount}
              onUpdateBankAccount={handleUpdateBankAccount}
              onDeleteBankAccount={handleDeleteBankAccount}
              onResetDemoData={handleResetDemoData}
              auditLogsCount={(state.auditLogs || []).length}
              onExportFullBackup={handleExportFullBackup}
              onRestoreBackupFile={handleRestoreBackupFile}
              bankHolidaysCount={(activeCompany.bankHolidays || []).length}
              onOpenBankHolidays={() => setShowBankHolidayDrawer(true)}
            />
          )}
        </main>
      </div>

      <BankHolidayDrawer
        isOpen={showBankHolidayDrawer}
        onClose={() => setShowBankHolidayDrawer(false)}
        holidays={activeCompany.bankHolidays || []}
        schedules={activeCompany.chequeSchedules || []}
        onAddHoliday={handleAddBankHoliday}
        onDeleteHoliday={handleDeleteBankHoliday}
        onRestoreDefaults={handleRestoreDefaultHolidays}
      />

      {showAddCompanyModal && (
        <AddCompanyModal
          onCreateCompany={handleCreateCompany}
          onClose={() => setShowAddCompanyModal(false)}
        />
      )}

      {eodRecoveryTarget && (
        <RecoveryActionModal
          cheque={eodRecoveryTarget.cheque}
          batches={activeCompany.batches}
          bankAccounts={activeCompany.bankAccounts}
          activeBatchId={activeCompany.activeBatchId}
          maxPresentationsAllowed={
            activeCompany.profile.maxPresentationsAllowed ?? 2
          }
          existingCheques={activeCompany.cheques}
          existingDayBookEntries={activeCompany.dayBookEntries || []}
          onClose={() => setEodRecoveryTarget(null)}
          onSubmit={(submission: RecoveryActionSubmission) => {
            handleExecuteRecoveryAction(
              eodRecoveryTarget.companyId,
              eodRecoveryTarget.cheque.id,
              submission
            );
            setEodRecoveryTarget(null);
          }}
        />
      )}

      {deepLinkDoc && (
        <DocumentPreviewModal
          documentItem={deepLinkDoc}
          onClose={() => setDeepLinkDoc(null)}
        />
      )}

      {pendingRestore && (
        <div
          className="no-print fixed inset-0 z-50 bg-[#102A43]/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restore-backup-title"
        >
          <div className="bg-white border border-[#D9E2EC] rounded-lg max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <div className="w-8 h-8 rounded-md bg-[#F59E0B]/10 border border-[#F59E0B]/35 text-[#B45309] flex items-center justify-center shrink-0">
                  <Upload className="w-4 h-4 text-[#F59E0B]" aria-hidden="true" />
                </div>
                <div>
                  <h3
                    id="restore-backup-title"
                    className="text-sm font-semibold text-[#102A43]"
                  >
                    Confirm Full Backup Restore
                  </h3>
                  <p className="text-xs text-[#627D98] mt-0.5">
                    Review the backup summary before replacing current workspace data.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingRestore(null)}
                className="p-1 text-[#627D98] hover:text-[#102A43]"
                aria-label="Close restore confirmation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[#F4F7FA] border border-[#D9E2EC] rounded-md p-3.5 text-xs space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-[#627D98]">Backup File:</span>
                <strong className="font-mono-num text-[#102A43] truncate max-w-[230px]">
                  {pendingRestore.fileName}
                </strong>
              </div>
              {pendingRestore.exportedAt && (
                <div className="flex justify-between gap-2">
                  <span className="text-[#627D98]">Exported At:</span>
                  <strong className="font-mono-num text-[#102A43]">
                    {new Date(pendingRestore.exportedAt).toLocaleString('en-IN')}
                  </strong>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-[#627D98]">Companies:</span>
                <strong className="font-mono-num text-[#102A43]">
                  {pendingRestore.companyCount}
                </strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#627D98]">Clearing Batches:</span>
                <strong className="font-mono-num text-[#102A43]">
                  {pendingRestore.batchCount}
                </strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#627D98]">Cheque Entries:</span>
                <strong className="font-mono-num text-[#102A43]">
                  {pendingRestore.chequeCount}
                </strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#627D98]">Day Book Entries:</span>
                <strong className="font-mono-num text-[#102A43]">
                  {pendingRestore.dayBookCount}
                </strong>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingRestore(null)}
                className="px-4 py-2 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRestoreBackup}
                className="px-4 py-2 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded-md hover:bg-[#0D9488]"
              >
                Restore Backup Now
              </button>
            </div>
          </div>
        </div>
      )}

      {overdueEvaluation.dueAlertItems.length > 0 && (
        <OverdueReturnedChequeModal
          items={overdueEvaluation.dueAlertItems}
          showCompanyBadge={state.companies.length > 1}
          onMarkCollected={handleMarkOverdueChequeCollected}
          onSnoozeTenMinutes={() =>
            snoozeDueOverdueAlerts(overdueEvaluation.dueAlertItems)
          }
          onViewInFieldChecklist={handleViewOverdueInChecklist}
        />
      )}
    </div>
  );
}

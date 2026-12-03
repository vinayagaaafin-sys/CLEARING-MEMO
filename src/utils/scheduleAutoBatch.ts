import {
  BankHoliday,
  ChequeEntry,
  ClearingBatch,
  CompanyWorkspace,
  CustomerChequeSchedule,
  ScheduledChequeItem,
  ScheduledChequeStatus,
  SystemAuditLogEntry,
} from '../types/treasury';
import {
  daysDiffIso,
  resolveEffectiveWorkingDate,
} from './bankHolidays';
import {
  formatIndianDate,
  formatINR,
  generateBatchRef,
} from './indianCurrency';

export interface AutoBatchActorContext {
  now: string;
  actor: string;
}

function nextBatchSequence(
  companyId: string,
  batches: ClearingBatch[]
): number {
  let maxParsed = 0;
  for (const b of batches) {
    const match = b.batchRef?.match(/\/(\d{4,})$/);
    if (match) {
      const n = parseInt(match[1], 10);
      if (Number.isFinite(n) && n > maxParsed) {
        maxParsed = n;
      }
    }
  }
  const baseCount =
    batches.length + (companyId === 'comp-bharat-precision' ? 42 : 1);
  return Math.max(baseCount, maxParsed + 1);
}

function resolveScheduleBankId(
  comp: CompanyWorkspace,
  scheduleBankId?: string
): string {
  if (
    scheduleBankId &&
    comp.bankAccounts.some((b) => b.id === scheduleBankId)
  ) {
    return scheduleBankId;
  }
  return (
    comp.bankAccounts.find((b) => b.isDefault)?.id ||
    comp.bankAccounts[0]?.id ||
    ''
  );
}

function getOrCreateUnlockedDraftBatch(params: {
  company: CompanyWorkspace;
  workingBatches: ClearingBatch[];
  depositDate: string;
  bankAccountId: string;
  now: string;
  actor: string;
  reasonLabel: string;
  logs: SystemAuditLogEntry[];
}): { batch: ClearingBatch; workingBatches: ClearingBatch[]; created: boolean } {
  const {
    company,
    workingBatches,
    depositDate,
    bankAccountId,
    now,
    actor,
    reasonLabel,
    logs,
  } = params;

  const existing = workingBatches.find(
    (b) =>
      !b.isLocked &&
      (b.status || 'Draft') === 'Draft' &&
      b.depositDate === depositDate &&
      (b.companyBankAccountId || '') === (bankAccountId || '')
  );

  if (existing) {
    return { batch: existing, workingBatches, created: false };
  }

  const seq = nextBatchSequence(company.id, workingBatches);
  const createdBatch: ClearingBatch = {
    id: `batch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    batchRef: generateBatchRef(depositDate, seq),
    depositDate,
    companyBankAccountId: bankAccountId,
    makerName: company.profile.defaultMaker,
    checkerName: company.profile.defaultChecker,
    status: 'Draft',
    isLocked: false,
  };

  const bankObj = company.bankAccounts.find((b) => b.id === bankAccountId);
  logs.push({
    id: `syslog-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: now,
    companyId: company.id,
    companyName: company.profile.companyName,
    batchId: createdBatch.id,
    batchRef: createdBatch.batchRef,
    actionType: 'BATCH_CREATED',
    actor,
    description: `Auto-created Draft clearing batch ${createdBatch.batchRef} (${
      bankObj ? bankObj.bankName : 'Primary Bank'
    }) for ${formatIndianDate(depositDate)} (${reasonLabel}).`,
    newValue: 'Draft',
  });

  return {
    batch: createdBatch,
    workingBatches: [createdBatch, ...workingBatches],
    created: true,
  };
}

function pruneEmptyTouchedDraftBatches(params: {
  batches: ClearingBatch[];
  cheques: ChequeEntry[];
  touchedBatchIds: Set<string>;
  activeBatchId: string;
}): { batches: ClearingBatch[]; activeBatchId: string } {
  const { batches, cheques, touchedBatchIds, activeBatchId } = params;
  if (touchedBatchIds.size === 0 || batches.length <= 1) {
    return { batches, activeBatchId };
  }

  const countByBatch = new Map<string, number>();
  for (const chq of cheques) {
    countByBatch.set(chq.batchId, (countByBatch.get(chq.batchId) || 0) + 1);
  }

  let nextBatches = [...batches];
  for (const batchId of touchedBatchIds) {
    if (nextBatches.length <= 1) break;
    const b = nextBatches.find((item) => item.id === batchId);
    if (!b) continue;
    const isEmpty = (countByBatch.get(b.id) || 0) === 0;
    const isDraftUnlocked = !b.isLocked && (b.status || 'Draft') === 'Draft';
    if (isEmpty && isDraftUnlocked) {
      nextBatches = nextBatches.filter((item) => item.id !== b.id);
    }
  }

  const activeStillExists = nextBatches.some((b) => b.id === activeBatchId);
  return {
    batches: nextBatches,
    activeBatchId: activeStillExists
      ? activeBatchId
      : nextBatches[0]?.id || '',
  };
}

function buildScheduledChequeEntry(params: {
  batchId: string;
  bankAccountId: string;
  schedule: CustomerChequeSchedule;
  item: ScheduledChequeItem;
  installmentNumber: number;
  now: string;
}): ChequeEntry {
  const { batchId, bankAccountId, schedule, item, installmentNumber, now } =
    params;
  return {
    id:
      item.clearingChequeId ||
      `chq-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    batchId,
    companyBankAccountId: bankAccountId,
    chequeDate: item.originalDate,
    chequeNumber: item.chequeNumber,
    micrCode: schedule.micrCode || '',
    draweeBank: schedule.draweeBank,
    draweeBranch: schedule.draweeBranch,
    clearingType:
      item.amount >= 200000 ? 'High-Value Clearing' : 'Local CTS Clearing',
    partyName: schedule.customerName,
    customerCode: schedule.customerCode || '',
    invoiceRef: schedule.loanRefNo,
    amount: item.amount,
    status: 'Draft',
    presentationCount: 1,
    scheduleId: schedule.id,
    scheduleItemId: item.id,
    installmentNumber,
    remarks:
      schedule.notes ||
      (item.shiftReason
        ? `Scheduled PDC (${item.shiftReason})`
        : 'Auto-Assigned Scheduled PDC'),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Auto-assigns all Scheduled items in a CustomerChequeSchedule into
 * holiday-adjusted (companyBankAccountId, effectiveDate) Draft Clearing Batches,
 * and keeps any unlocked Draft cheques synchronized when editing a schedule.
 */
export function syncSingleScheduleToDraftBatches(params: {
  company: CompanyWorkspace;
  schedule: CustomerChequeSchedule;
  holidays: BankHoliday[];
  now: string;
  actor: string;
  reasonLabel?: string;
}): {
  schedule: CustomerChequeSchedule;
  batches: ClearingBatch[];
  cheques: ChequeEntry[];
  activeBatchId: string;
  logs: SystemAuditLogEntry[];
  assignedCount: number;
  assignedAmount: number;
} {
  const {
    company,
    schedule,
    holidays,
    now,
    actor,
    reasonLabel = 'PDC Schedule Auto-Assign',
  } = params;

  const resolvedBankId = resolveScheduleBankId(
    company,
    schedule.companyBankAccountId
  );
  let workingBatches = [...company.batches];
  let workingCheques = [...company.cheques];
  const logs: SystemAuditLogEntry[] = [];
  const touchedBatchIds = new Set<string>();

  const batchById = () => new Map(workingBatches.map((b) => [b.id, b]));
  const chequeById = new Map(workingCheques.map((c) => [c.id, c]));

  const currentItemIds = new Set((schedule.cheques || []).map((i) => i.id));
  // Remove unlocked Draft cheques that belong to rows deleted from this schedule
  const removedDraftIds = new Set<string>();
  for (const chq of workingCheques) {
    if (
      chq.scheduleId === schedule.id &&
      chq.scheduleItemId &&
      !currentItemIds.has(chq.scheduleItemId) &&
      chq.status === 'Draft'
    ) {
      const b = batchById().get(chq.batchId);
      if (!b?.isLocked) {
        removedDraftIds.add(chq.id);
        touchedBatchIds.add(chq.batchId);
      }
    }
  }
  if (removedDraftIds.size > 0) {
    workingCheques = workingCheques.filter((c) => !removedDraftIds.has(c.id));
  }

  let assignedCount = 0;
  let assignedAmount = 0;

  const nextItems: ScheduledChequeItem[] = (schedule.cheques || []).map(
    (item, idx) => {
      const installmentNo = item.dueNumber ?? idx + 1;
      const shouldRecomputeHoliday =
        !item.deferralCount &&
        (item.status === 'Scheduled' || item.status === 'In Clearing');
      const resolvedDate = shouldRecomputeHoliday
        ? resolveEffectiveWorkingDate(
            item.originalDate,
            schedule.holidayAutoShift,
            holidays
          )
        : null;
      const effectiveDate = resolvedDate
        ? resolvedDate.effectiveDate
        : item.effectiveDate || item.originalDate;
      const shiftReason = resolvedDate
        ? resolvedDate.shiftReason || resolvedDate.leaveWarning
        : item.shiftReason;

      // Case 1: New or unbatched Scheduled item -> auto-insert into Draft batch
      if (item.status === 'Scheduled') {
        const resBatch = getOrCreateUnlockedDraftBatch({
          company,
          workingBatches,
          depositDate: effectiveDate,
          bankAccountId: resolvedBankId,
          now,
          actor,
          reasonLabel,
          logs,
        });
        workingBatches = resBatch.workingBatches;

        const existingLinked = item.clearingChequeId
          ? chequeById.get(item.clearingChequeId)
          : undefined;

        const updatedItem: ScheduledChequeItem = {
          ...item,
          dueNumber: installmentNo,
          effectiveDate,
          shiftReason,
          status: 'In Clearing' as ScheduledChequeStatus,
          clearingBatchId: resBatch.batch.id,
          clearingBatchRef: resBatch.batch.batchRef,
          sentToClearingAt: item.sentToClearingAt || now,
        };

        if (existingLinked && !batchById().get(existingLinked.batchId)?.isLocked && existingLinked.status === 'Draft') {
          if (existingLinked.batchId !== resBatch.batch.id) {
            touchedBatchIds.add(existingLinked.batchId);
          }
          const refreshed = buildScheduledChequeEntry({
            batchId: resBatch.batch.id,
            bankAccountId: resolvedBankId,
            schedule,
            item: { ...updatedItem, clearingChequeId: existingLinked.id },
            installmentNumber: installmentNo,
            now,
          });
          workingCheques = workingCheques.map((c) =>
            c.id === existingLinked.id
              ? { ...c, ...refreshed, createdAt: c.createdAt }
              : c
          );
          updatedItem.clearingChequeId = existingLinked.id;
        } else {
          const newEntry = buildScheduledChequeEntry({
            batchId: resBatch.batch.id,
            bankAccountId: resolvedBankId,
            schedule,
            item: { ...updatedItem, clearingChequeId: undefined },
            installmentNumber: installmentNo,
            now,
          });
          workingCheques = [...workingCheques, newEntry];
          updatedItem.clearingChequeId = newEntry.id;
        }

        assignedCount += 1;
        assignedAmount += item.amount;
        return updatedItem;
      }

      // Case 2: Already In Clearing -> sync unlocked Draft cheque if date/bank/details changed
      if (item.status === 'In Clearing' && item.clearingChequeId) {
        const linkedChq = workingCheques.find(
          (c) => c.id === item.clearingChequeId
        );
        const linkedBatch = linkedChq
          ? batchById().get(linkedChq.batchId)
          : undefined;

        if (
          linkedChq &&
          linkedChq.status === 'Draft' &&
          !linkedBatch?.isLocked
        ) {
          const resBatch = getOrCreateUnlockedDraftBatch({
            company,
            workingBatches,
            depositDate: effectiveDate,
            bankAccountId: resolvedBankId,
            now,
            actor,
            reasonLabel,
            logs,
          });
          workingBatches = resBatch.workingBatches;

          if (linkedChq.batchId !== resBatch.batch.id) {
            touchedBatchIds.add(linkedChq.batchId);
          }

          workingCheques = workingCheques.map((c) =>
            c.id !== linkedChq.id
              ? c
              : {
                  ...c,
                  batchId: resBatch.batch.id,
                  companyBankAccountId: resolvedBankId,
                  chequeDate: item.originalDate,
                  chequeNumber: item.chequeNumber,
                  draweeBank: schedule.draweeBank,
                  draweeBranch: schedule.draweeBranch,
                  clearingType:
                    item.amount >= 200000
                      ? 'High-Value Clearing'
                      : 'Local CTS Clearing',
                  partyName: schedule.customerName,
                  customerCode: schedule.customerCode || '',
                  invoiceRef: schedule.loanRefNo,
                  amount: item.amount,
                  installmentNumber: installmentNo,
                  updatedAt: now,
                }
          );

          return {
            ...item,
            dueNumber: installmentNo,
            effectiveDate,
            shiftReason,
            clearingBatchId: resBatch.batch.id,
            clearingBatchRef: resBatch.batch.batchRef,
          };
        }
      }

      return { ...item, dueNumber: installmentNo };
    }
  );

  const pruned = pruneEmptyTouchedDraftBatches({
    batches: workingBatches,
    cheques: workingCheques,
    touchedBatchIds,
    activeBatchId: company.activeBatchId,
  });

  // Preserve activeBatchId unless it's empty (brand new company with no batches before)
  let nextActiveBatchId = pruned.activeBatchId;
  if (!nextActiveBatchId && pruned.batches.length > 0) {
    nextActiveBatchId = pruned.batches[0].id;
  }

  return {
    schedule: {
      ...schedule,
      cheques: nextItems,
      updatedAt: now,
    },
    batches: pruned.batches,
    cheques: workingCheques,
    activeBatchId: nextActiveBatchId,
    logs,
    assignedCount,
    assignedAmount,
  };
}

/**
 * Synchronizes all pending/draft schedules across a company (used when bank
 * holidays change or when normalizing existing unbatched schedules).
 */
export function syncAllSchedulesToDraftBatches(params: {
  company: CompanyWorkspace;
  holidays: BankHoliday[];
  now: string;
  actor: string;
  reasonLabel?: string;
}): {
  batches: ClearingBatch[];
  cheques: ChequeEntry[];
  chequeSchedules: CustomerChequeSchedule[];
  activeBatchId: string;
  logs: SystemAuditLogEntry[];
} {
  let workingComp: CompanyWorkspace = { ...params.company };
  const allLogs: SystemAuditLogEntry[] = [];
  const nextSchedules: CustomerChequeSchedule[] = [];

  for (const sch of workingComp.chequeSchedules || []) {
    const res = syncSingleScheduleToDraftBatches({
      company: workingComp,
      schedule: sch,
      holidays: params.holidays,
      now: params.now,
      actor: params.actor,
      reasonLabel: params.reasonLabel,
    });
    nextSchedules.push(res.schedule);
    workingComp = {
      ...workingComp,
      batches: res.batches,
      cheques: res.cheques,
      activeBatchId: res.activeBatchId,
    };
    allLogs.push(...res.logs);
  }

  return {
    batches: workingComp.batches,
    cheques: workingComp.cheques,
    chequeSchedules: nextSchedules,
    activeBatchId: workingComp.activeBatchId,
    logs: allLogs,
  };
}

/**
 * Defers a scheduled PDC (whether still Scheduled or auto-batched as an
 * unlocked Draft cheque), validating RBI 90-day stale rule and moving its
 * cheque entry from the old date's Draft batch to the new holiday-adjusted
 * date's Draft batch.
 */
export function deferScheduledChequeInCompany(params: {
  company: CompanyWorkspace;
  scheduleId: string;
  scheduledChequeId: string;
  newDate: string;
  reason: string;
  holidays: BankHoliday[];
  now: string;
  actor: string;
}):
  | {
      ok: true;
      batches: ClearingBatch[];
      cheques: ChequeEntry[];
      chequeSchedules: CustomerChequeSchedule[];
      activeBatchId: string;
      logs: SystemAuditLogEntry[];
      oldDate: string;
      effectiveDate: string;
      targetBatchRef: string;
    }
  | { ok: false; error: string } {
  const {
    company,
    scheduleId,
    scheduledChequeId,
    newDate,
    reason,
    holidays,
    now,
    actor,
  } = params;

  const sch = (company.chequeSchedules || []).find((s) => s.id === scheduleId);
  const item = sch?.cheques.find((i) => i.id === scheduledChequeId);
  if (!sch || !item) {
    return { ok: false, error: 'Scheduled cheque item not found.' };
  }

  const linkedChq = item.clearingChequeId
    ? company.cheques.find((c) => c.id === item.clearingChequeId)
    : undefined;
  const linkedBatch = linkedChq
    ? company.batches.find((b) => b.id === linkedChq.batchId)
    : undefined;

  if (item.status !== 'Scheduled' && item.status !== 'In Clearing') {
    return {
      ok: false,
      error: `Cheque #${item.chequeNumber} is in "${item.status}" status and cannot be deferred.`,
    };
  }

  if (linkedBatch?.isLocked) {
    return {
      ok: false,
      error: `Batch ${linkedBatch.batchRef} is Checker-Locked. Unlock the batch first to defer this cheque.`,
    };
  }

  if (linkedChq && linkedChq.status !== 'Draft') {
    return {
      ok: false,
      error: `Cheque #${item.chequeNumber} is already "${linkedChq.status}" and cannot be moved to another date.`,
    };
  }

  const resolved = resolveEffectiveWorkingDate(newDate, true, holidays);
  const ageDays = daysDiffIso(resolved.effectiveDate, item.originalDate);
  if (ageDays > 90) {
    return {
      ok: false,
      error: `RBI 90-day stale cheque limit exceeded (${ageDays} days from ${formatIndianDate(
        item.originalDate
      )}). Collect a replacement cheque or place on Net Banking Hold.`,
    };
  }

  const resolvedBankId = resolveScheduleBankId(
    company,
    sch.companyBankAccountId
  );
  let workingBatches = [...company.batches];
  let workingCheques = [...company.cheques];
  const logs: SystemAuditLogEntry[] = [];
  const touchedBatchIds = new Set<string>();

  const targetRes = getOrCreateUnlockedDraftBatch({
    company,
    workingBatches,
    depositDate: resolved.effectiveDate,
    bankAccountId: resolvedBankId,
    now,
    actor,
    reasonLabel: `Rescheduled PDC #${item.chequeNumber}`,
    logs,
  });
  workingBatches = targetRes.workingBatches;
  const targetBatch = targetRes.batch;

  let nextChequeId = linkedChq?.id;
  if (linkedChq) {
    if (linkedChq.batchId !== targetBatch.id) {
      touchedBatchIds.add(linkedChq.batchId);
    }
    workingCheques = workingCheques.map((c) =>
      c.id !== linkedChq.id
        ? c
        : {
            ...c,
            batchId: targetBatch.id,
            companyBankAccountId: resolvedBankId,
            remarks: `Deferred to ${formatIndianDate(resolved.effectiveDate)} — ${reason}`,
            updatedAt: now,
          }
    );
  } else {
    const newEntry = buildScheduledChequeEntry({
      batchId: targetBatch.id,
      bankAccountId: resolvedBankId,
      schedule: sch,
      item: {
        ...item,
        effectiveDate: resolved.effectiveDate,
        shiftReason: resolved.shiftReason
          ? `Deferred (${resolved.shiftReason}) — ${reason}`
          : `Deferred — ${reason}`,
      },
      installmentNumber: item.dueNumber ?? 1,
      now,
    });
    nextChequeId = newEntry.id;
    workingCheques = [...workingCheques, newEntry];
  }

  const oldDate = item.effectiveDate;
  const nextSchedules = (company.chequeSchedules || []).map((s) => {
    if (s.id !== scheduleId) return s;
    return {
      ...s,
      updatedAt: now,
      cheques: s.cheques.map((c) => {
        if (c.id !== scheduledChequeId) return c;
        return {
          ...c,
          status: 'In Clearing' as ScheduledChequeStatus,
          effectiveDate: resolved.effectiveDate,
          shiftReason: resolved.shiftReason
            ? `Deferred (${resolved.shiftReason}) — ${reason}`
            : `Deferred — ${reason}`,
          deferredFromDate: oldDate,
          deferralReason: reason,
          deferralCount: (c.deferralCount || 0) + 1,
          deferredAt: now,
          clearingBatchId: targetBatch.id,
          clearingBatchRef: targetBatch.batchRef,
          clearingChequeId: nextChequeId,
          sentToClearingAt: c.sentToClearingAt || now,
        };
      }),
    };
  });

  const pruned = pruneEmptyTouchedDraftBatches({
    batches: workingBatches,
    cheques: workingCheques,
    touchedBatchIds,
    activeBatchId: company.activeBatchId,
  });

  logs.push({
    id: `syslog-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: now,
    companyId: company.id,
    companyName: company.profile.companyName,
    batchId: targetBatch.id,
    batchRef: targetBatch.batchRef,
    chequeId: nextChequeId,
    chequeNumber: item.chequeNumber,
    customerName: sch.customerName,
    actionType: 'PDC_DEFERRED',
    actor,
    description: `Deferred PDC #${item.chequeNumber} (${sch.customerName}) from ${formatIndianDate(
      oldDate
    )} to ${formatIndianDate(resolved.effectiveDate)} and moved to batch ${
      targetBatch.batchRef
    }. Reason: ${reason}.`,
    oldValue: `${oldDate}${linkedBatch ? ` (${linkedBatch.batchRef})` : ''}`,
    newValue: `${resolved.effectiveDate} (${targetBatch.batchRef})`,
  });

  return {
    ok: true,
    batches: pruned.batches,
    cheques: workingCheques,
    chequeSchedules: nextSchedules,
    activeBatchId: pruned.activeBatchId,
    logs,
    oldDate,
    effectiveDate: resolved.effectiveDate,
    targetBatchRef: targetBatch.batchRef,
  };
}

/**
 * Places a Scheduled or unlocked Draft In-Clearing PDC on ON_HOLD_NETBANKING,
 * immediately removing its ChequeEntry from the Draft batch and recalculating totals.
 */
export function holdScheduledChequeInCompany(params: {
  company: CompanyWorkspace;
  scheduleId: string;
  scheduledChequeId: string;
  expectedPaymentDate?: string;
  reason: string;
  now: string;
  actor: string;
}):
  | {
      ok: true;
      batches: ClearingBatch[];
      cheques: ChequeEntry[];
      chequeSchedules: CustomerChequeSchedule[];
      activeBatchId: string;
      logs: SystemAuditLogEntry[];
      removedFromBatchRef?: string;
    }
  | { ok: false; error: string } {
  const {
    company,
    scheduleId,
    scheduledChequeId,
    expectedPaymentDate,
    reason,
    now,
    actor,
  } = params;

  const sch = (company.chequeSchedules || []).find((s) => s.id === scheduleId);
  const item = sch?.cheques.find((i) => i.id === scheduledChequeId);
  if (!sch || !item) {
    return { ok: false, error: 'Scheduled cheque item not found.' };
  }

  if (item.status !== 'Scheduled' && item.status !== 'In Clearing') {
    return {
      ok: false,
      error: `Cheque #${item.chequeNumber} is in "${item.status}" status and cannot be placed on hold.`,
    };
  }

  const linkedChq = item.clearingChequeId
    ? company.cheques.find((c) => c.id === item.clearingChequeId)
    : undefined;
  const linkedBatch = linkedChq
    ? company.batches.find((b) => b.id === linkedChq.batchId)
    : undefined;

  if (linkedBatch?.isLocked) {
    return {
      ok: false,
      error: `Batch ${linkedBatch.batchRef} is Checker-Locked. Unlock the batch before holding this cheque.`,
    };
  }

  if (linkedChq && linkedChq.status !== 'Draft') {
    return {
      ok: false,
      error: `Cheque #${item.chequeNumber} is already "${linkedChq.status}" and cannot be excluded from batch.`,
    };
  }

  const touchedBatchIds = new Set<string>();
  let workingCheques = company.cheques;
  if (linkedChq) {
    touchedBatchIds.add(linkedChq.batchId);
    workingCheques = workingCheques.filter((c) => c.id !== linkedChq.id);
  }

  const pruned = pruneEmptyTouchedDraftBatches({
    batches: company.batches,
    cheques: workingCheques,
    touchedBatchIds,
    activeBatchId: company.activeBatchId,
  });

  const nextSchedules = (company.chequeSchedules || []).map((s) =>
    s.id !== scheduleId
      ? s
      : {
          ...s,
          updatedAt: now,
          cheques: s.cheques.map((c) =>
            c.id !== scheduledChequeId
              ? c
              : {
                  ...c,
                  status: 'ON_HOLD_NETBANKING' as ScheduledChequeStatus,
                  holdReason: reason,
                  holdExpectedPaymentDate: expectedPaymentDate,
                  holdPlacedAt: now,
                  holdPlacedBy: actor,
                  clearingBatchId: undefined,
                  clearingBatchRef: undefined,
                  clearingChequeId: undefined,
                  sentToClearingAt: undefined,
                }
          ),
        }
  );

  const log: SystemAuditLogEntry = {
    id: `syslog-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: now,
    companyId: company.id,
    companyName: company.profile.companyName,
    batchId: linkedBatch?.id,
    batchRef: linkedBatch?.batchRef,
    chequeNumber: item.chequeNumber,
    customerName: sch.customerName,
    actionType: 'PDC_HOLD_NETBANKING',
    actor,
    description: `Placed PDC #${item.chequeNumber} (${sch.customerName}, ${formatINR(
      item.amount
    )}) on Net Banking Hold${
      linkedBatch ? ` & removed from Draft batch ${linkedBatch.batchRef}` : ''
    }. Reason: ${reason}.`,
    oldValue: linkedBatch ? `${item.status} (${linkedBatch.batchRef})` : item.status,
    newValue: 'ON_HOLD_NETBANKING',
  };

  return {
    ok: true,
    batches: pruned.batches,
    cheques: workingCheques,
    chequeSchedules: nextSchedules,
    activeBatchId: pruned.activeBatchId,
    logs: [log],
    removedFromBatchRef: linkedBatch?.batchRef,
  };
}

/**
 * Removes any unlocked Draft cheques belonging to a deleted schedule and prunes
 * any Draft batches that become empty as a result.
 */
export function deleteScheduleDraftChequesFromCompany(params: {
  company: CompanyWorkspace;
  scheduleId: string;
}): {
  batches: ClearingBatch[];
  cheques: ChequeEntry[];
  chequeSchedules: CustomerChequeSchedule[];
  activeBatchId: string;
} {
  const { company, scheduleId } = params;
  const batchMap = new Map(company.batches.map((b) => [b.id, b]));
  const touchedBatchIds = new Set<string>();
  const removedIds = new Set<string>();

  for (const chq of company.cheques) {
    if (chq.scheduleId === scheduleId && chq.status === 'Draft') {
      const b = batchMap.get(chq.batchId);
      if (!b?.isLocked) {
        removedIds.add(chq.id);
        touchedBatchIds.add(chq.batchId);
      }
    }
  }

  const nextCheques =
    removedIds.size > 0
      ? company.cheques.filter((c) => !removedIds.has(c.id))
      : company.cheques;

  const pruned = pruneEmptyTouchedDraftBatches({
    batches: company.batches,
    cheques: nextCheques,
    touchedBatchIds,
    activeBatchId: company.activeBatchId,
  });

  return {
    batches: pruned.batches,
    cheques: nextCheques,
    chequeSchedules: (company.chequeSchedules || []).filter(
      (s) => s.id !== scheduleId
    ),
    activeBatchId: pruned.activeBatchId,
  };
}


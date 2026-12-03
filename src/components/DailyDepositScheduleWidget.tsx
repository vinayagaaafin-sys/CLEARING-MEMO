import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Landmark,
  Lock,
  PauseCircle,
  Printer,
  Unlock,
} from 'lucide-react';
import {
  ChequeEntry,
  ClearingBatch,
  CompanyBankAccount,
  CustomerChequeSchedule,
} from '../types/treasury';
import { addDaysIso, toIsoDate } from '../utils/bankHolidays';
import {
  formatIndianDate,
  formatIndianShort,
  formatINR,
} from '../utils/indianCurrency';

export type BatchDateFilter = 'today' | 'tomorrow' | 'upcoming' | 'custom';

interface DailyDepositScheduleWidgetProps {
  batches: ClearingBatch[];
  cheques: ChequeEntry[];
  bankAccounts: CompanyBankAccount[];
  schedules?: CustomerChequeSchedule[];
  activeBatchId?: string;
  onSelectBatch: (batchId: string) => void;
  onNavigatePrintMemo?: () => void;
  onNavigateSchedules?: () => void;
}

interface BatchGroupSummary {
  batch: ClearingBatch;
  bankAccount?: CompanyBankAccount;
  chequeCount: number;
  totalAmount: number;
  draftCount: number;
  submittedCount: number;
  clearedCount: number;
  returnedCount: number;
  isAutoScheduled: boolean;
}

export function DailyDepositScheduleWidget({
  batches,
  cheques,
  bankAccounts,
  schedules = [],
  activeBatchId,
  onSelectBatch,
  onNavigatePrintMemo,
  onNavigateSchedules,
}: DailyDepositScheduleWidgetProps) {
  const todayIso = toIsoDate(new Date());
  const tomorrowIso = addDaysIso(todayIso, 1);

  const [filterTab, setFilterTab] = useState<BatchDateFilter>('today');
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);

  const bankById = useMemo(
    () => new Map(bankAccounts.map((b) => [b.id, b])),
    [bankAccounts]
  );

  // Aggregate cheques per batch once in O(N) so 1,000+ cheques render instantaneously
  const batchStatsMap = useMemo(() => {
    const map = new Map<
      string,
      {
        count: number;
        amount: number;
        draftCount: number;
        submittedCount: number;
        clearedCount: number;
        returnedCount: number;
        hasScheduled: boolean;
      }
    >();
    for (const c of cheques) {
      const cur = map.get(c.batchId) || {
        count: 0,
        amount: 0,
        draftCount: 0,
        submittedCount: 0,
        clearedCount: 0,
        returnedCount: 0,
        hasScheduled: false,
      };
      cur.count += 1;
      cur.amount += Number(c.amount) || 0;
      if (c.status === 'Draft') cur.draftCount += 1;
      else if (c.status === 'Submitted to Bank') cur.submittedCount += 1;
      else if (
        c.status === 'Cleared' ||
        c.status === 'Settled / Recovered' ||
        c.status === 'RECEIVED_VIA_NETBANKING'
      ) {
        cur.clearedCount += 1;
      } else if (c.status === 'Returned / Bounced') {
        cur.returnedCount += 1;
      }
      if (c.scheduleId) cur.hasScheduled = true;
      map.set(c.batchId, cur);
    }
    return map;
  }, [cheques]);

  const { onHoldTodayCount, onHoldTotalCount } = useMemo(() => {
    let todayHold = 0;
    let totalHold = 0;
    for (const sch of schedules) {
      for (const item of sch.cheques || []) {
        if (item.status === 'ON_HOLD_NETBANKING') {
          totalHold += 1;
          if (item.effectiveDate === todayIso) {
            todayHold += 1;
          }
        }
      }
    }
    return { onHoldTodayCount: todayHold, onHoldTotalCount: totalHold };
  }, [schedules, todayIso]);

  const counts = useMemo(() => {
    let today = 0;
    let tomorrow = 0;
    let upcoming = 0;
    for (const b of batches) {
      const stats = batchStatsMap.get(b.id);
      if (!stats || stats.count === 0) continue;
      if (b.depositDate === todayIso) today += 1;
      if (b.depositDate === tomorrowIso) tomorrow += 1;
      if (b.depositDate >= todayIso && !b.isLocked) upcoming += 1;
    }
    return { today, tomorrow, upcoming };
  }, [batches, batchStatsMap, todayIso, tomorrowIso]);

  const visibleBatches: BatchGroupSummary[] = useMemo(() => {
    const filtered = batches
      .map((batch): BatchGroupSummary | null => {
        const stats = batchStatsMap.get(batch.id);
        const count = stats?.count || 0;
        const matchesTab =
          filterTab === 'today'
            ? batch.depositDate === todayIso
            : filterTab === 'tomorrow'
            ? batch.depositDate === tomorrowIso
            : filterTab === 'upcoming'
            ? batch.depositDate >= todayIso && !batch.isLocked && count > 0
            : batch.depositDate === selectedDate;

        if (!matchesTab) return null;
        if (count === 0 && batches.length > 1) return null;

        return {
          batch,
          bankAccount: bankById.get(batch.companyBankAccountId),
          chequeCount: count,
          totalAmount: stats?.amount || 0,
          draftCount: stats?.draftCount || 0,
          submittedCount: stats?.submittedCount || 0,
          clearedCount: stats?.clearedCount || 0,
          returnedCount: stats?.returnedCount || 0,
          isAutoScheduled: Boolean(stats?.hasScheduled),
        };
      })
      .filter((x): x is BatchGroupSummary => Boolean(x));

    filtered.sort((a, b) => {
      const dateCmp = a.batch.depositDate.localeCompare(b.batch.depositDate);
      if (dateCmp !== 0) return dateCmp;
      const bankA = a.bankAccount?.bankName || '';
      const bankB = b.bankAccount?.bankName || '';
      return bankA.localeCompare(bankB);
    });

    return filtered;
  }, [
    batches,
    batchStatsMap,
    filterTab,
    selectedDate,
    todayIso,
    tomorrowIso,
    bankById,
  ]);

  const summaryTotals = useMemo(() => {
    let totalCheques = 0;
    let totalAmount = 0;
    for (const g of visibleBatches) {
      totalCheques += g.chequeCount;
      totalAmount += g.totalAmount;
    }
    return {
      batchCount: visibleBatches.length,
      totalCheques,
      totalAmount,
    };
  }, [visibleBatches]);

  return (
    <section
      aria-label="Today's Auto-Ready Bank Batches"
      className="bg-white border border-[#D9E2EC] rounded-lg overflow-hidden shadow-xs"
    >
      <div className="px-5 py-4 border-b border-[#D9E2EC] bg-[#F4F7FA] flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-md bg-[#102A43] border border-[#D4AF37]/50 text-[#14B8A6] flex items-center justify-center shrink-0">
            <CalendarClock className="w-4 h-4" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-[#102A43]">
                Today&apos;s Auto-Ready Bank Batches
              </h2>
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-[#14B8A6]/15 text-[#0F766E] border border-[#14B8A6]/30">
                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                <span>Auto-Batched from PDC Schedules</span>
              </span>
              {onHoldTotalCount > 0 && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-[#F59E0B]/10 text-[#B45309] border border-[#F59E0B]/30 font-mono-num">
                  <PauseCircle className="w-3 h-3" aria-hidden="true" />
                  <span>
                    {onHoldTodayCount > 0
                      ? `${onHoldTodayCount} Held Today (${onHoldTotalCount} Total NB Hold)`
                      : `${onHoldTotalCount} On Net Banking Hold`}
                  </span>
                </span>
              )}
            </div>
            <p className="text-xs text-[#627D98] mt-0.5">
              Scheduled PDCs are auto-inserted into holiday-adjusted Draft batches per Bank Account (
              <strong className="font-mono-num text-[#102A43]">
                {summaryTotals.batchCount}
              </strong>{' '}
              bank batch{summaryTotals.batchCount === 1 ? '' : 'es'} ·{' '}
              <strong className="font-mono-num text-[#102A43]">
                {summaryTotals.totalCheques}
              </strong>{' '}
              cheques ·{' '}
              <strong className="font-mono-num text-[#102A43]">
                {formatINR(summaryTotals.totalAmount)}
              </strong>
              ). Defer or Hold any cheque directly in the ledger below before Lock.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="inline-flex p-0.5 bg-white border border-[#D9E2EC] rounded-md">
            {(
              [
                { id: 'today', label: `Today (${counts.today})` },
                { id: 'tomorrow', label: `Tomorrow (${counts.tomorrow})` },
                { id: 'upcoming', label: `All Open Drafts (${counts.upcoming})` },
              ] as { id: BatchDateFilter; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setFilterTab(tab.id);
                  if (tab.id === 'today') setSelectedDate(todayIso);
                  if (tab.id === 'tomorrow') setSelectedDate(tomorrowIso);
                }}
                className={`px-2.5 py-1.5 text-xs rounded transition-colors whitespace-nowrap shrink-0 ${
                  filterTab === tab.id
                    ? 'bg-[#102A43] text-white font-semibold shadow-2xs'
                    : 'font-medium text-[#627D98] hover:text-[#102A43]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <input
            type="date"
            aria-label="Inspect auto-ready bank batches for deposit date"
            value={selectedDate}
            onChange={(e) => {
              const val = e.target.value;
              setSelectedDate(val);
              if (val === todayIso) setFilterTab('today');
              else if (val === tomorrowIso) setFilterTab('tomorrow');
              else setFilterTab('custom');
            }}
            className="px-2.5 py-1.5 text-xs font-mono-num border border-[#D9E2EC] rounded-md bg-white text-[#243B53] focus:outline-none focus:ring-2 focus:ring-[#14B8A6]/30 focus:border-[#176B87]"
          />

          {onNavigateSchedules && (
            <button
              type="button"
              onClick={onNavigateSchedules}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#243B53] bg-white border border-[#D9E2EC] rounded-md hover:bg-[#F4F7FA] whitespace-nowrap shrink-0 transition-colors"
            >
              <span>Customer PDC Schedules</span>
              <ArrowRight className="w-3.5 h-3.5 text-[#176B87]" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Grouped Bank-Wise Batch Cards */}
      {visibleBatches.length === 0 ? (
        <div className="py-7 px-5 text-center space-y-1.5">
          <p className="text-xs font-medium text-[#243B53]">
            No clearing batches scheduled for{' '}
            {filterTab === 'upcoming'
              ? 'upcoming working dates'
              : formatIndianDate(
                  filterTab === 'tomorrow'
                    ? tomorrowIso
                    : filterTab === 'today'
                    ? todayIso
                    : selectedDate
                )}
            .
          </p>
          <p className="text-[11px] text-[#627D98]">
            Create a Customer PDC Schedule (auto-assigns every installment to its bank Draft batch) or switch to &ldquo;All Open Drafts&rdquo; above.
          </p>
        </div>
      ) : (
        <div className="p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5 bg-white">
          {visibleBatches.map((item) => {
            const { batch, bankAccount } = item;
            const isActive = batch.id === activeBatchId;
            return (
              <div
                key={batch.id}
                className={`rounded-lg border p-4 transition-colors flex flex-col justify-between gap-3 ${
                  isActive
                    ? 'border-[#176B87] bg-[#176B87]/5'
                    : 'border-[#D9E2EC] bg-[#F4F7FA]/50 hover:border-[#176B87]/50'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-7 h-7 rounded bg-[#102A43] text-[#14B8A6] flex items-center justify-center shrink-0">
                        <Landmark className="w-3.5 h-3.5" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#102A43] truncate">
                          {bankAccount
                            ? bankAccount.bankName
                            : 'Primary Clearing Account'}
                        </div>
                        <div className="text-[11px] font-mono-num text-[#627D98] truncate">
                          {bankAccount
                            ? `${bankAccount.accountType} · A/c ${bankAccount.accountNumber}`
                            : 'Default Deposit Account'}
                        </div>
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold rounded border shrink-0 ${
                        batch.isLocked
                          ? 'bg-[#16A34A]/10 text-[#16A34A] border-[#16A34A]/30'
                          : 'bg-white text-[#243B53] border-[#D9E2EC]'
                      }`}
                    >
                      {batch.isLocked ? (
                        <Lock className="w-2.5 h-2.5" aria-hidden="true" />
                      ) : (
                        <Unlock className="w-2.5 h-2.5 text-[#627D98]" aria-hidden="true" />
                      )}
                      <span>{batch.isLocked ? 'Locked' : batch.status || 'Draft'}</span>
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[11px] pt-1 border-t border-[#D9E2EC]/70">
                    <span className="font-mono-num font-semibold text-[#176B87]">
                      {batch.batchRef}
                    </span>
                    <span className="font-mono-num text-[#627D98]">
                      Deposit: {formatIndianDate(batch.depositDate)}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div className="px-2.5 py-2 rounded bg-white border border-[#D9E2EC]">
                      <div className="text-[10px] font-medium text-[#627D98]">
                        Total Cheques
                      </div>
                      <div className="text-sm font-bold font-mono-num text-[#102A43]">
                        {item.chequeCount} Chq{item.chequeCount === 1 ? '' : 's'}
                      </div>
                    </div>
                    <div className="px-2.5 py-2 rounded bg-white border border-[#D9E2EC] text-right">
                      <div className="text-[10px] font-medium text-[#627D98]">
                        Batch Total Value
                      </div>
                      <div
                        title={formatINR(item.totalAmount)}
                        className="text-sm font-bold font-mono-num text-[#102A43]"
                      >
                        {formatIndianShort(item.totalAmount)}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onSelectBatch(batch.id)}
                    className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded transition-colors ${
                      isActive
                        ? 'bg-[#102A43] text-white'
                        : 'bg-white text-[#102A43] border border-[#D9E2EC] hover:bg-[#102A43] hover:text-white'
                    }`}
                  >
                    <span>{isActive ? 'Inspecting Batch' : 'Open Batch'}</span>
                  </button>
                  {onNavigatePrintMemo && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectBatch(batch.id);
                        onNavigatePrintMemo();
                      }}
                      title={`Preview & Print Bank Deposit Memo for ${batch.batchRef}`}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-[#102A43] bg-[#14B8A6] rounded hover:bg-[#0D9488] transition-colors shrink-0"
                    >
                      <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Memo</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

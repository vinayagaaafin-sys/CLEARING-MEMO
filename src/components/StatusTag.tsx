import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileEdit,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { ChequeStatus, DateComplianceFlag } from '../types/treasury';

interface StatusTagProps {
  status: ChequeStatus;
}

export function StatusTag({ status }: StatusTagProps) {
  switch (status) {
    case 'Cleared':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#DCFCE7] text-[#166534] whitespace-nowrap">
          <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Cleared</span>
        </span>
      );
    case 'Settled / Recovered':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#DCFCE7] text-[#166534] whitespace-nowrap">
          <ShieldCheck className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Settled / Recovered</span>
        </span>
      );
    case 'RECEIVED_VIA_NETBANKING':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#DCFCE7] text-[#166534] whitespace-nowrap">
          <ShieldCheck className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Received (Net Banking)</span>
        </span>
      );
    case 'Re-Deposited':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#E0F2FE] text-[#075985] whitespace-nowrap">
          <RefreshCw className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Re-Deposited</span>
        </span>
      );
    case 'Submitted to Bank':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#E0F2FE] text-[#075985] whitespace-nowrap">
          <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Submitted</span>
        </span>
      );
    case 'Returned / Bounced':
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#FEE2E2] text-[#991B1B] whitespace-nowrap">
          <XCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Bounced</span>
        </span>
      );
    case 'Draft':
    default:
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#E0F2FE] text-[#075985] whitespace-nowrap">
          <FileEdit className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Draft</span>
        </span>
      );
  }
}

interface ComplianceIndicatorProps {
  flag: DateComplianceFlag;
  isHighValue?: boolean;
  isDuplicate?: boolean;
}

export function ComplianceIndicator({
  flag,
  isHighValue,
  isDuplicate,
}: ComplianceIndicatorProps) {
  if (flag === 'VALID' && !isHighValue && !isDuplicate) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] leading-tight mt-1">
      {flag === 'PDC' && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold bg-[#FEF3C7] text-[#92400E]">
          <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>PDC Hold</span>
        </span>
      )}
      {flag === 'STALE' && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold bg-[#FEE2E2] text-[#991B1B]">
          <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Stale (&gt;90d)</span>
        </span>
      )}
      {isDuplicate && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold bg-[#FEE2E2] text-[#991B1B]">
          <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>Duplicate Chq</span>
        </span>
      )}
      {isHighValue && (
        <span className="font-medium text-[#64748B]">High-Value (≥₹2L)</span>
      )}
    </div>
  );
}

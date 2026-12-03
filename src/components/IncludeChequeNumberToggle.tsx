import React from 'react';
import { Hash } from 'lucide-react';

interface IncludeChequeNumberToggleProps {
  value: boolean;
  onChange: (includeChequeNumber: boolean) => void;
  compact?: boolean;
  label?: string;
}

export function IncludeChequeNumberToggle({
  value,
  onChange,
  compact = false,
  label = 'Include Cheque Numbers:',
}: IncludeChequeNumberToggleProps) {
  return (
    <div
      className={`inline-flex flex-wrap items-center gap-2 ${
        compact ? 'text-[11px]' : 'text-xs'
      }`}
    >
      <span className="inline-flex items-center gap-1 font-medium text-[#243B53] whitespace-nowrap">
        <Hash className="w-3.5 h-3.5 text-[#176B87]" aria-hidden="true" />
        <span>{label}</span>
      </span>

      <div
        role="radiogroup"
        aria-label={label}
        className="inline-flex p-0.5 bg-[#F4F7FA] border border-[#D9E2EC] rounded-md"
      >
        <button
          type="button"
          role="radio"
          aria-checked={value}
          onClick={() => onChange(true)}
          className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap shrink-0 ${
            compact ? 'text-[11px]' : 'text-xs'
          } ${
            value
              ? 'bg-[#102A43] text-white font-semibold shadow-xs'
              : 'text-[#627D98] hover:text-[#102A43]'
          }`}
        >
          Yes (With CHQ No)
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={!value}
          onClick={() => onChange(false)}
          className={`px-2.5 py-1 rounded font-medium transition-colors whitespace-nowrap shrink-0 ${
            compact ? 'text-[11px]' : 'text-xs'
          } ${
            !value
              ? 'bg-[#102A43] text-white font-semibold shadow-xs'
              : 'text-[#627D98] hover:text-[#102A43]'
          }`}
        >
          No (Without CHQ No)
        </button>
      </div>
    </div>
  );
}

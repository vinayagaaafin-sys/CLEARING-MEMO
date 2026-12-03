import { jsPDF } from 'jspdf';
import {
  CorporateProfile,
  EodBankSnapshot,
  EodClosureRecord,
} from '../types/treasury';
import { formatIndianDate, formatINR } from './indianCurrency';

export type EodTxCategory =
  | 'PASS'
  | 'RETURN'
  | 'BOUNCE_RECOVERY'
  | 'DEPOSITED'
  | 'PENDING';

export interface EodUnifiedTxRow {
  id: string;
  txDate: string;
  txType: EodTxCategory;
  wasDepositedInRange?: boolean;
  isPendingClearing?: boolean;
  customerName: string;
  chequeNumber: string;
  bankAccountId: string;
  bankAccountName: string;
  modeOrUtr: string;
  amount: number;
  penaltyAmount: number;
  statusRemarks: string;
}

export interface EodAlertSummaryItem {
  category:
    | 'FIRST_DUE'
    | 'REPEAT_BOUNCE'
    | 'UNCOLLECTED_MEMO'
    | 'PENDING_CLEARING_3D'
    | 'HOLD_MISSING_UTR';
  title: string;
  customerName: string;
  chequeNumber: string;
  detail: string;
  amount: number;
}

function asciiSafe(text: string): string {
  return (text || '')
    .replace(/₹/g, 'Rs.')
    .replace(/–|—/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function fitText(pdf: jsPDF, text: string, maxWidth: number): string {
  const safe = asciiSafe(text);
  if (!safe) return '';
  if (pdf.getTextWidth(safe) <= maxWidth) return safe;
  let truncated = safe;
  while (truncated.length > 3 && pdf.getTextWidth(`${truncated}...`) > maxWidth) {
    truncated = truncated.slice(0, -1);
  }
  return `${truncated}...`;
}

export function generateEodReportPDF(params: {
  profile: CorporateProfile;
  dateFrom: string;
  dateTo: string;
  activeFilterSummary: string;
  bankSnapshots: EodBankSnapshot[];
  filteredTransactions: EodUnifiedTxRow[];
  filteredTotalAmount: number;
  filteredTotalPenalty: number;
  alerts: EodAlertSummaryItem[];
  closureRecord?: EodClosureRecord;
  includeChequeNumber?: boolean;
}): { filename: string; blobUrl: string } {
  const {
    profile,
    dateFrom,
    dateTo,
    activeFilterSummary,
    bankSnapshots,
    filteredTransactions,
    filteredTotalAmount,
    filteredTotalPenalty,
    alerts,
    closureRecord,
    includeChequeNumber = true,
  } = params;

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const LEFT = 12;
  const RIGHT = 198;
  const WIDTH = RIGHT - LEFT; // 186mm
  const PAGE_BOTTOM = 278;

  let y = 14;
  let pageNo = 1;

  const dateLabel =
    dateFrom === dateTo
      ? formatIndianDate(dateFrom)
      : `${formatIndianDate(dateFrom)} to ${formatIndianDate(dateTo)}`;

  const drawHeader = (isContinuation: boolean) => {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(isContinuation ? 9.5 : 12);
    pdf.setTextColor(16, 42, 67);
    pdf.text(
      asciiSafe(profile.companyName || 'Corporate Treasury'),
      LEFT,
      y
    );

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(98, 125, 152);
    const metaLine = `PAN: ${profile.pan || '—'}  |  EOD Period: ${dateLabel}  |  Page ${pageNo}`;
    pdf.text(asciiSafe(metaLine), LEFT, y + 4.4);

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.setTextColor(23, 107, 135);
    pdf.text(
      asciiSafe('END OF DAY (EOD) CHEQUE REPORT'),
      RIGHT,
      y,
      { align: 'right' }
    );

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7);
    pdf.setTextColor(71, 85, 105);
    pdf.text(
      asciiSafe(
        includeChequeNumber
          ? 'Mode: With Cheque Numbers'
          : 'Mode: Without Cheque Numbers'
      ),
      RIGHT,
      y + 4.4,
      { align: 'right' }
    );

    y += 7;
    pdf.setDrawColor(16, 42, 67);
    pdf.setLineWidth(0.5);
    pdf.line(LEFT, y, RIGHT, y);
    y += 4.5;
  };

  const ensureSpace = (needed: number) => {
    if (y + needed > PAGE_BOTTOM) {
      pdf.addPage('a4', 'portrait');
      pageNo += 1;
      y = 14;
      drawHeader(true);
    }
  };

  drawHeader(false);

  // Filter & Lock Metadata Strip
  pdf.setFillColor(244, 247, 250);
  pdf.setDrawColor(217, 226, 236);
  pdf.setLineWidth(0.25);
  pdf.rect(LEFT, y, WIDTH, 10, 'FD');

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.2);
  pdf.setTextColor(16, 42, 67);
  pdf.text(
    fitText(pdf, `Active Filters: ${activeFilterSummary}`, WIDTH - 6),
    LEFT + 3,
    y + 4.1
  );

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7);
  pdf.setTextColor(71, 85, 105);
  const lockText = closureRecord
    ? `EOD Status: LOCKED by ${closureRecord.closedBy} on ${new Date(
        closureRecord.closedAt
      ).toLocaleString('en-IN')}`
    : 'EOD Status: Open / Pending Admin Sign-Off';
  pdf.text(fitText(pdf, lockText, WIDTH - 6), LEFT + 3, y + 8);
  y += 14;

  // =========================================================================
  // SECTION 1: BANK-ACCOUNT-WISE DAILY CHEQUE SUMMARY
  // =========================================================================
  ensureSpace(22);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(16, 42, 67);
  pdf.text(
    asciiSafe('1. BANK-ACCOUNT-WISE DAILY CHEQUE SUMMARY'),
    LEFT,
    y
  );
  y += 3;

  const bankCols = [
    { key: 'bank', label: 'Bank Account', x: 12, w: 44, align: 'left' as const },
    { key: 'dep', label: 'Deposited', x: 56, w: 28, align: 'right' as const },
    { key: 'pass', label: 'PASS Cleared', x: 84, w: 28, align: 'right' as const },
    { key: 'ret', label: 'RETURN + Chg', x: 112, w: 30, align: 'right' as const },
    { key: 'rec', label: 'Bounce Recovery', x: 142, w: 26, align: 'right' as const },
    { key: 'net', label: 'Net Realization', x: 168, w: 30, align: 'right' as const },
  ];

  const drawBankHeader = () => {
    pdf.setFillColor(16, 42, 67);
    pdf.rect(LEFT, y, WIDTH, 6.5, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(6.5);
    pdf.setTextColor(255, 255, 255);
    for (const c of bankCols) {
      const tx = c.align === 'right' ? c.x + c.w - 1.5 : c.x + 1.5;
      pdf.text(c.label, tx, y + 4.4, { align: c.align });
    }
    y += 6.5;
  };

  drawBankHeader();

  if (bankSnapshots.length === 0) {
    pdf.setDrawColor(217, 226, 236);
    pdf.rect(LEFT, y, WIDTH, 8.5, 'D');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.2);
    pdf.setTextColor(98, 125, 152);
    pdf.text(
      asciiSafe('No cheque-linked bank activity found for the selected filter.'),
      LEFT + WIDTH / 2,
      y + 5.5,
      { align: 'center' }
    );
    y += 8.5;
  } else {
    for (let i = 0; i < bankSnapshots.length; i++) {
      ensureSpace(10);
      if (y === 25.5) {
        drawBankHeader();
      }
      const b = bankSnapshots[i];
      const netRealization =
        b.clearedAmount + b.transferAmount - b.returnChargesAmount;
      const rowH = 9;
      pdf.setFillColor(
        i % 2 === 0 ? 255 : 248,
        i % 2 === 0 ? 255 : 250,
        i % 2 === 0 ? 255 : 252
      );
      pdf.rect(LEFT, y, WIDTH, rowH, 'F');
      pdf.setDrawColor(217, 226, 236);
      pdf.setLineWidth(0.2);
      pdf.line(LEFT, y + rowH, RIGHT, y + rowH);

      const drawCell = (
        colIdx: number,
        line1: string,
        line2?: string,
        color?: [number, number, number],
        bold = false
      ) => {
        const c = bankCols[colIdx];
        pdf.setFont('helvetica', bold ? 'bold' : 'normal');
        pdf.setFontSize(6.6);
        pdf.setTextColor(...(color || [16, 42, 67]));
        const tx = c.align === 'right' ? c.x + c.w - 1.5 : c.x + 1.5;
        pdf.text(fitText(pdf, line1, c.w - 2.5), tx, y + 3.8, {
          align: c.align,
        });
        if (line2) {
          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(5.8);
          pdf.setTextColor(98, 125, 152);
          pdf.text(fitText(pdf, line2, c.w - 2.5), tx, y + 7.2, {
            align: c.align,
          });
        }
      };

      drawCell(0, b.accountName, `A/c ${b.accountNumber}`, [16, 42, 67], true);
      drawCell(1, formatINR(b.depositedAmount, true), `${b.depositedCount} chq`);
      drawCell(
        2,
        formatINR(b.clearedAmount, true),
        `${b.clearedCount} chq`,
        [22, 163, 74],
        true
      );
      drawCell(
        3,
        formatINR(b.returnedAmount, true),
        `${b.returnedCount} · Chg ${formatINR(b.returnChargesAmount, true)}`,
        [220, 38, 38]
      );
      drawCell(
        4,
        formatINR(b.transferAmount, true),
        `${b.transferCount} rec`,
        [23, 107, 135],
        true
      );
      drawCell(
        5,
        formatINR(netRealization, true),
        'Cleared + Rec - Chg',
        netRealization < 0 ? [220, 38, 38] : [16, 42, 67],
        true
      );

      y += rowH;
    }

    if (bankSnapshots.length > 1) {
      ensureSpace(8);
      const totDep = bankSnapshots.reduce((s, r) => s + r.depositedAmount, 0);
      const totClr = bankSnapshots.reduce((s, r) => s + r.clearedAmount, 0);
      const totRet = bankSnapshots.reduce((s, r) => s + r.returnedAmount, 0);
      const totRec = bankSnapshots.reduce((s, r) => s + r.transferAmount, 0);
      const totChg = bankSnapshots.reduce((s, r) => s + r.returnChargesAmount, 0);
      const totNet = totClr + totRec - totChg;

      pdf.setFillColor(244, 247, 250);
      pdf.setDrawColor(16, 42, 67);
      pdf.setLineWidth(0.3);
      pdf.rect(LEFT, y, WIDTH, 7, 'FD');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(6.6);
      pdf.setTextColor(16, 42, 67);
      pdf.text(
        asciiSafe(`TOTAL (${bankSnapshots.length} Accounts)`),
        bankCols[0].x + 1.5,
        y + 4.7
      );
      pdf.text(
        asciiSafe(formatINR(totDep, true)),
        bankCols[1].x + bankCols[1].w - 1.5,
        y + 4.7,
        { align: 'right' }
      );
      pdf.setTextColor(22, 163, 74);
      pdf.text(
        asciiSafe(formatINR(totClr, true)),
        bankCols[2].x + bankCols[2].w - 1.5,
        y + 4.7,
        { align: 'right' }
      );
      pdf.setTextColor(220, 38, 38);
      pdf.text(
        asciiSafe(formatINR(totRet, true)),
        bankCols[3].x + bankCols[3].w - 1.5,
        y + 4.7,
        { align: 'right' }
      );
      pdf.setTextColor(23, 107, 135);
      pdf.text(
        asciiSafe(formatINR(totRec, true)),
        bankCols[4].x + bankCols[4].w - 1.5,
        y + 4.7,
        { align: 'right' }
      );
      pdf.setTextColor(16, 42, 67);
      pdf.text(
        asciiSafe(formatINR(totNet, true)),
        bankCols[5].x + bankCols[5].w - 1.5,
        y + 4.7,
        { align: 'right' }
      );
      y += 7;
    }
  }

  y += 6;

  // =========================================================================
  // SECTION 2: DAILY CHEQUE TRANSACTION REGISTER (FILTERED)
  // =========================================================================
  ensureSpace(24);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(16, 42, 67);
  pdf.text(
    asciiSafe(
      `2. DAILY CHEQUE TRANSACTION REGISTER (${filteredTransactions.length} Matching Records)`
    ),
    LEFT,
    y
  );
  y += 3;

  const txCols = includeChequeNumber
    ? [
        { key: 'date', label: 'Date', x: 12, w: 15, align: 'left' as const },
        { key: 'type', label: 'Type', x: 27, w: 23, align: 'left' as const },
        { key: 'party', label: 'Customer Name', x: 50, w: 29, align: 'left' as const },
        { key: 'chq', label: 'CHQ No', x: 79, w: 14, align: 'left' as const },
        { key: 'bank', label: 'Bank A/c', x: 93, w: 19, align: 'left' as const },
        { key: 'mode', label: 'Mode / UTR Ref', x: 112, w: 25, align: 'left' as const },
        { key: 'amt', label: 'Amount (Rs.)', x: 137, w: 22, align: 'right' as const },
        { key: 'pen', label: 'Penalty', x: 159, w: 15, align: 'right' as const },
        { key: 'status', label: 'Status / Remarks', x: 174, w: 24, align: 'left' as const },
      ]
    : [
        { key: 'date', label: 'Date', x: 12, w: 15, align: 'left' as const },
        { key: 'type', label: 'Type', x: 27, w: 23, align: 'left' as const },
        { key: 'party', label: 'Customer Name', x: 50, w: 37, align: 'left' as const },
        { key: 'bank', label: 'Bank A/c', x: 87, w: 19, align: 'left' as const },
        { key: 'mode', label: 'Mode / UTR Ref', x: 106, w: 28, align: 'left' as const },
        { key: 'amt', label: 'Amount (Rs.)', x: 134, w: 22, align: 'right' as const },
        { key: 'pen', label: 'Penalty', x: 156, w: 15, align: 'right' as const },
        { key: 'status', label: 'Status / Remarks', x: 171, w: 27, align: 'left' as const },
      ];

  const txColByKey = new Map(txCols.map((c) => [c.key, c]));

  const drawTxHeader = () => {
    pdf.setFillColor(16, 42, 67);
    pdf.rect(LEFT, y, WIDTH, 6.5, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(6.5);
    pdf.setTextColor(255, 255, 255);
    for (const c of txCols) {
      const tx = c.align === 'right' ? c.x + c.w - 1.5 : c.x + 1.5;
      pdf.text(c.label, tx, y + 4.4, { align: c.align });
    }
    y += 6.5;
  };

  drawTxHeader();

  if (filteredTransactions.length === 0) {
    pdf.setDrawColor(217, 226, 236);
    pdf.rect(LEFT, y, WIDTH, 9, 'D');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(98, 125, 152);
    pdf.text(
      asciiSafe('No transactions matched the active filter criteria.'),
      LEFT + WIDTH / 2,
      y + 5.8,
      { align: 'center' }
    );
    y += 9;
  } else {
    for (let i = 0; i < filteredTransactions.length; i++) {
      const row = filteredTransactions[i];
      if (y + 7 > PAGE_BOTTOM) {
        pdf.addPage('a4', 'portrait');
        pageNo += 1;
        y = 14;
        drawHeader(true);
        drawTxHeader();
      }

      const rowH = 6.8;
      pdf.setFillColor(
        i % 2 === 0 ? 255 : 248,
        i % 2 === 0 ? 255 : 250,
        i % 2 === 0 ? 255 : 252
      );
      pdf.rect(LEFT, y, WIDTH, rowH, 'F');
      pdf.setDrawColor(217, 226, 236);
      pdf.setLineWidth(0.18);
      pdf.line(LEFT, y + rowH, RIGHT, y + rowH);

      const writeTxCell = (
        key: string,
        val: string,
        color: [number, number, number] = [36, 59, 83],
        bold = false
      ) => {
        const c = txColByKey.get(key);
        if (!c) return;
        pdf.setFont('helvetica', bold ? 'bold' : 'normal');
        pdf.setFontSize(6.4);
        pdf.setTextColor(...color);
        const tx = c.align === 'right' ? c.x + c.w - 1.5 : c.x + 1.5;
        pdf.text(fitText(pdf, val, c.w - 2.2), tx, y + 4.5, { align: c.align });
      };

      const typeColor: [number, number, number] =
        row.txType === 'PASS'
          ? [22, 163, 74]
          : row.txType === 'RETURN'
          ? [220, 38, 38]
          : row.txType === 'BOUNCE_RECOVERY'
          ? [23, 107, 135]
          : row.txType === 'DEPOSITED'
          ? [16, 42, 67]
          : [180, 83, 9];

      const displayType =
        row.txType === 'BOUNCE_RECOVERY' ? 'BOUNCE REC' : row.txType;

      writeTxCell('date', formatIndianDate(row.txDate));
      writeTxCell('type', displayType, typeColor, true);
      writeTxCell('party', row.customerName, [16, 42, 67], true);
      if (includeChequeNumber) {
        writeTxCell('chq', row.chequeNumber || '-', [23, 107, 135], true);
      }
      writeTxCell('bank', row.bankAccountName);
      writeTxCell('mode', row.modeOrUtr);
      writeTxCell('amt', formatINR(row.amount, true), [16, 42, 67], true);
      writeTxCell(
        'pen',
        row.penaltyAmount > 0 ? formatINR(row.penaltyAmount, true) : '-',
        row.penaltyAmount > 0 ? [220, 38, 38] : [98, 125, 152]
      );
      writeTxCell('status', row.statusRemarks);

      y += rowH;
    }

    // Filtered Totals Footer Row
    ensureSpace(8);
    const amtCol = txColByKey.get('amt')!;
    const penCol = txColByKey.get('pen')!;
    pdf.setFillColor(244, 247, 250);
    pdf.setDrawColor(16, 42, 67);
    pdf.setLineWidth(0.35);
    pdf.rect(LEFT, y, WIDTH, 7.5, 'FD');

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.2);
    pdf.setTextColor(16, 42, 67);
    pdf.text(
      asciiSafe(`FILTERED TOTAL (${filteredTransactions.length} Transactions)`),
      LEFT + 2,
      y + 5
    );
    pdf.text(
      asciiSafe(formatINR(filteredTotalAmount, true)),
      amtCol.x + amtCol.w - 1.5,
      y + 5,
      { align: 'right' }
    );
    pdf.setTextColor(
      filteredTotalPenalty > 0 ? 220 : 98,
      filteredTotalPenalty > 0 ? 38 : 125,
      filteredTotalPenalty > 0 ? 38 : 152
    );
    pdf.text(
      asciiSafe(
        filteredTotalPenalty > 0 ? formatINR(filteredTotalPenalty, true) : '-'
      ),
      penCol.x + penCol.w - 1.5,
      y + 5,
      { align: 'right' }
    );
    y += 11;
  }

  // =========================================================================
  // SECTION 3: HIGH-PRIORITY RETURN & PENDING ALERTS
  // =========================================================================
  ensureSpace(20);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(16, 42, 67);
  pdf.text(
    asciiSafe(`3. HIGH-PRIORITY RETURN & PENDING ALERTS (${alerts.length})`),
    LEFT,
    y
  );
  y += 3;

  if (alerts.length === 0) {
    pdf.setFillColor(244, 247, 250);
    pdf.setDrawColor(217, 226, 236);
    pdf.rect(LEFT, y, WIDTH, 8, 'FD');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.2);
    pdf.setTextColor(22, 163, 74);
    pdf.text(
      asciiSafe('Zero high-priority return or pending clearing alerts flagged.'),
      LEFT + 3,
      y + 5.2
    );
    y += 11;
  } else {
    for (let i = 0; i < alerts.length; i++) {
      const a = alerts[i];
      ensureSpace(7);
      pdf.setFillColor(i % 2 === 0 ? 255 : 248, i % 2 === 0 ? 255 : 250, i % 2 === 0 ? 255 : 252);
      pdf.rect(LEFT, y, WIDTH, 6.2, 'F');
      pdf.setDrawColor(217, 226, 236);
      pdf.setLineWidth(0.18);
      pdf.line(LEFT, y + 6.2, RIGHT, y + 6.2);

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(6.5);
      pdf.setTextColor(220, 38, 38);
      pdf.text(fitText(pdf, `[${a.title}]`, 42), LEFT + 1.5, y + 4.2);

      pdf.setTextColor(16, 42, 67);
      const chqPart =
        includeChequeNumber && a.chequeNumber ? ` (#${a.chequeNumber})` : '';
      pdf.text(
        fitText(pdf, `${a.customerName}${chqPart}`, 56),
        LEFT + 44,
        y + 4.2
      );

      pdf.setFont('helvetica', 'normal');
      pdf.setTextColor(71, 85, 105);
      pdf.text(fitText(pdf, a.detail, 58), LEFT + 101, y + 4.2);

      pdf.setFont('helvetica', 'bold');
      pdf.setTextColor(16, 42, 67);
      pdf.text(
        asciiSafe(formatINR(a.amount, true)),
        RIGHT - 1.5,
        y + 4.2,
        { align: 'right' }
      );
      y += 6.2;
    }
    y += 5;
  }

  // =========================================================================
  // SECTION 4: EOD SIGN-OFF & AUTHORIZATION FOOTER
  // =========================================================================
  ensureSpace(22);
  pdf.setDrawColor(203, 213, 225);
  pdf.setLineWidth(0.3);
  pdf.rect(LEFT, y, WIDTH, 18, 'D');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.5);
  pdf.setTextColor(16, 42, 67);
  pdf.text(asciiSafe('4. EOD SIGN-OFF & AUDIT VERIFICATION'), LEFT + 3, y + 5);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7);
  pdf.setTextColor(71, 85, 105);
  if (closureRecord) {
    pdf.text(
      asciiSafe(
        `Closed & Locked By: ${closureRecord.closedBy}   |   Locked At: ${new Date(
          closureRecord.closedAt
        ).toLocaleString('en-IN')}`
      ),
      LEFT + 3,
      y + 10.5
    );
    pdf.text(
      fitText(
        pdf,
        `Remarks: ${closureRecord.remarks || 'Verified and locked at End of Day.'}`,
        WIDTH - 6
      ),
      LEFT + 3,
      y + 15
    );
  } else {
    pdf.text(
      asciiSafe(
        `Maker: ${profile.defaultMaker || 'Treasury Executive'}        |        Checker / Admin Sign-Off: ${profile.defaultChecker || 'Authorised Signatory'} (Pending Lock)`
      ),
      LEFT + 3,
      y + 12
    );
  }

  const safeComp = (profile.companyName || 'Treasury')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 22);
  const chqSuffix = includeChequeNumber ? '' : '_WithoutChqNo';
  const filename = `EOD_Report_${safeComp}_${dateFrom}${
    dateTo !== dateFrom ? `_to_${dateTo}` : ''
  }${chqSuffix}.pdf`;

  const blob = pdf.output('blob');
  const blobUrl = URL.createObjectURL(blob);
  pdf.save(filename);

  return { filename, blobUrl };
}

import { jsPDF } from 'jspdf';
import {
  CompanyBankAccount,
  CompanyWorkspace,
  CustomerChequeSchedule,
} from '../types/treasury';
import { formatIndianDate, formatINR } from './indianCurrency';
import { getFrequencyLabel, round2 } from './loanCalculator';
import { getCompanyMonogram } from './pdfReturnAckGenerator';

function asciiSafe(text: string): string {
  return (text || '')
    .replace(/\u20B9/g, 'Rs. ')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function fitText(pdf: jsPDF, text: string, maxWidth: number): string {
  const safe = asciiSafe(text);
  if (!safe) return '';
  if (pdf.getTextWidth(safe) <= maxWidth) return safe;
  let truncated = safe;
  while (
    truncated.length > 3 &&
    pdf.getTextWidth(`${truncated}...`) > maxWidth
  ) {
    truncated = truncated.slice(0, -1);
  }
  return `${truncated}...`;
}

export interface CustomerSchedulePdfOptions {
  company: CompanyWorkspace;
  schedule: CustomerChequeSchedule;
  selectedPayeeAccount?: CompanyBankAccount | null;
  payeeNameOverride?: string;
  includeChequeNumber?: boolean;
}

export function formatPayeeDisplayName(
  companyName: string,
  account?: CompanyBankAccount | null
): string {
  if (!account) {
    return companyName || 'Corporate Treasury';
  }
  const cleanCompany = companyName?.trim();
  return cleanCompany
    ? `${cleanCompany} - ${account.bankName} (${account.accountNumber})`
    : `${account.bankName} (${account.accountNumber})`;
}

export function generateCustomerSchedulePdf({
  company,
  schedule,
  selectedPayeeAccount,
  payeeNameOverride,
  includeChequeNumber = true,
}: CustomerSchedulePdfOptions): { filename: string; blobUrl: string } {
  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const LEFT = 12;
  const RIGHT = 198;
  const WIDTH = RIGHT - LEFT; // 186mm
  const PAGE_BOTTOM = 274;

  const todayIso = new Date().toISOString().slice(0, 10);
  const profile = company.profile;
  const rows = schedule.cheques || [];

  const totalDueAmt = round2(
    schedule.totalPayable ?? rows.reduce((sum, r) => sum + (r.amount || 0), 0)
  );
  const loanAmt = round2(
    schedule.principalAmount !== undefined && schedule.principalAmount > 0
      ? schedule.principalAmount
      : totalDueAmt
  );

  const payeeName =
    payeeNameOverride?.trim() ||
    formatPayeeDisplayName(profile.companyName, selectedPayeeAccount);

  const cusBankLabel = [schedule.draweeBank, schedule.draweeBranch]
    .filter(Boolean)
    .join(' - ') || '-';

  let y = 14;

  const drawLetterhead = (isContinuation: boolean) => {
    if (isContinuation) {
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(9.5);
      pdf.setTextColor(15, 23, 42);
      pdf.text(
        fitText(
          pdf,
          `CUS SCH (Customer Schedule) - ${schedule.customerName}`,
          135
        ),
        LEFT,
        y
      );
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.8);
      pdf.setTextColor(71, 85, 105);
      pdf.text(
        fitText(
          pdf,
          `Payee: ${payeeName} | Loan Amt: ${formatINR(loanAmt, true)}`,
          WIDTH
        ),
        LEFT,
        y + 4.5
      );
      y += 7;
      pdf.setDrawColor(15, 23, 42);
      pdf.setLineWidth(0.4);
      pdf.line(LEFT, y, RIGHT, y);
      y += 5;
      return;
    }

    // Full Corporate Letterhead on Page 1
    let logoDrawn = false;
    if (profile.logoDataUrl) {
      try {
        const fmt = profile.logoDataUrl.includes('image/png') ? 'PNG' : 'JPEG';
        pdf.addImage(profile.logoDataUrl, fmt, LEFT, y, 13, 13);
        logoDrawn = true;
      } catch {
        logoDrawn = false;
      }
    }
    if (!logoDrawn) {
      pdf.setFillColor(11, 25, 44);
      pdf.rect(LEFT, y, 13, 13, 'F');
      pdf.setTextColor(255, 255, 255);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(9.5);
      pdf.text(getCompanyMonogram(profile.companyName), LEFT + 6.5, y + 8, {
        align: 'center',
      });
    }

    const leftTextX = LEFT + 16;
    const maxLeftW = WIDTH - 64;
    pdf.setTextColor(15, 23, 42);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(11.5);
    const compLines = pdf.splitTextToSize(
      asciiSafe(profile.companyName).toUpperCase(),
      maxLeftW
    );
    pdf.text(compLines, leftTextX, y + 3.8);
    let leftY = y + 3.8 + compLines.length * 4.4;

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.6);
    pdf.setTextColor(71, 85, 105);
    if (profile.registeredAddress) {
      const addrLines = pdf.splitTextToSize(
        asciiSafe(profile.registeredAddress),
        maxLeftW
      );
      pdf.text(addrLines.slice(0, 2), leftTextX, leftY);
      leftY += Math.min(2, addrLines.length) * 3.4;
    }

    const contactParts: string[] = [];
    if (profile.contactPhone) {
      contactParts.push(`Tel: ${asciiSafe(profile.contactPhone)}`);
    }
    if (profile.treasuryEmail) {
      contactParts.push(`Email: ${asciiSafe(profile.treasuryEmail)}`);
    }
    if (profile.pan) contactParts.push(`PAN: ${asciiSafe(profile.pan)}`);
    if (profile.gstin) contactParts.push(`GSTIN: ${asciiSafe(profile.gstin)}`);
    if (contactParts.length > 0) {
      pdf.text(
        fitText(pdf, contactParts.join(' | '), maxLeftW),
        leftTextX,
        leftY
      );
      leftY += 3.5;
    }

    // Right Badge: CUS SCH (CUSTOMER SCHEDULE)
    const badgeW = 56;
    pdf.setFillColor(11, 25, 44);
    pdf.rect(RIGHT - badgeW, y, badgeW, 6.4, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.4);
    pdf.text('CUSTOMER SCHEDULE (CUS SCH)', RIGHT - badgeW / 2, y + 4.4, {
      align: 'center',
    });

    pdf.setTextColor(51, 65, 85);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.6);
    pdf.text(
      `Generated: ${formatIndianDate(todayIso)}`,
      RIGHT,
      y + 10.6,
      { align: 'right' }
    );
    pdf.text(
      fitText(pdf, `Loan Ref: ${schedule.loanRefNo || '-'}`, badgeW + 10),
      RIGHT,
      y + 14.4,
      { align: 'right' }
    );

    y = Math.max(y + 16, leftY + 2);
    pdf.setDrawColor(15, 23, 42);
    pdf.setLineWidth(0.5);
    pdf.line(LEFT, y, RIGHT, y);
    y += 5;
  };

  drawLetterhead(false);

  // 1. HEADER (TOP SECTION): Prominent Cus Name, Loan Amt & Selected Payee Name
  const headerCardTop = y;
  const headerCardH = selectedPayeeAccount ? 35 : 30;
  pdf.setFillColor(248, 250, 252);
  pdf.setDrawColor(148, 163, 184);
  pdf.setLineWidth(0.3);
  pdf.rect(LEFT, headerCardTop, WIDTH, headerCardH, 'FD');

  // Top dark accent strip inside header card for Cus Name & Loan Amt
  pdf.setFillColor(11, 25, 44);
  pdf.rect(LEFT, headerCardTop, WIDTH, 14, 'F');

  // Prominent Cus Name on Left
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7);
  pdf.setTextColor(203, 213, 225);
  pdf.text('CUS NAME (CUSTOMER / PARTY NAME)', LEFT + 3.5, headerCardTop + 4.3);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(11.5);
  pdf.setTextColor(255, 255, 255);
  pdf.text(
    fitText(pdf, schedule.customerName || '-', 118),
    LEFT + 3.5,
    headerCardTop + 10.6
  );

  // Prominent Loan Amt on Right of Header Strip
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7);
  pdf.setTextColor(203, 213, 225);
  pdf.text('LOAN AMT', RIGHT - 3.5, headerCardTop + 4.3, { align: 'right' });

  pdf.setFont('courier', 'bold');
  pdf.setFontSize(11.5);
  pdf.setTextColor(20, 184, 166);
  pdf.text(
    asciiSafe(formatINR(loanAmt, true)),
    RIGHT - 3.5,
    headerCardTop + 10.6,
    { align: 'right' }
  );

  // Header Details Row 1: Payee Name (Chosen from Saved Company Bank Accounts)
  let detailY = headerCardTop + 19.2;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.6);
  pdf.setTextColor(71, 85, 105);
  pdf.text('PAYEE NAME:', LEFT + 3.5, detailY);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(15, 23, 42);
  pdf.text(fitText(pdf, payeeName, WIDTH - 32), LEFT + 26, detailY);

  if (selectedPayeeAccount) {
    detailY += 4.6;
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.4);
    pdf.setTextColor(71, 85, 105);
    const bankDetails = [
      `A/c No: ${selectedPayeeAccount.accountNumber}`,
      `Type: ${selectedPayeeAccount.accountType}`,
      `IFSC: ${selectedPayeeAccount.ifscCode}`,
      selectedPayeeAccount.branchName
        ? `Branch: ${selectedPayeeAccount.branchName}`
        : '',
    ]
      .filter(Boolean)
      .join('  |  ');
    pdf.text(fitText(pdf, bankDetails, WIDTH - 32), LEFT + 26, detailY);
  }

  // Header Details Row 2: Schedule Meta (Loan Ref, Cycle, Total Dues, Cus Code)
  detailY += 5.2;
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.4);
  pdf.setTextColor(51, 65, 85);
  const metaSummary = [
    schedule.customerCode ? `Cus Code: ${schedule.customerCode}` : '',
    schedule.loanRefNo ? `Loan Ref: ${schedule.loanRefNo}` : '',
    schedule.frequency ? `Cycle: ${getFrequencyLabel(schedule.frequency)}` : '',
    `Total Dues: ${rows.length}`,
  ]
    .filter(Boolean)
    .join('   |   ');
  pdf.text(fitText(pdf, metaSummary, WIDTH - 7), LEFT + 3.5, detailY);

  y = headerCardTop + headerCardH + 6;

  // 2. SCHEDULE TABLE (Strictly excluding Cus Name, Loan Amt, and Status columns)
  const cols = includeChequeNumber
    ? [
        { key: 'inst', label: 'Inst #', x: LEFT, w: 14, align: 'center' as const },
        { key: 'date', label: 'Due Date', x: LEFT + 14, w: 36, align: 'left' as const },
        { key: 'chqno', label: 'Cheque No', x: LEFT + 50, w: 28, align: 'left' as const },
        { key: 'bank', label: 'Cus Bank', x: LEFT + 78, w: 76, align: 'left' as const },
        { key: 'amount', label: 'Due Amt (Rs.)', x: LEFT + 154, w: 32, align: 'right' as const },
      ]
    : [
        { key: 'inst', label: 'Inst #', x: LEFT, w: 14, align: 'center' as const },
        { key: 'date', label: 'Due Date', x: LEFT + 14, w: 44, align: 'left' as const },
        { key: 'bank', label: 'Cus Bank', x: LEFT + 58, w: 96, align: 'left' as const },
        { key: 'amount', label: 'Due Amt (Rs.)', x: LEFT + 154, w: 32, align: 'right' as const },
      ];
  const colByKey = new Map(cols.map((c) => [c.key, c]));

  const drawTableHeader = () => {
    const hh = 7.5;
    pdf.setFillColor(241, 245, 249);
    pdf.setDrawColor(148, 163, 184);
    pdf.setLineWidth(0.25);
    pdf.rect(LEFT, y, WIDTH, hh, 'FD');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.4);
    pdf.setTextColor(15, 23, 42);
    for (const c of cols) {
      if (c.x > LEFT) pdf.line(c.x, y, c.x, y + hh);
      if (c.align === 'center') {
        pdf.text(c.label, c.x + c.w / 2, y + 5, { align: 'center' });
      } else if (c.align === 'right') {
        pdf.text(c.label, c.x + c.w - 2, y + 5, { align: 'right' });
      } else {
        pdf.text(c.label, c.x + 2, y + 5);
      }
    }
    y += hh;
  };

  const ensureSpace = (needed: number, redrawHeader = true) => {
    if (y + needed > PAGE_BOTTOM) {
      pdf.addPage('a4', 'portrait');
      y = 14;
      drawLetterhead(true);
      if (redrawHeader) {
        drawTableHeader();
      }
    }
  };

  drawTableHeader();

  if (rows.length === 0) {
    pdf.setDrawColor(203, 213, 225);
    pdf.rect(LEFT, y, WIDTH, 10, 'S');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(100, 116, 139);
    pdf.text('No scheduled dues found for this customer schedule.', LEFT + 4, y + 6.3);
    y += 10;
  } else {
    const instCol = colByKey.get('inst')!;
    const dateCol = colByKey.get('date')!;
    const chqNoCol = colByKey.get('chqno');
    const bankCol = colByKey.get('bank')!;
    const amountCol = colByKey.get('amount')!;

    rows.forEach((item, idx) => {
      const rowH = 7.4;
      ensureSpace(rowH, true);

      if (idx % 2 === 1) {
        pdf.setFillColor(248, 250, 252);
        pdf.rect(LEFT, y, WIDTH, rowH, 'FD');
      } else {
        pdf.setDrawColor(203, 213, 225);
        pdf.rect(LEFT, y, WIDTH, rowH, 'S');
      }
      pdf.setDrawColor(203, 213, 225);
      for (const c of cols) {
        if (c.x > LEFT) pdf.line(c.x, y, c.x, y + rowH);
      }

      // Inst #
      pdf.setFont('courier', 'normal');
      pdf.setFontSize(7.4);
      pdf.setTextColor(71, 85, 105);
      pdf.text(String(item.dueNumber ?? idx + 1), instCol.x + instCol.w / 2, y + 5, {
        align: 'center',
      });

      // Due Date
      pdf.setFont('courier', 'bold');
      pdf.setTextColor(15, 23, 42);
      pdf.text(
        formatIndianDate(item.effectiveDate || item.originalDate),
        dateCol.x + 2,
        y + 5
      );

      // Cheque No (when enabled)
      if (chqNoCol) {
        pdf.setFont('courier', 'bold');
        pdf.setTextColor(23, 107, 135);
        pdf.text(fitText(pdf, item.chequeNumber || '-', chqNoCol.w - 4), chqNoCol.x + 2, y + 5);
      }

      // Cus Bank (Drawee Bank / Branch)
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.3);
      pdf.setTextColor(36, 59, 83);
      pdf.text(fitText(pdf, cusBankLabel, bankCol.w - 4), bankCol.x + 2, y + 5);

      // Due Amt
      pdf.setFont('courier', 'bold');
      pdf.setFontSize(7.6);
      pdf.setTextColor(15, 23, 42);
      pdf.text(formatINR(item.amount, false), amountCol.x + amountCol.w - 2, y + 5, {
        align: 'right',
      });

      y += rowH;
    });
  }

  // 3. FOOTER (BOTTOM SECTION): Total Loan Amt clearly below the table
  y += 4;
  ensureSpace(20, false);

  const footerBoxH = Math.abs(totalDueAmt - loanAmt) > 0.05 ? 16 : 12;
  pdf.setFillColor(11, 25, 44);
  pdf.setDrawColor(11, 25, 44);
  pdf.rect(LEFT, y, WIDTH, footerBoxH, 'FD');

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(255, 255, 255);
  pdf.text('TOTAL LOAN AMT:', LEFT + 4, y + 7.5);

  pdf.setFont('courier', 'bold');
  pdf.setFontSize(10.5);
  pdf.setTextColor(20, 184, 166);
  pdf.text(asciiSafe(formatINR(loanAmt, true)), RIGHT - 4, y + 7.6, {
    align: 'right',
  });

  if (Math.abs(totalDueAmt - loanAmt) > 0.05) {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.4);
    pdf.setTextColor(203, 213, 225);
    pdf.text(
      asciiSafe(
        `Total Scheduled Dues (${rows.length} Installments): ${formatINR(totalDueAmt, true)}`
      ),
      RIGHT - 4,
      y + 13.2,
      { align: 'right' }
    );
  }

  y += footerBoxH + 6;

  if (schedule.notes) {
    ensureSpace(10, false);
    pdf.setFont('helvetica', 'italic');
    pdf.setFontSize(7.4);
    pdf.setTextColor(71, 85, 105);
    pdf.text(
      fitText(pdf, `Notes: ${schedule.notes}`, WIDTH),
      LEFT,
      y
    );
  }

  // Page footer on every page
  const totalPages = pdf.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    pdf.setPage(p);
    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.25);
    pdf.line(LEFT, 283, RIGHT, 283);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7);
    pdf.setTextColor(100, 116, 139);
    pdf.text(
      fitText(
        pdf,
        `${profile.companyName} | CUS SCH: ${schedule.customerName} | Payee: ${payeeName}`,
        145
      ),
      LEFT,
      287.5
    );
    pdf.text(`Page ${p} of ${totalPages}`, RIGHT, 287.5, { align: 'right' });
  }

  const cleanCusName = asciiSafe(schedule.customerName || 'Customer')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  const chqSuffix = includeChequeNumber ? '' : '_WithoutChqNo';
  const filename = `CUS_SCH_${cleanCusName || 'Schedule'}_${todayIso}${chqSuffix}.pdf`;
  const blob = pdf.output('blob');
  const blobUrl = URL.createObjectURL(blob);
  pdf.save(filename);

  return { filename, blobUrl };
}

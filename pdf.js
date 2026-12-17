// PDF (invoice, tables) and Excel helpers. The libraries load from a CDN only when first needed.
const CDN = {
  jspdf: 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
  autotable: 'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js',
  xlsx: 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'
};
const loading = {};
function script(src) {
  return (loading[src] ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve;
    s.onerror = () => { delete loading[src]; s.remove(); reject(new Error('PDF/Excel library load nahi hui. Internet check karein aur dobara try karein.')); };
    document.head.appendChild(s);
  }));
}
async function loadPdf() {
  await script(CDN.jspdf);
  await script(CDN.autotable);
  return window.jspdf.jsPDF;
}
export async function loadXlsx() { await script(CDN.xlsx); return window.XLSX; }

const NAVY = [14, 27, 46], TEAL = [11, 114, 133], INK = [15, 23, 42], MUTED = [100, 116, 139], PANEL = [243, 246, 250], LINE = [226, 232, 240];
const money = n => 'Rs ' + Math.round(n || 0).toLocaleString('en-US');
export const safeName = s => String(s).replace(/[^\p{L}\p{N} ._-]/gu, '').trim().replace(/\s+/g, ' ') || 'file';

export function monthsBetween(from, to) {
  const [y1, m1] = from.split('-').map(Number), [y2, m2] = to.split('-').map(Number);
  return Math.max(1, (y2 - y1) * 12 + (m2 - m1));
}

function fade(doc, opacity, fn) {
  try { doc.saveGraphicsState(); doc.setGState(new doc.GState({ opacity })); fn(); doc.restoreGraphicsState(); } catch { fn(); }
}

/*
 d = { provider, subtitle, contacts:[{name,phone,note}], terms, kind:'bill'|'payment', no, date,
       customer:{name,phone,address,area,pppoe,email}, packageName, connType, from, to, months,
       amount, discount, paid, method, note, balanceAfter, validTill, enteredBy, voided }
*/
export async function makeInvoicePDF(d) {
  const JsPDF = await loadPdf();
  const doc = new JsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, M = 14, bill = d.kind === 'bill';

  // header band
  doc.setFillColor(...NAVY); doc.rect(0, 0, W, 38, 'F');
  doc.setFillColor(...TEAL); doc.rect(0, 38, W, 1.8, 'F');
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(17);
  doc.text(String(d.provider).toUpperCase(), M, 17);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(170, 214, 222);
  doc.text(String(d.subtitle || ''), M, 24.5);
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(bill ? 24 : 19);
  doc.text(bill ? 'INVOICE' : 'PAYMENT RECEIPT', W - M, 17, { align: 'right' });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5);
  doc.text(`No. ${d.no}`, W - M, 25, { align: 'right' });

  // meta strip
  const meta = (label, value, x) => {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...MUTED); doc.text(label, x, 49);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(...INK); doc.text(String(value || '-'), x, 55);
  };
  meta('Date', d.date, M);
  meta(bill ? 'Service period' : 'Method', bill ? `${d.from} to ${d.to}` : d.method, 62);
  meta('Valid till', d.validTill, 128);
  const status = bill ? (d.balanceAfter <= 0 ? 'PAID' : d.paid > 0 ? 'PARTIAL' : 'UNPAID') : 'RECEIVED';
  const col = status === 'UNPAID' ? [190, 40, 40] : status === 'PARTIAL' ? [196, 120, 10] : [22, 128, 70];
  doc.setFillColor(...col); doc.roundedRect(W - M - 30, 45, 30, 10, 2, 2, 'F');
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text(status, W - M - 15, 51.4, { align: 'center' });

  // bill-to and service panels
  const panel = (x, title, lines) => {
    doc.setFillColor(...PANEL); doc.roundedRect(x, 63, 88, 40, 2.5, 2.5, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(...TEAL); doc.text(title, x + 5, 70);
    let y = 77;
    lines.forEach(([text, strong]) => {
      doc.setFont('helvetica', strong ? 'bold' : 'normal'); doc.setFontSize(strong ? 11.5 : 9.5); doc.setTextColor(...INK);
      for (const part of doc.splitTextToSize(String(text), 78).slice(0, 2)) { doc.text(part, x + 5, y); y += strong ? 6 : 5; }
    });
  };
  const c = d.customer || {};
  panel(M, 'Bill to', [[c.name || '-', true], [c.phone ? `Phone: ${c.phone}` : ''], [[c.address, c.area].filter(Boolean).join(', ')], [c.email || '']].filter(l => l[0]));
  panel(W - M - 88, 'Service', [[d.packageName || '-', true], [c.pppoe ? `User ID: ${c.pppoe}` : ''], [d.connType ? `Connection: ${d.connType}` : ''], [d.validTill ? `Valid till: ${d.validTill} (12:00 PM)` : '']].filter(l => l[0]));

  // items
  const rows = bill
    ? [[`Internet service - ${d.packageName || 'package'}`, `${d.from} to ${d.to}`, String(d.months), money(d.amount / d.months), money(d.amount)]]
    : [['Payment received', d.method || '-', '1', money(d.amount), money(d.amount)]];
  doc.autoTable({
    startY: 110, head: [['Description', 'Period / method', 'Qty', 'Rate', 'Amount']], body: rows, theme: 'plain', margin: { left: M, right: M },
    styles: { font: 'helvetica', fontSize: 10, cellPadding: { top: 3.2, bottom: 3.2, left: 3, right: 3 }, textColor: INK, lineColor: LINE, lineWidth: { bottom: 0.2 } },
    headStyles: { fillColor: NAVY, textColor: 255, fontStyle: 'bold', fontSize: 9.5 },
    columnStyles: { 0: { cellWidth: 70 }, 2: { halign: 'center', cellWidth: 14 }, 3: { halign: 'right' }, 4: { halign: 'right', fontStyle: 'bold' } }
  });
  let y = doc.lastAutoTable.finalY + 6;

  // totals
  const lines = bill
    ? [['Invoice total', money(d.amount)], ...(d.discount ? [['Discount given', money(d.discount)]] : []), ['Paid now', money(d.paid || 0)]]
    : [['Amount received', money(d.amount)], ...(d.discount ? [['Discount given', money(d.discount)]] : [])];
  const bx = W - M - 82;
  lines.forEach(([k, v]) => {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(...MUTED); doc.text(k, bx, y);
    doc.setFont('helvetica', 'bold'); doc.setTextColor(...INK); doc.text(v, W - M, y, { align: 'right' }); y += 6.5;
  });
  doc.setFillColor(...TEAL); doc.roundedRect(bx - 3, y - 4, 85, 11, 2, 2, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(255, 255, 255);
  doc.text(bill ? 'Balance due (account)' : 'Balance remaining', bx, y + 3);
  doc.text(money(d.balanceAfter), W - M - 1, y + 3, { align: 'right' });
  y += 17;

  if (d.note) { doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...MUTED); doc.text(doc.splitTextToSize(`Note: ${d.note}`, W - 2 * M).slice(0, 2), M, y); y += 9; }

  // complain / contact
  y = Math.max(y + 4, 172);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(...NAVY); doc.text('Complain / Contact', M, y);
  doc.setDrawColor(...TEAL); doc.setLineWidth(0.8); doc.line(M, y + 2, M + 38, y + 2);
  y += 10;
  (d.contacts || []).forEach((p, i) => {
    const x = M + (i % 2) * 92, yy = y + Math.floor(i / 2) * 13;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(...INK); doc.text(p.name, x, yy);
    doc.setFont('helvetica', 'normal'); doc.setTextColor(...TEAL); doc.text(p.phone, x, yy + 5);
    if (p.note) { doc.setFont('helvetica', 'italic'); doc.setFontSize(9); doc.setTextColor(...MUTED); doc.text(`(${p.note})`, x + 38, yy + 5); }
  });

  // footer
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(M, 276, W - M, 276);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...MUTED);
  doc.text(doc.splitTextToSize(d.terms || '', W - 2 * M).slice(0, 2), M, 281);
  doc.text(`Computer generated${d.enteredBy ? ' - entered by ' + d.enteredBy : ''}. No signature required.`, M, 291);
  doc.text(`${d.provider}`, W - M, 291, { align: 'right' });

  if (d.voided) fade(doc, 0.18, () => { doc.setFont('helvetica', 'bold'); doc.setFontSize(110); doc.setTextColor(200, 30, 30); doc.text('VOID', 105, 170, { align: 'center', angle: 35 }); });
  return doc;
}

// Generic table report (landscape by default). right = indexes of right-aligned columns.
export async function makeTablePDF({ provider, title, subtitle, head, rows, foot, orientation = 'landscape', right = [], blocks = [], note = '', sign = [] }) {
  const JsPDF = await loadPdf();
  const doc = new JsPDF({ unit: 'mm', format: 'a4', orientation });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 12;
  const band = () => {
    doc.setFillColor(...NAVY); doc.rect(0, 0, W, 20, 'F'); doc.setFillColor(...TEAL); doc.rect(0, 20, W, 1.2, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text(String(provider).toUpperCase(), M, 12.5);
    doc.setFontSize(12); doc.text(title, W - M, 12.5, { align: 'right' });
  };
  band();
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...MUTED);
  doc.text(doc.splitTextToSize(subtitle || '', W - 2 * M).slice(0, 2), M, 28);
  doc.autoTable({
    startY: 34, margin: { left: M, right: M, top: 26, bottom: 14 }, head: [head], body: rows, foot: foot ? [foot] : undefined, showFoot: 'lastPage', theme: 'striped',
    styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 2.2, textColor: INK, lineColor: LINE },
    headStyles: { fillColor: NAVY, textColor: 255, fontStyle: 'bold' }, footStyles: { fillColor: PANEL, textColor: INK, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [247, 249, 252] },
    didParseCell: d => { if (right.includes(d.column.index)) d.cell.styles.halign = 'right'; },
    didDrawPage: data => { if (data.pageNumber > 1) band(); }
  });
  // hisaab ke blocks, bold note, aur dastkhat wali row
  let y = (doc.lastAutoTable?.finalY ?? 34) + 9;
  const ensure = need => { if (y + need > H - 16) { doc.addPage(); band(); y = 32; } };
  const bw = 112, x0 = W - M - bw;
  for (const b of blocks) {
    ensure(10 + b.lines.length * 7);
    if (b.title) { doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(...NAVY); doc.text(b.title, x0, y); y += 6; }
    for (const [label, value, strong] of b.lines) {
      if (strong) { doc.setFillColor(...TEAL); doc.rect(x0, y - 4.8, bw, 7, 'F'); doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); }
      else { doc.setTextColor(...INK); doc.setFont('helvetica', 'normal'); }
      doc.setFontSize(9.5); doc.text(String(label), x0 + 2, y); doc.text(String(value), W - M - 2, y, { align: 'right' });
      y += 7.2;
    }
    y += 4;
  }
  if (note) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.setTextColor(...INK);
    const lines = doc.splitTextToSize(note, W - 2 * M);
    ensure(lines.length * 5 + 6);
    doc.text(lines, M, y); y += lines.length * 5 + 6;
  }
  if (sign.length) {
    y += 16; ensure(18);
    const cw = (W - 2 * M) / sign.length;
    doc.setDrawColor(...MUTED); doc.setLineWidth(0.3); doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(...INK);
    sign.forEach((s, i) => { const x = M + i * cw; doc.line(x, y, x + cw - 14, y); doc.text(s, x, y + 5.5); });
  }
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...MUTED);
    doc.text(`Page ${i} of ${n}`, W / 2, H - 6, { align: 'center' });
    doc.text(`Generated ${new Date().toISOString().slice(0, 10)}`, W - M, H - 6, { align: 'right' });
  }
  return doc;
}

export const pdfFile = (doc, name) => new File([doc.output('blob')], name, { type: 'application/pdf' });

// Excel
export async function exportXlsx(name, sheet, aoa) {
  const X = await loadXlsx();
  const ws = X.utils.aoa_to_sheet(aoa);
  ws['!cols'] = aoa[0].map((_, i) => ({ wch: Math.min(40, Math.max(8, ...aoa.slice(0, 200).map(r => String(r[i] ?? '').length + 2))) }));
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, String(sheet).slice(0, 30).replace(/[\\/?*[\]:]/g, ' '));
  X.writeFile(wb, name);
}

// Excel file (first sheet) -> CSV text for the existing importer
export async function xlsxToCsv(buffer) {
  const X = await loadXlsx();
  const wb = X.read(buffer, { type: 'array', cellDates: true });
  return X.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]], { dateNF: 'yyyy-mm-dd', blankrows: false });
}

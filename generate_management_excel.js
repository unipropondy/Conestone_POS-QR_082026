const fs = require('fs');
const path = require('path');

// 1. Load today & yesterday data
const todayAudit = JSON.parse(fs.readFileSync('double_check_verified.json', 'utf8'));
// 2. Load yearly data
const yearlyAudit = JSON.parse(fs.readFileSync('yearly_double_check_verified.json', 'utf8'));

const allRows = [];

// Today's ghost bills
todayAudit.today.ghostList.forEach((g, i) => {
  allRows.push({
    date: '2026-11-27',
    time: g.ghostTimestamp ? g.ghostTimestamp.substring(11, 19) : '-',
    table: `Table ${g.tableNo.trim()}`,
    validBill: g.validBillNo,
    ghostBill: g.ghostBillNo,
    amount: g.sysAmount.toFixed(2),
    payMode: g.payRemark.trim(),
    timeGap: `${(g.timeDiffMs / 1000).toFixed(2)}s (${g.timeDiffMs}ms)`,
    kitchenStatus: 'Ghost Duplicate (0 Kitchen Items)',
    actionTaken: 'Deleted & Cleaned (Original Bill Kept Safe)'
  });
});

// Yesterday's ghost bills
todayAudit.yesterday.ghostList.forEach((g, i) => {
  allRows.push({
    date: '2026-11-26',
    time: g.ghostTimestamp ? g.ghostTimestamp.substring(11, 19) : '-',
    table: `Table ${g.tableNo.trim()}`,
    validBill: g.validBillNo,
    ghostBill: g.ghostBillNo,
    amount: g.sysAmount.toFixed(2),
    payMode: g.payRemark.trim(),
    timeGap: `${(g.timeDiffMs / 1000).toFixed(2)}s (${g.timeDiffMs}ms)`,
    kitchenStatus: 'Ghost Duplicate (0 Kitchen Items)',
    actionTaken: 'Deleted & Cleaned (Original Bill Kept Safe)'
  });
});

// Earlier November, October, September
yearlyAudit.details.forEach(g => {
  const dateFormatted = `${g.month.substring(0, 4)}-${g.month.substring(4, 6)}-${g.ghostBillNo.substring(6, 8)}`;
  // Skip if already added from 26 or 27
  if (dateFormatted === '2026-11-26' || dateFormatted === '2026-11-27') return;

  allRows.push({
    date: dateFormatted,
    time: '-',
    table: `Table ${String(g.tableNo).trim()}`,
    validBill: g.validBillNo,
    ghostBill: g.ghostBillNo,
    amount: g.amount.toFixed(2),
    payMode: g.payRemark.trim(),
    timeGap: `${(g.timeGapMs / 1000).toFixed(2)}s (${g.timeGapMs}ms)`,
    kitchenStatus: 'Ghost Duplicate (0 Kitchen Items)',
    actionTaken: dateFormatted === '2026-11-24' && g.ghostBillNo === '20261124-0325' 
      ? 'Active (Cashier cancelled 0322)' 
      : 'Identified for Cleanup'
  });
});

// Sort newest first
allRows.sort((a, b) => (b.date + b.validBill).localeCompare(a.date + a.validBill));

console.log(`Compiled ${allRows.length} total duplicate incidents for management report.`);

// ==========================================
// 1. Generate CSV with UTF-8 BOM for Excel
// ==========================================
const csvHeaders = [
  'Date',
  'Time',
  'Table',
  'Original Real Bill (VALID)',
  'Ghost Duplicate Bill (FAKE)',
  'Amount ($)',
  'Payment Method',
  'Time Gap Between Bills',
  'Kitchen Order Verification',
  'Audit Action / Status'
];

const csvRows = allRows.map(r => [
  `"${r.date}"`,
  `"${r.time}"`,
  `"${r.table}"`,
  `"${r.validBill}"`,
  `"${r.ghostBill}"`,
  `"$${r.amount}"`,
  `"${r.payMode}"`,
  `"${r.timeGap}"`,
  `"${r.kitchenStatus}"`,
  `"${r.actionTaken}"`
].join(','));

const csvContent = '\uFEFF' + [csvHeaders.join(','), ...csvRows].join('\r\n');
const csvPath = path.resolve('POS_Duplicate_Transactions_Management_Report.csv');
fs.writeFileSync(csvPath, csvContent, 'utf8');
console.log(`Saved CSV report to: ${csvPath}`);

// ==========================================
// 2. Generate Excel HTML (.xls) with Styling
// ==========================================
const xlsContent = `
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<!--[if gte mso 9]>
<xml>
 <x:ExcelWorkbook>
  <x:ExcelWorksheets>
   <x:ExcelWorksheet>
    <x:Name>Duplicate Bills Report</x:Name>
    <x:WorksheetOptions>
     <x:DisplayGridlines/>
    </x:WorksheetOptions>
   </x:ExcelWorksheet>
  </x:ExcelWorksheets>
 </x:ExcelWorkbook>
</xml>
<![endif]-->
<style>
  body { font-family: Calibri, Arial, sans-serif; }
  th { background-color: #1F4E79; color: #FFFFFF; font-weight: bold; text-align: center; border: 1px solid #D9D9D9; padding: 8px; font-size: 11pt; }
  td { border: 1px solid #D9D9D9; padding: 6px; font-size: 10pt; }
  .valid { background-color: #E2EFDA; color: #375623; font-weight: bold; text-align: center; }
  .ghost { background-color: #FCE4D6; color: #C65911; font-weight: bold; text-align: center; }
  .center { text-align: center; }
  .money { text-align: right; font-weight: bold; }
  .title { font-size: 16pt; font-weight: bold; color: #1F4E79; margin-bottom: 5px; }
  .sub { font-size: 11pt; color: #595959; margin-bottom: 15px; }
</style>
</head>
<body>
<div class="title">CONE STONE RESTAURANT - POS DUPLICATE TRANSACTIONS AUDIT</div>
<div class="sub">Generated on 27-Nov-2026 | Prepared for Management Review</div>
<table border="1" cellpadding="5" cellspacing="0">
  <thead>
    <tr>
      <th>Date</th>
      <th>Time</th>
      <th>Table</th>
      <th>Original Real Bill (VALID)</th>
      <th>Duplicate Ghost Bill (FAKE)</th>
      <th>Amount ($)</th>
      <th>Payment Method</th>
      <th>Time Gap</th>
      <th>Kitchen Items</th>
      <th>Status / Action Taken</th>
    </tr>
  </thead>
  <tbody>
    ${allRows.map(r => `
    <tr>
      <td class="center">${r.date}</td>
      <td class="center">${r.time}</td>
      <td class="center">${r.table}</td>
      <td class="valid">${r.validBill}</td>
      <td class="ghost">${r.ghostBill}</td>
      <td class="money">$${r.amount}</td>
      <td class="center">${r.payMode}</td>
      <td class="center">${r.timeGap}</td>
      <td>${r.kitchenStatus}</td>
      <td>${r.actionTaken}</td>
    </tr>
    `).join('')}
  </tbody>
</table>
</body>
</html>
`;

const xlsPath = path.resolve('POS_Duplicate_Transactions_Management_Report.xls');
fs.writeFileSync(xlsPath, xlsContent, 'utf8');
console.log(`Saved Excel-formatted report to: ${xlsPath}`);

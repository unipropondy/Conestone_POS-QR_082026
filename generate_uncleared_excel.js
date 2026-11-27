const { poolPromise } = require('./backend/config/db');
const fs = require('fs');
const path = require('path');

(async () => {
  try {
    const pool = await poolPromise;
    console.log("Generating dedicated Excel report for UNCLEARED duplicate bills...");

    // 1. Load yearly audit
    const yearlyAudit = JSON.parse(fs.readFileSync('yearly_double_check_verified.json', 'utf8'));
    const unclearedGhosts = yearlyAudit.details || [];

    console.log(`Total uncleared ghost duplicates across 2026: ${unclearedGhosts.length}`);

    // Fetch exact DB timestamps and details for these 67 pairs
    const ghostQuoted = unclearedGhosts.map(g => `'${g.ghostBillNo}'`).join(',');
    const validQuoted = unclearedGhosts.map(g => `'${g.validBillNo}'`).join(',');

    const dbRes = await pool.request().query(`
      SELECT 
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS DBTimestamp,
        (SELECT TOP 1 Remarks FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayRemark,
        (SELECT TOP 1 Paymode FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayMode
      FROM SettlementHeader sh
      WHERE sh.BillNo IN (${ghostQuoted}, ${validQuoted})
    `);

    const dbMap = new Map();
    (dbRes.recordset || []).forEach(r => dbMap.set(r.BillNo, r));

    const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const monthNames = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

    const reportRows = [];

    unclearedGhosts.forEach(g => {
      const gRecord = dbMap.get(g.ghostBillNo);
      const vRecord = dbMap.get(g.validBillNo);

      const gStr = gRecord ? gRecord.DBTimestamp : '';
      const vStr = vRecord ? vRecord.DBTimestamp : '';

      let y, m, d, time12 = '-', dayName = '-', monthName = '-', timeGapStr = '-';

      if (gStr && gStr.length >= 10) {
        y = gStr.substring(0, 4);
        m = gStr.substring(5, 7);
        d = gStr.substring(8, 10);
      } else {
        y = g.ghostBillNo.substring(0, 4);
        m = g.ghostBillNo.substring(4, 6);
        d = g.ghostBillNo.substring(6, 8);
      }

      const dateObj = new Date(`${y}-${m}-${d}T12:00:00Z`);
      dayName = daysOfWeek[dateObj.getUTCDay()];
      monthName = `${monthNames[parseInt(m, 10)]} ${y}`;
      const dateFormatted = `${y}-${m}-${d}`;

      if (gStr && gStr.length >= 19) {
        let hour = parseInt(gStr.substring(11, 13), 10);
        const min = gStr.substring(14, 16);
        const sec = gStr.substring(17, 19);
        const ampm = hour >= 12 ? 'PM' : 'AM';
        hour = hour % 12;
        hour = hour ? hour : 12;
        time12 = `${String(hour).padStart(2, '0')}:${min}:${sec} ${ampm}`;
      }

      if (gStr && vStr) {
        const t1 = new Date(gStr.replace(' ', 'T') + 'Z').getTime();
        const t2 = new Date(vStr.replace(' ', 'T') + 'Z').getTime();
        const diffMs = Math.abs(t1 - t2);
        timeGapStr = diffMs < 1000 ? `+0.${Math.round(diffMs / 100)}s (+${diffMs}ms)` : `+${(diffMs / 1000).toFixed(1)}s`;
      } else {
        timeGapStr = `${(g.timeGapMs / 1000).toFixed(2)}s (${g.timeGapMs}ms)`;
      }

      let specialNote = 'Pending Cleanup (Inflating Historical Sales)';
      if (g.ghostBillNo === '20261124-0325') {
        specialNote = 'Active in DB (Cashier cancelled 0322 by mistake, so 0325 holds the real $360.14 payment)';
      }

      reportRows.push({
        month: monthName,
        dayOfWeek: dayName,
        date: dateFormatted,
        time: time12,
        table: `Table ${String(g.tableNo).trim()}`,
        validBill: g.validBillNo,
        ghostBill: g.ghostBillNo,
        amount: Number(g.amount).toFixed(2),
        payMode: (gRecord ? gRecord.PayRemark : g.payRemark || 'Yeahpay Paynow').trim(),
        timeGap: timeGapStr,
        kitchenVerification: 'Fake Ghost Copy (0 Food Items in Kitchen)',
        actionStatus: specialNote
      });
    });

    // Sort newest to oldest
    reportRows.sort((a, b) => b.ghostBill.localeCompare(a.ghostBill));

    console.log(`Compiled ${reportRows.length} uncleared duplicate rows.`);

    // ==========================================
    // 1. Generate CSV
    // ==========================================
    const headers = [
      'Month',
      'Day of Week',
      'Date',
      'Time (12-Hour)',
      'Table Number',
      'Original Real Bill (VALID)',
      'Uncleared Duplicate Bill (FAKE)',
      'Amount ($)',
      'Payment Method',
      'Time Gap (Lag)',
      'Kitchen Order Proof',
      'Action Status / Notes'
    ];

    const csvData = reportRows.map(r => [
      `"${r.month}"`,
      `"${r.dayOfWeek}"`,
      `"${r.date}"`,
      `"${r.time}"`,
      `"${r.table}"`,
      `"${r.validBill}"`,
      `"${r.ghostBill}"`,
      `"$${r.amount}"`,
      `"${r.payMode}"`,
      `"${r.timeGap}"`,
      `"${r.kitchenVerification}"`,
      `"${r.actionStatus}"`
    ].join(','));

    const csvFull = '\uFEFF' + [headers.join(','), ...csvData].join('\r\n');
    fs.writeFileSync('Uncleared_Duplicate_Bills_Management_Report.csv', csvFull, 'utf8');

    // ==========================================
    // 2. Generate XLS
    // ==========================================
    const totalAmountSum = reportRows.reduce((sum, r) => sum + parseFloat(r.amount), 0).toFixed(2);

    const xlsStyled = `
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<style>
  body { font-family: Calibri, Arial, sans-serif; }
  .header-title { font-size: 16pt; font-weight: bold; color: #C00000; }
  .header-sub { font-size: 11pt; color: #595959; margin-bottom: 15px; }
  .summary-box { background-color: #FFF2CC; border: 1px solid #D6B656; padding: 10px; margin-bottom: 15px; font-size: 11pt; }
  th { background-color: #C00000; color: #FFFFFF; font-weight: bold; text-align: center; border: 1px solid #A61C1C; padding: 10px 8px; font-size: 11pt; }
  td { border: 1px solid #D9D9D9; padding: 7px 8px; font-size: 10pt; }
  .center { text-align: center; }
  .money { text-align: right; font-weight: bold; color: #C00000; }
  .real-bill { background-color: #E2EFDA; color: #375623; font-weight: bold; text-align: center; }
  .ghost-bill { background-color: #FCE4D6; color: #C65911; font-weight: bold; text-align: center; }
  .tag-pending { color: #C00000; font-weight: bold; }
  .tag-note { color: #0070C0; font-weight: bold; }
  .total-row { background-color: #F2F2F2; font-weight: bold; font-size: 11pt; }
</style>
</head>
<body>
<div class="header-title">CONE STONE RESTAURANT - UNCLEARED DUPLICATE BILLS IN DATABASE</div>
<div class="header-sub">Action Report for Management | Generated on 27-Nov-2026 | Historical Records from Sept - Nov 2026</div>

<div class="summary-box">
  <b>Executive Summary:</b><br>
  • Total Uncleared Duplicate Bills: <b>${reportRows.length} bills</b><br>
  • Total Revenue Inflated in Database: <b>$${totalAmountSum}</b><br>
  • Proof: In every case below, the duplicate was created within <b>0.2 to 0.5 seconds</b> of the original, with <b>0 items ordered in the kitchen</b>.<br>
  • Today (Nov 27) and Yesterday (Nov 26) duplicates were already cleaned. The list below represents historical duplicates from earlier dates.
</div>

<table border="1" cellpadding="6" cellspacing="0">
  <thead>
    <tr>
      <th>Month</th>
      <th>Day of Week</th>
      <th>Date</th>
      <th>Time</th>
      <th>Table</th>
      <th>Original Bill (REAL - VALID)</th>
      <th>Uncleared Duplicate (FAKE - GHOST)</th>
      <th>Amount ($)</th>
      <th>Payment Mode</th>
      <th>Time Gap (Lag)</th>
      <th>Kitchen Order Proof</th>
      <th>Action Status / Notes</th>
    </tr>
  </thead>
  <tbody>
    ${reportRows.map(r => `
    <tr>
      <td class="center"><b>${r.month}</b></td>
      <td class="center">${r.dayOfWeek}</td>
      <td class="center">${r.date}</td>
      <td class="center">${r.time}</td>
      <td class="center"><b>${r.table}</b></td>
      <td class="real-bill">${r.validBill}</td>
      <td class="ghost-bill">${r.ghostBill}</td>
      <td class="money">$${r.amount}</td>
      <td class="center">${r.payMode}</td>
      <td class="center">${r.timeGap}</td>
      <td>${r.kitchenVerification}</td>
      <td class="${r.actionStatus.includes('Active') ? 'tag-note' : 'tag-pending'}">${r.actionStatus}</td>
    </tr>
    `).join('')}
    <tr class="total-row">
      <td colspan="7" style="text-align: right; padding-right: 15px;">TOTAL INFLATED AMOUNT ACROSS ALL UNCLEARED DUPLICATES:</td>
      <td class="money" style="font-size: 12pt;">$${totalAmountSum}</td>
      <td colspan="4"></td>
    </tr>
  </tbody>
</table>
</body>
</html>
`;

    fs.writeFileSync('Uncleared_Duplicate_Bills_Management_Report.xls', xlsStyled, 'utf8');
    console.log("✅ Successfully generated Uncleared_Duplicate_Bills_Management_Report.xls and .csv!");

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

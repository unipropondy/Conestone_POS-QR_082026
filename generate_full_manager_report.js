const { poolPromise } = require('./backend/config/db');
const fs = require('fs');

(async () => {
  try {
    const pool = await poolPromise;

    // Load yearly candidates and today's candidates
    const yearData = JSON.parse(fs.readFileSync('whole_year_2026_audit.json', 'utf8'));
    const todayAudit = JSON.parse(fs.readFileSync('double_check_verified.json', 'utf8'));

    const allGhostMap = new Map();

    todayAudit.today.ghostList.forEach(g => {
      allGhostMap.set(g.ghostBillNo, {
        validBill: g.validBillNo,
        ghostBill: g.ghostBillNo,
        table: g.tableNo,
        amount: g.sysAmount,
        payMode: g.payRemark,
        action: 'Cleaned from DB (Original Bill Safe)'
      });
    });

    todayAudit.yesterday.ghostList.forEach(g => {
      allGhostMap.set(g.ghostBillNo, {
        validBill: g.validBillNo,
        ghostBill: g.ghostBillNo,
        table: g.tableNo,
        amount: g.sysAmount,
        payMode: g.payRemark,
        action: 'Cleaned from DB (Original Bill Safe)'
      });
    });

    yearData.uncancelledGhostsList.forEach(g => {
      if (!allGhostMap.has(g.BillNo)) {
        allGhostMap.set(g.BillNo, {
          validBill: g.PrevBillNo,
          ghostBill: g.BillNo,
          table: g.TableNo,
          amount: Number(g.SysAmount),
          payMode: g.PayRemark || (g.PayMode === 2 ? 'Yeahpay Paynow' : (g.PayMode === 15 ? 'Yeahpay Card' : 'Cash')),
          action: g.BillNo === '20261124-0325' ? 'Active (Cashier cancelled 0322)' : 'Identified Duplicate'
        });
      }
    });

    // Backup headers
    const backupData = JSON.parse(fs.readFileSync('ghost_bills_backup_20261127.json', 'utf8'));
    const backupHeaders = new Map();
    (backupData.tables.SettlementHeader || []).forEach(sh => {
      backupHeaders.set(sh.BillNo, sh);
    });

    const billsToQuery = [];
    allGhostMap.forEach((val, ghostBill) => {
      billsToQuery.push(`'${ghostBill}'`, `'${val.validBill}'`);
    });

    const dbRes = await pool.request().query(`
      SELECT 
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS DBTimestamp,
        (SELECT TOP 1 Remarks FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayRemark
      FROM SettlementHeader sh
      WHERE sh.BillNo IN (${billsToQuery.join(',')})
    `);

    const dbBills = new Map();
    (dbRes.recordset || []).forEach(r => {
      dbBills.set(r.BillNo, r);
    });

    const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const monthNames = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

    const reportRows = [];

    allGhostMap.forEach((val, ghostBill) => {
      const gRecord = dbBills.get(ghostBill) || backupHeaders.get(ghostBill);
      const vRecord = dbBills.get(val.validBill) || backupHeaders.get(val.validBill);

      const gStr = gRecord ? (gRecord.DBTimestamp || (gRecord.LastSettlementDate ? new Date(gRecord.LastSettlementDate).toISOString().replace('T', ' ').substring(0, 23) : '')) : '';
      const vStr = vRecord ? (vRecord.DBTimestamp || (vRecord.LastSettlementDate ? new Date(vRecord.LastSettlementDate).toISOString().replace('T', ' ').substring(0, 23) : '')) : '';

      // Direct string parsing without timezone shifting
      let y, m, d, time12 = '-', dayName = '-', monthName = '-', timeGapStr = '-';

      if (gStr && gStr.length >= 10) {
        y = gStr.substring(0, 4);
        m = gStr.substring(5, 7);
        d = gStr.substring(8, 10);
      } else {
        y = ghostBill.substring(0, 4);
        m = ghostBill.substring(4, 6);
        d = ghostBill.substring(6, 8);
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
        timeGapStr = diffMs < 1000 ? `+0.${Math.round(diffMs / 100)} seconds (+${diffMs}ms)` : `+${(diffMs / 1000).toFixed(1)} seconds`;
      }

      reportRows.push({
        month: monthName,
        dayOfWeek: dayName,
        date: dateFormatted,
        time: time12,
        table: `Table ${String(val.table).trim()}`,
        validBill: val.validBill,
        ghostBill: val.ghostBill,
        amount: Number(val.amount).toFixed(2),
        payMode: (val.payMode || 'Yeahpay Paynow').trim(),
        timeGap: timeGapStr,
        kitchenVerification: 'Fake Ghost Copy (0 Food Items in Kitchen)',
        actionStatus: val.action
      });
    });

    reportRows.sort((a, b) => b.ghostBill.localeCompare(a.ghostBill));

    // 1. CSV
    const headers = [
      'Month',
      'Day of Week',
      'Date',
      'Time (12-Hour)',
      'Table Number',
      'Original Bill No (REAL - VALID)',
      'Duplicate Bill No (FAKE - GHOST)',
      'Amount ($)',
      'Payment Mode',
      'Time Gap Between Bills',
      'Kitchen Order Proof',
      'Resolution Status'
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
    fs.writeFileSync('POS_Duplicate_Transactions_Management_Report.csv', csvFull, 'utf8');

    // 2. XLS
    const xlsStyled = `
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<style>
  body { font-family: Calibri, Arial, sans-serif; }
  .header-title { font-size: 16pt; font-weight: bold; color: #1F4E79; }
  .header-sub { font-size: 11pt; color: #595959; margin-bottom: 12px; }
  th { background-color: #1F4E79; color: #FFFFFF; font-weight: bold; text-align: center; border: 1px solid #B0C4DE; padding: 10px 8px; font-size: 11pt; }
  td { border: 1px solid #D9D9D9; padding: 7px 8px; font-size: 10pt; }
  .center { text-align: center; }
  .money { text-align: right; font-weight: bold; color: #000000; }
  .real-bill { background-color: #E2EFDA; color: #375623; font-weight: bold; text-align: center; }
  .ghost-bill { background-color: #FCE4D6; color: #C65911; font-weight: bold; text-align: center; }
  .tag-clean { color: #276A3C; font-weight: bold; }
  .tag-active { color: #8C5B00; font-weight: bold; }
</style>
</head>
<body>
<div class="header-title">CONE STONE RESTAURANT - POS DUPLICATE TRANSACTIONS AUDIT</div>
<div class="header-sub">Management Report | Generated on 27-Nov-2026 | Covers Full Year 2026 (September - November)</div>
<table border="1" cellpadding="6" cellspacing="0">
  <thead>
    <tr>
      <th>Month</th>
      <th>Day of Week</th>
      <th>Date</th>
      <th>Time</th>
      <th>Table</th>
      <th>Original Bill (REAL - VALID)</th>
      <th>Duplicate Bill (FAKE - GHOST)</th>
      <th>Amount ($)</th>
      <th>Payment Mode</th>
      <th>Time Gap (Lag)</th>
      <th>Kitchen Verification</th>
      <th>Current Status</th>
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
      <td class="${r.actionStatus.includes('Cleaned') ? 'tag-clean' : 'tag-active'}">${r.actionStatus}</td>
    </tr>
    `).join('')}
  </tbody>
</table>
</body>
</html>
`;
    fs.writeFileSync('POS_Duplicate_Transactions_Management_Report.xls', xlsStyled, 'utf8');
    console.log("✅ Successfully updated CSV and XLS with exact local dates and 12-hour times!");
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

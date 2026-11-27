const { poolPromise } = require('./backend/config/db');
const fs = require('fs');

(async () => {
  try {
    const pool = await poolPromise;
    console.log("Running whole month audit: 2026-11-01 to 2026-11-27...");

    // Optimized query to find all settlements for November 2026
    const res = await pool.request().query(`
      SELECT 
        sh.SettlementID,
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        sh.IsCancelled,
        sh.CancellationReason,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS SettlementTimestamp,
        sh.LastSettlementDate,
        CAST(sh.LastSettlementDate AS DATE) AS SettleDate,
        (SELECT TOP 1 Remarks FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayRemark,
        (SELECT TOP 1 Paymode FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayMode,
        (
          SELECT COUNT(*) FROM RestaurantOrderCur roc WHERE roc.OrderNumber = sh.BillNo
        ) + (
          SELECT COUNT(*) FROM RestaurantOrder ro WHERE ro.OrderNumber = sh.BillNo
        ) AS TotalOrderCount
      FROM SettlementHeader sh
      WHERE sh.BillNo LIKE '202611%'
         OR (sh.LastSettlementDate >= '2026-11-01' AND sh.LastSettlementDate < '2026-11-28')
      ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
    `);

    const records = res.recordset || [];
    console.log(`Total November 2026 records retrieved: ${records.length}`);

    // Group by Date
    const byDate = {};
    records.forEach(r => {
      const dStr = r.BillNo.startsWith('202611') 
        ? `2026-11-${r.BillNo.substring(6, 8)}` 
        : String(r.SettleDate);
      if (!byDate[dStr]) byDate[dStr] = [];
      byDate[dStr].push(r);
    });

    const monthGhostReport = [];

    Object.keys(byDate).sort().forEach(dateStr => {
      const dayRecords = byDate[dateStr];
      const bursts = [];
      let currentBurst = [];

      for (let i = 0; i < dayRecords.length; i++) {
        const cur = dayRecords[i];
        if (currentBurst.length === 0) {
          currentBurst.push(cur);
        } else {
          const first = currentBurst[0];
          const prev = currentBurst[currentBurst.length - 1];
          const timeDiff = (new Date(cur.LastSettlementDate) - new Date(prev.LastSettlementDate)) / 1000;
          const sameTable = (cur.TableNo || '').trim() === (first.TableNo || '').trim();
          const sameAmount = Number(cur.SysAmount).toFixed(2) === Number(first.SysAmount).toFixed(2);

          if (sameTable && sameAmount && timeDiff <= 15) {
            currentBurst.push(cur);
          } else {
            if (currentBurst.length > 1) {
              bursts.push([...currentBurst]);
            }
            currentBurst = [cur];
          }
        }
      }
      if (currentBurst.length > 1) {
        bursts.push([...currentBurst]);
      }

      bursts.forEach(burst => {
        const valid = burst[0];
        const dupes = burst.slice(1);
        dupes.forEach(d => {
          // If already cancelled or if it has real orders, note it
          const timeGapMs = new Date(d.LastSettlementDate) - new Date(valid.LastSettlementDate);
          monthGhostReport.push({
            date: dateStr,
            validBillNo: valid.BillNo,
            ghostBillNo: d.BillNo,
            tableNo: d.TableNo,
            amount: Number(d.SysAmount),
            timeGapMs,
            isCancelled: d.IsCancelled,
            cancellationReason: d.CancellationReason,
            hasOrder: d.TotalOrderCount > 0,
            isGhostDuplicate: (d.TotalOrderCount === 0 && timeGapMs <= 5000)
          });
        });
      });
    });

    console.log(`\n================ NOVEMBER 2026 AUDIT RESULTS ================`);
    console.log(`Total Days Scanned: ${Object.keys(byDate).length}`);
    console.log(`Total Bills Scanned: ${records.length}`);
    console.log(`Candidate Burst Pairs: ${monthGhostReport.length}`);

    // Filter to true active ghosts (not cancelled and has 0 orders in RestaurantOrder)
    const activeUncancelledGhosts = monthGhostReport.filter(g => !g.isCancelled && !g.hasOrder);
    console.log(`\nActive Uncancelled Ghost Bills in November: ${activeUncancelledGhosts.length}`);
    
    if (activeUncancelledGhosts.length > 0) {
      console.table(activeUncancelledGhosts.map(g => ({
        Date: g.date,
        Valid: g.validBillNo,
        Ghost: g.ghostBillNo,
        Table: g.tableNo,
        Amount: `$${g.amount.toFixed(2)}`,
        TimeGap: `${g.timeGapMs}ms`,
        Cancelled: g.isCancelled ? 'YES' : 'NO'
      })));
    } else {
      console.log("✅ Zero active uncancelled ghost duplicates found across the entire month!");
    }

    // Also list any that were already cancelled earlier in the month
    const alreadyCancelled = monthGhostReport.filter(g => g.isCancelled);
    console.log(`\nEcho bursts already cancelled by cashiers in November: ${alreadyCancelled.length}`);
    if (alreadyCancelled.length > 0) {
      console.table(alreadyCancelled.map(g => ({
        Date: g.date,
        Bill: g.ghostBillNo,
        Amount: `$${g.amount.toFixed(2)}`,
        Reason: g.cancellationReason
      })));
    }

    fs.writeFileSync('november_month_audit.json', JSON.stringify({
      scannedAt: new Date().toISOString(),
      totalBills: records.length,
      activeGhosts: activeUncancelledGhosts,
      cancelledEchoes: alreadyCancelled,
      allBursts: monthGhostReport
    }, null, 2));

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

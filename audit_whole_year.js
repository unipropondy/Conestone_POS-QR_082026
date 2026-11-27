const { poolPromise } = require('./backend/config/db');
const fs = require('fs');

(async () => {
  try {
    const pool = await poolPromise;
    console.log("Running fast whole year 2026 audit using window partition query...");

    const startTime = Date.now();

    const res = await pool.request().query(`
      WITH SettleWithLag AS (
        SELECT 
          sh.SettlementID,
          sh.BillNo,
          sh.TableNo,
          sh.SysAmount,
          sh.IsCancelled,
          sh.CancellationReason,
          sh.LastSettlementDate,
          CAST(sh.LastSettlementDate AS DATE) AS SettleDate,
          LAG(sh.SettlementID) OVER (
            PARTITION BY CAST(sh.LastSettlementDate AS DATE), LTRIM(RTRIM(sh.TableNo)), sh.SysAmount 
            ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
          ) AS PrevSettlementID,
          LAG(sh.BillNo) OVER (
            PARTITION BY CAST(sh.LastSettlementDate AS DATE), LTRIM(RTRIM(sh.TableNo)), sh.SysAmount 
            ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
          ) AS PrevBillNo,
          LAG(sh.LastSettlementDate) OVER (
            PARTITION BY CAST(sh.LastSettlementDate AS DATE), LTRIM(RTRIM(sh.TableNo)), sh.SysAmount 
            ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
          ) AS PrevDate
        FROM SettlementHeader sh
        WHERE sh.BillNo LIKE '2026%' 
           OR (sh.LastSettlementDate >= '2026-01-01' AND sh.LastSettlementDate < '2027-01-01')
      )
      SELECT 
        swl.SettlementID,
        swl.BillNo,
        swl.TableNo,
        swl.SysAmount,
        swl.IsCancelled,
        swl.CancellationReason,
        CONVERT(VARCHAR(23), swl.LastSettlementDate, 121) AS SettlementTimestamp,
        swl.PrevBillNo,
        swl.PrevSettlementID,
        CONVERT(VARCHAR(23), swl.PrevDate, 121) AS PrevTimestamp,
        DATEDIFF(millisecond, swl.PrevDate, swl.LastSettlementDate) AS TimeGapMs,
        (SELECT TOP 1 Remarks FROM PaymentDetail pd WHERE pd.RestaurantBillId = swl.SettlementID) AS PayRemark,
        (SELECT TOP 1 Paymode FROM PaymentDetail pd WHERE pd.RestaurantBillId = swl.SettlementID) AS PayMode,
        (
          SELECT COUNT(*) FROM RestaurantOrderCur roc WHERE roc.OrderNumber = swl.BillNo
        ) + (
          SELECT COUNT(*) FROM RestaurantOrder ro WHERE ro.OrderNumber = swl.BillNo
        ) AS OrderCount,
        (
          SELECT COUNT(*) FROM RestaurantOrderDetailCur rodc WHERE rodc.OrderNumber = swl.BillNo
        ) + (
          SELECT COUNT(*) FROM RestaurantOrderDetail rod WHERE rod.OrderNumber = swl.BillNo
        ) AS DetailItemCount
      FROM SettleWithLag swl
      WHERE swl.PrevDate IS NOT NULL
        AND DATEDIFF(second, swl.PrevDate, swl.LastSettlementDate) <= 15
      ORDER BY swl.LastSettlementDate ASC, swl.BillNo ASC;
    `);

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log(`Query completed in ${elapsed}s.`);

    const candidates = res.recordset || [];
    console.log(`Found ${candidates.length} total burst candidates across all of 2026.`);

    // Group by month
    const byMonth = {};
    const trueGhosts = [];

    candidates.forEach(c => {
      const month = c.BillNo.substring(0, 6); // e.g. 202608, 202609, 202610, 202611
      if (!byMonth[month]) byMonth[month] = [];
      byMonth[month].push(c);

      // True ghost: 0 orders, 0 items, sub-second to 5s gap
      const isGhost = (c.OrderCount === 0 && c.DetailItemCount === 0);
      if (isGhost) {
        trueGhosts.push({
          month,
          ...c
        });
      }
    });

    console.log("\n================ 2026 YEARLY AUDIT SUMMARY BY MONTH ================");
    for (const [m, list] of Object.entries(byMonth)) {
      const ghostsInMonth = list.filter(c => c.OrderCount === 0 && c.DetailItemCount === 0);
      const activeGhostsInMonth = ghostsInMonth.filter(g => !g.IsCancelled);
      const totalAmount = activeGhostsInMonth.reduce((sum, g) => sum + Number(g.SysAmount), 0);
      console.log(`Month: ${m}`);
      console.log(`  Total Burst Candidates: ${list.length}`);
      console.log(`  True Ghost Duplicates: ${ghostsInMonth.length} (Active Uncancelled: ${activeGhostsInMonth.length})`);
      console.log(`  Inflated Active Sales: $${totalAmount.toFixed(2)}`);
    }

    const uncancelledGhosts = trueGhosts.filter(g => !g.IsCancelled);
    console.log(`\nTOTAL ACTIVE UNCANCELLED GHOST BILLS IN 2026: ${uncancelledGhosts.length}`);
    console.log(`TOTAL INFLATED SALES AMOUNT: $${uncancelledGhosts.reduce((s, g) => s + Number(g.SysAmount), 0).toFixed(2)}`);

    fs.writeFileSync('whole_year_2026_audit.json', JSON.stringify({
      scannedAt: new Date().toISOString(),
      executionSeconds: elapsed,
      totalBurstCandidates: candidates.length,
      totalTrueGhosts: trueGhosts.length,
      totalActiveUncancelledGhosts: uncancelledGhosts.length,
      byMonthSummary: byMonth,
      uncancelledGhostsList: uncancelledGhosts
    }, null, 2));

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

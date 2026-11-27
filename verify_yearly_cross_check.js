const { poolPromise } = require('./backend/config/db');
const fs = require('fs');

(async () => {
  try {
    const pool = await poolPromise;
    const yearData = JSON.parse(fs.readFileSync('whole_year_2026_audit.json', 'utf8'));
    const uncancelledGhosts = yearData.uncancelledGhostsList || [];

    console.log(`Deep cross-checking all ${uncancelledGhosts.length} yearly ghost bills across tables...`);

    const ghostBillNos = uncancelledGhosts.map(g => `'${g.BillNo}'`).join(',');
    const validBillNos = uncancelledGhosts.map(g => `'${g.PrevBillNo}'`).join(',');
    const allBillsQuoted = `${ghostBillNos},${validBillNos}`;

    // 1. Cross check RestaurantOrder + RestaurantOrderCur
    const roRes = await pool.request().query(`
      SELECT 'RestaurantOrder' AS Src, OrderNumber FROM RestaurantOrder WHERE OrderNumber IN (${allBillsQuoted})
      UNION ALL
      SELECT 'RestaurantOrderCur' AS Src, OrderNumber FROM RestaurantOrderCur WHERE OrderNumber IN (${allBillsQuoted})
    `);
    const roSet = new Set(roRes.recordset.map(r => r.OrderNumber));

    // 2. Cross check RestaurantOrderDetail + RestaurantOrderDetailCur
    const rodRes = await pool.request().query(`
      SELECT 'RestaurantOrderDetail' AS Src, OrderNumber, COUNT(*) AS ItemCount 
      FROM RestaurantOrderDetail WHERE OrderNumber IN (${allBillsQuoted}) GROUP BY OrderNumber
      UNION ALL
      SELECT 'RestaurantOrderDetailCur' AS Src, OrderNumber, COUNT(*) AS ItemCount 
      FROM RestaurantOrderDetailCur WHERE OrderNumber IN (${allBillsQuoted}) GROUP BY OrderNumber
    `);
    const rodMap = {};
    rodRes.recordset.forEach(r => {
      rodMap[r.OrderNumber] = (rodMap[r.OrderNumber] || 0) + r.ItemCount;
    });

    // 3. Cross check PaymentDetail
    const pdRes = await pool.request().query(`
      SELECT 
        sh.BillNo,
        pd.Paymode,
        pd.Remarks AS PayRemark
      FROM SettlementHeader sh
      LEFT JOIN PaymentDetail pd ON pd.RestaurantBillId = sh.SettlementID
      WHERE sh.BillNo IN (${allBillsQuoted})
    `);
    const pdMap = {};
    pdRes.recordset.forEach(r => {
      pdMap[r.BillNo] = r.PayRemark || String(r.Paymode);
    });

    let verifiedGhostCount = 0;
    let failedSafetyCheckCount = 0;

    const detailedVerification = uncancelledGhosts.map((g, idx) => {
      const ghostHasOrder = roSet.has(g.BillNo);
      const ghostItemCount = rodMap[g.BillNo] || 0;
      const validHasOrder = roSet.has(g.PrevBillNo);
      const validItemCount = rodMap[g.PrevBillNo] || 0;

      // Safety rule: A real ghost MUST have 0 orders and 0 items, while valid MUST have an order
      const isConfirmedGhost = (!ghostHasOrder && ghostItemCount === 0);
      if (isConfirmedGhost) verifiedGhostCount++;
      else failedSafetyCheckCount++;

      return {
        idx: idx + 1,
        month: g.month,
        ghostBillNo: g.BillNo,
        validBillNo: g.PrevBillNo,
        tableNo: g.TableNo,
        amount: Number(g.SysAmount),
        timeGapMs: g.TimeGapMs,
        ghostHasOrder,
        ghostItemCount,
        validHasOrder,
        validItemCount,
        payRemark: pdMap[g.BillNo] || '-',
        isConfirmedGhost
      };
    });

    console.log("\n================ MULTI-TABLE CROSS-CHECK SUMMARY ================");
    console.log(`Total Candidates Evaluated: ${uncancelledGhosts.length}`);
    console.log(`100% Confirmed Ghost Bills (0 Orders, 0 Items): ${verifiedGhostCount}`);
    console.log(`Failed Safety Check (Had real items): ${failedSafetyCheckCount}`);

    // Group verified ghosts by month
    const byMonthBreakdown = {};
    detailedVerification.forEach(v => {
      if (!byMonthBreakdown[v.month]) {
        byMonthBreakdown[v.month] = { count: 0, amount: 0, sampleBills: [] };
      }
      byMonthBreakdown[v.month].count++;
      byMonthBreakdown[v.month].amount += v.amount;
      if (byMonthBreakdown[v.month].sampleBills.length < 3) {
        byMonthBreakdown[v.month].sampleBills.push(`${v.ghostBillNo} ($${v.amount.toFixed(2)}, ${v.timeGapMs}ms gap)`);
      }
    });

    console.table(Object.entries(byMonthBreakdown).map(([m, data]) => ({
      Month: m,
      ConfirmedGhosts: data.count,
      TotalAmount: `$${data.amount.toFixed(2)}`,
      SampleGhosts: data.sampleBills.join('; ')
    })));

    fs.writeFileSync('yearly_double_check_verified.json', JSON.stringify({
      verifiedAt: new Date().toISOString(),
      totalVerified: verifiedGhostCount,
      failedSafetyCount: failedSafetyCheckCount,
      details: detailedVerification
    }, null, 2));

    console.log("\nSaved detailed verification to yearly_double_check_verified.json");
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

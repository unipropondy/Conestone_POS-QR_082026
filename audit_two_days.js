const { poolPromise } = require('./backend/config/db');
const fs = require('fs');

(async () => {
  try {
    const pool = await poolPromise;

    console.log("Querying settlements for 2026-11-26 and 2026-11-27...");

    const res = await pool.request().query(`
      SELECT 
        sh.SettlementID,
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        sh.IsCancelled,
        sh.CancellationReason,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS SettlementTime,
        sh.LastSettlementDate,
        CAST(sh.LastSettlementDate AS DATE) AS SettlementDate,
        (SELECT TOP 1 Remarks FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayRemark,
        (SELECT TOP 1 Paymode FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayMode,
        (SELECT COUNT(*) FROM RestaurantOrderCur roc WHERE roc.OrderNumber = sh.BillNo) AS HasOrderCur,
        (SELECT COUNT(*) FROM RestaurantOrderDetailCur rodc WHERE rodc.OrderNumber = sh.BillNo) AS ItemCountCur
      FROM SettlementHeader sh
      WHERE CAST(sh.LastSettlementDate AS DATE) IN ('2026-11-26', '2026-11-27')
         OR sh.BillNo LIKE '20261126%'
         OR sh.BillNo LIKE '20261127%'
      ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
    `);

    const records = res.recordset || [];
    console.log(`Total settlements retrieved across both days: ${records.length}`);

    // Group by Date first
    const byDate = {
      '2026-11-26': [],
      '2026-11-27': []
    };

    records.forEach(r => {
      const dStr = r.BillNo.startsWith('20261126') ? '2026-11-26' : (r.BillNo.startsWith('20261127') ? '2026-11-27' : String(r.SettlementDate));
      if (byDate[dStr]) {
        byDate[dStr].push(r);
      }
    });

    function processDay(dayRecords, dateStr) {
      const clusters = [];
      let currentCluster = [];

      for (let i = 0; i < dayRecords.length; i++) {
        const cur = dayRecords[i];
        if (currentCluster.length === 0) {
          currentCluster.push(cur);
        } else {
          const first = currentCluster[0];
          const prev = currentCluster[currentCluster.length - 1];
          const timeDiff = (new Date(cur.LastSettlementDate) - new Date(prev.LastSettlementDate)) / 1000;
          const sameTable = (cur.TableNo || '').trim() === (first.TableNo || '').trim();
          const sameAmount = Number(cur.SysAmount).toFixed(2) === Number(first.SysAmount).toFixed(2);

          // Sub-second to 15-second echo burst on same table & amount
          if (sameTable && sameAmount && timeDiff <= 15) {
            currentCluster.push(cur);
          } else {
            if (currentCluster.length > 1) {
              clusters.push([...currentCluster]);
            }
            currentCluster = [cur];
          }
        }
      }
      if (currentCluster.length > 1) {
        clusters.push([...currentCluster]);
      }

      const ghostBills = [];
      const validBills = [];

      clusters.forEach((c, idx) => {
        const valid = c[0];
        validBills.push(valid);
        const dupes = c.slice(1);
        dupes.forEach(d => {
          ghostBills.push({
            incidentNo: idx + 1,
            validBillNo: valid.BillNo,
            validTime: valid.SettlementTime,
            ghostBillNo: d.BillNo,
            settlementId: d.SettlementID,
            tableNo: d.TableNo,
            sysAmount: Number(d.SysAmount),
            settlementTime: d.SettlementTime,
            payRemark: d.PayRemark,
            payMode: d.PayMode,
            hasOrderCur: d.HasOrderCur,
            itemCountCur: d.ItemCountCur,
            isCancelled: d.IsCancelled
          });
        });
      });

      return {
        date: dateStr,
        totalBills: dayRecords.length,
        incidentCount: clusters.length,
        ghostCount: ghostBills.length,
        totalGhostAmount: ghostBills.reduce((acc, g) => acc + g.sysAmount, 0),
        ghostBills,
        clusters
      };
    }

    const report26 = processDay(byDate['2026-11-26'], '2026-11-26');
    const report27 = processDay(byDate['2026-11-27'], '2026-11-27');

    console.log("\n================ SUMMARY ================");
    console.log(`2026-11-26 (Yesterday):`);
    console.log(`  Total Bills: ${report26.totalBills}`);
    console.log(`  Duplicate Incidents: ${report26.incidentCount}`);
    console.log(`  Ghost Duplicate Bills: ${report26.ghostCount}`);
    console.log(`  Inflated Sales Amount: $${report26.totalGhostAmount.toFixed(2)}`);

    console.log(`\n2026-11-27 (Today):`);
    console.log(`  Total Bills: ${report27.totalBills}`);
    console.log(`  Duplicate Incidents: ${report27.incidentCount}`);
    console.log(`  Ghost Duplicate Bills: ${report27.ghostCount}`);
    console.log(`  Inflated Sales Amount: $${report27.totalGhostAmount.toFixed(2)}`);

    fs.writeFileSync('two_days_audit.json', JSON.stringify({
      yesterday: report26,
      today: report27
    }, null, 2));

    console.log("Full audit saved to two_days_audit.json");
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

const { poolPromise } = require('./backend/config/db');
const fs = require('fs');

(async () => {
  try {
    const pool = await poolPromise;

    console.log("Auditing past 5 days: 2026-11-23 through 2026-11-27...");

    const targetDates = [
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27'
    ];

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
        CAST(sh.LastSettlementDate AS DATE) AS SettlementDate,
        (SELECT TOP 1 Remarks FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayRemark,
        (SELECT TOP 1 Paymode FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayMode,
        (
          SELECT COUNT(*) FROM RestaurantOrderCur roc WHERE roc.OrderNumber = sh.BillNo
        ) + (
          SELECT COUNT(*) FROM RestaurantOrder ro WHERE ro.OrderNumber = sh.BillNo
        ) AS TotalOrderCount,
        (
          SELECT COUNT(*) FROM RestaurantOrderDetailCur rodc WHERE rodc.OrderNumber = sh.BillNo
        ) + (
          SELECT COUNT(*) FROM RestaurantOrderDetail rod WHERE rod.OrderNumber = sh.BillNo
        ) AS TotalItemCount
      FROM SettlementHeader sh
      WHERE CAST(sh.LastSettlementDate AS DATE) IN ('2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27')
         OR sh.BillNo LIKE '20261123%'
         OR sh.BillNo LIKE '20261124%'
         OR sh.BillNo LIKE '20261125%'
         OR sh.BillNo LIKE '20261126%'
         OR sh.BillNo LIKE '20261127%'
      ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
    `);

    const records = res.recordset || [];
    console.log(`Total settlements retrieved across 5 days: ${records.length}`);

    const byDate = {};
    targetDates.forEach(d => byDate[d] = []);

    records.forEach(r => {
      let dStr = null;
      for (const td of targetDates) {
        const compact = td.replace(/-/g, '');
        if (r.BillNo.startsWith(compact) || String(r.SettlementDate) === td) {
          dStr = td;
          break;
        }
      }
      if (dStr && byDate[dStr]) {
        byDate[dStr].push(r);
      }
    });

    const summaryReport = {};

    targetDates.forEach(dateStr => {
      const dayRecords = byDate[dateStr] || [];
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

          // Sub-second to 15s burst on same table and amount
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
      clusters.forEach((cluster, idx) => {
        const valid = cluster[0];
        const dupes = cluster.slice(1);
        dupes.forEach(d => {
          ghostBills.push({
            incidentNumber: idx + 1,
            validBillNo: valid.BillNo,
            validTime: valid.SettlementTimestamp,
            ghostBillNo: d.BillNo,
            settlementId: d.SettlementID,
            tableNo: d.TableNo,
            sysAmount: Number(d.SysAmount),
            settlementTime: d.SettlementTimestamp,
            timeDiffMs: new Date(d.LastSettlementDate) - new Date(valid.LastSettlementDate),
            payRemark: d.PayRemark,
            totalOrderCount: d.TotalOrderCount,
            totalItemCount: d.TotalItemCount,
            isCancelled: d.IsCancelled,
            isGhost: (d.TotalOrderCount === 0 && d.TotalItemCount === 0)
          });
        });
      });

      summaryReport[dateStr] = {
        totalBills: dayRecords.length,
        incidentCount: clusters.length,
        ghostCount: ghostBills.length,
        totalGhostAmount: ghostBills.reduce((acc, g) => acc + g.sysAmount, 0),
        ghostBills
      };
    });

    console.log("\n================ 5-DAY AUDIT SUMMARY ================");
    targetDates.forEach(d => {
      const rep = summaryReport[d];
      console.log(`\nDate: ${d}`);
      console.log(`  Total Bills in DB: ${rep.totalBills}`);
      console.log(`  Duplicate Burst Incidents: ${rep.incidentCount}`);
      console.log(`  Ghost Duplicate Bills: ${rep.ghostCount}`);
      console.log(`  Inflated Fake Amount: $${rep.totalGhostAmount.toFixed(2)}`);
      if (rep.ghostCount > 0) {
        console.table(rep.ghostBills.map(g => ({
          Valid: g.validBillNo,
          Ghost: g.ghostBillNo,
          Table: g.tableNo,
          Amount: `$${g.sysAmount.toFixed(2)}`,
          TimeDiff: `${g.timeDiffMs}ms`,
          OrdersFound: g.totalOrderCount,
          ItemsFound: g.totalItemCount
        })));
      }
    });

    fs.writeFileSync('five_days_audit.json', JSON.stringify(summaryReport, null, 2));
    console.log("\nSaved full 5-day audit report to five_days_audit.json");
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

const { poolPromise } = require('./backend/config/db');
const fs = require('fs');

(async () => {
  try {
    const pool = await poolPromise;

    // 1. Fetch all settlements today
    const res = await pool.request().query(`
      SELECT 
        sh.SettlementID,
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        sh.IsCancelled,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS SettlementTime,
        sh.LastSettlementDate,
        (SELECT TOP 1 Remarks FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayRemark,
        (SELECT TOP 1 Paymode FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayMode,
        (SELECT COUNT(*) FROM RestaurantOrderCur roc WHERE roc.OrderNumber = sh.BillNo) AS HasOrderCur,
        (SELECT COUNT(*) FROM RestaurantOrderDetailCur rodc WHERE rodc.OrderNumber = sh.BillNo) AS ItemCountCur
      FROM SettlementHeader sh
      WHERE sh.BillNo LIKE '20261127%'
         OR CAST(sh.LastSettlementDate AS DATE) = '2026-11-27'
      ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
    `);

    const allBills = res.recordset || [];
    console.log(`Total bills today: ${allBills.length}`);

    // Let's identify the genuine primary bills vs ghost duplicates
    // A ghost duplicate:
    // 1. HasOrderCur === 0 (or ItemCountCur === 0)
    // 2. Created within seconds of a preceding bill with the same TableNo and SysAmount
    
    // Group into clusters
    const clusters = [];
    let currentCluster = [];

    for (let i = 0; i < allBills.length; i++) {
      const bill = allBills[i];
      if (currentCluster.length === 0) {
        currentCluster.push(bill);
      } else {
        const first = currentCluster[0];
        const prev = currentCluster[currentCluster.length - 1];
        const timeDiff = (new Date(bill.LastSettlementDate) - new Date(prev.LastSettlementDate)) / 1000;
        const sameTable = (bill.TableNo || '').trim() === (first.TableNo || '').trim();
        const sameAmount = Number(bill.SysAmount).toFixed(2) === Number(first.SysAmount).toFixed(2);

        if (sameTable && sameAmount && timeDiff <= 20) {
          currentCluster.push(bill);
        } else {
          if (currentCluster.length > 1) {
            clusters.push([...currentCluster]);
          }
          currentCluster = [bill];
        }
      }
    }
    if (currentCluster.length > 1) {
      clusters.push([...currentCluster]);
    }

    console.log(`Total burst clusters: ${clusters.length}`);

    const ghostBills = [];
    const validBills = [];

    clusters.forEach((cluster, idx) => {
      // The first bill in the cluster is the valid original
      const valid = cluster[0];
      validBills.push(valid);

      // The remaining are ghost duplicates
      const duplicates = cluster.slice(1);
      duplicates.forEach(d => {
        ghostBills.push({
          clusterIndex: idx + 1,
          validBillNo: valid.BillNo,
          validTime: valid.SettlementTime,
          ghostBillNo: d.BillNo,
          settlementId: d.SettlementID,
          tableNo: d.TableNo,
          sysAmount: d.SysAmount,
          settlementTime: d.SettlementTime,
          payRemark: d.PayRemark,
          hasOrderCur: d.HasOrderCur,
          itemCountCur: d.ItemCountCur,
          isCancelled: d.IsCancelled
        });
      });
    });

    console.log(`Identified ${ghostBills.length} ghost duplicate bills.`);

    fs.writeFileSync('ghost_bills_audit.json', JSON.stringify({
      scannedAt: new Date().toISOString(),
      totalBillsToday: allBills.length,
      clusterCount: clusters.length,
      ghostBillCount: ghostBills.length,
      totalGhostAmount: ghostBills.reduce((acc, g) => acc + Number(g.sysAmount), 0),
      ghostBills
    }, null, 2));

    console.log("Saved detailed audit to ghost_bills_audit.json");
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

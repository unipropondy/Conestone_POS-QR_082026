const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;

    const res = await pool.request().query(`
      SELECT 
        sh.SettlementID,
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS SettlementTimestamp,
        sh.IsCancelled,
        sh.CancellationReason,
        (SELECT TOP 1 Remarks FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayRemark,
        (SELECT TOP 1 Paymode FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayMode,
        (SELECT COUNT(*) FROM RestaurantOrderCur roc WHERE roc.OrderNumber = sh.BillNo) +
        (SELECT COUNT(*) FROM RestaurantOrder ro WHERE ro.OrderNumber = sh.BillNo) AS RocCount,
        (SELECT COUNT(*) FROM SettlementItemDetail sid WHERE sid.SettlementID = sh.SettlementID) AS SidCount
      FROM SettlementHeader sh
      WHERE sh.BillNo IN ('20261124-0322', '20261124-0323', '20261124-0324', '20261124-0325')
      ORDER BY sh.BillNo ASC
    `);

    console.table(res.recordset);

    const itemsRes = await pool.request().query(`
      SELECT sid.SettlementID, sid.DishName, sid.Qty, sid.Price, sh.BillNo
      FROM SettlementItemDetail sid
      JOIN SettlementHeader sh ON sid.SettlementID = sh.SettlementID
      WHERE sh.BillNo IN ('20261124-0322', '20261124-0325')
      ORDER BY sh.BillNo, sid.DishName
    `);
    console.log("\nItems in 0322 vs 0325:");
    console.table(itemsRes.recordset);

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

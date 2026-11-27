const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;

    const ghostBills = [
      '20261101-0008', '20261105-0040', '20261105-0076', '20261105-0153',
      '20261105-0246', '20261105-0277', '20261110-0138', '20261111-0247',
      '20261112-0249', '20261113-0129', '20261116-0219', '20261116-0304',
      '20261118-0172', '20261118-0193', '20261120-0041', '20261124-0325'
    ];

    const validBills = [
      '20261101-0007', '20261105-0039', '20261105-0075', '20261105-0152',
      '20261105-0245', '20261105-0276', '20261110-0137', '20261111-0246',
      '20261112-0248', '20261113-0128', '20261116-0218', '20261116-0297',
      '20261118-0171', '20261118-0192', '20261120-0040', '20261124-0322'
    ];

    const allBills = [...ghostBills, ...validBills];
    const quoted = allBills.map(b => `'${b}'`).join(',');

    // 1. SettlementHeader + PaymentDetail
    const shRes = await pool.request().query(`
      SELECT 
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS SettlementTimestamp,
        pd.Paymode,
        pd.Amount,
        pd.Remarks AS PayRemark,
        sh.IsCancelled
      FROM SettlementHeader sh
      LEFT JOIN PaymentDetail pd ON pd.RestaurantBillId = sh.SettlementID
      WHERE sh.BillNo IN (${quoted})
      ORDER BY sh.BillNo ASC
    `);

    // 2. RestaurantOrder & RestaurantOrderCur
    const roRes = await pool.request().query(`
      SELECT 'RestaurantOrder' AS SourceTable, OrderNumber, Tableno, TotalAmount 
      FROM RestaurantOrder WHERE OrderNumber IN (${quoted})
      UNION ALL
      SELECT 'RestaurantOrderCur' AS SourceTable, OrderNumber, Tableno, TotalAmount 
      FROM RestaurantOrderCur WHERE OrderNumber IN (${quoted})
    `);

    // 3. RestaurantOrderDetail & RestaurantOrderDetailCur
    const rodRes = await pool.request().query(`
      SELECT 'RestaurantOrderDetail' AS SourceTable, OrderNumber, DishName, Quantity, PricePerUnit 
      FROM RestaurantOrderDetail WHERE OrderNumber IN (${quoted})
      UNION ALL
      SELECT 'RestaurantOrderDetailCur' AS SourceTable, OrderNumber, DishName, Quantity, PricePerUnit 
      FROM RestaurantOrderDetailCur WHERE OrderNumber IN (${quoted})
    `);

    console.log("=== CROSS-CHECK REPORT FOR ALL 16 PAIRS ===");

    const shMap = {};
    shRes.recordset.forEach(r => shMap[r.BillNo] = r);

    const roMap = {};
    roRes.recordset.forEach(r => {
      if (!roMap[r.OrderNumber]) roMap[r.OrderNumber] = [];
      roMap[r.OrderNumber].push(r.SourceTable);
    });

    const rodMap = {};
    rodRes.recordset.forEach(r => {
      if (!rodMap[r.OrderNumber]) rodMap[r.OrderNumber] = [];
      rodMap[r.OrderNumber].push(r.DishName);
    });

    const report = [];

    for (let i = 0; i < ghostBills.length; i++) {
      const gBill = ghostBills[i];
      const vBill = validBills[i];

      const gSh = shMap[gBill] || {};
      const vSh = shMap[vBill] || {};

      const timeDiffMs = (new Date(gSh.SettlementTimestamp) - new Date(vSh.SettlementTimestamp));

      report.push({
        ValidBill: vBill,
        ValidTime: vSh.SettlementTimestamp ? vSh.SettlementTimestamp.substring(11) : '-',
        ValidOrder: (roMap[vBill] || []).join('+') || 'NONE',
        ValidItems: (rodMap[vBill] || []).length,
        ValidPay: `${vSh.PayRemark || vSh.Paymode}`,

        GhostBill: gBill,
        GhostTime: gSh.SettlementTimestamp ? gSh.SettlementTimestamp.substring(11) : '-',
        TimeGap: `${timeDiffMs}ms`,
        GhostOrder: (roMap[gBill] || []).join('+') || 'ZERO (None)',
        GhostItems: (rodMap[gBill] || []).length,
        GhostPay: `${gSh.PayRemark || gSh.Paymode}`,
        Amount: `$${Number(gSh.SysAmount).toFixed(2)}`,
        Table: gSh.TableNo,
        Cancelled: gSh.IsCancelled ? 'YES' : 'NO'
      });
    }

    console.table(report);
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

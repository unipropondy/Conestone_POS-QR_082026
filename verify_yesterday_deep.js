const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;

    const billsToCheck = [
      '20261126-0242', '20261126-0243',
      '20261126-0319', '20261126-0320', '20261126-0321', '20261126-0322', '20261126-0323', '20261126-0324', '20261126-0325',
      '20261126-0326', '20261126-0327'
    ];
    const quoted = billsToCheck.map(b => `'${b}'`).join(',');

    // 1. SettlementHeader
    const shRes = await pool.request().query(`
      SELECT 
        sh.SettlementID,
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS SettlementTimestamp,
        sh.CreatedBy,
        sh.IsCancelled
      FROM SettlementHeader sh
      WHERE sh.BillNo IN (${quoted})
      ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
    `);
    console.log("=== 1. SETTLEMENT HEADER ===");
    console.table(shRes.recordset);

    // 2. PaymentDetail
    const pdRes = await pool.request().query(`
      SELECT 
        sh.BillNo,
        pd.PaymentId,
        pd.Paymode,
        pd.Amount,
        pd.Remarks,
        CONVERT(VARCHAR(23), pd.CreatedOn, 121) AS PaymentTimestamp
      FROM SettlementHeader sh
      LEFT JOIN PaymentDetail pd ON pd.RestaurantBillId = sh.SettlementID
      WHERE sh.BillNo IN (${quoted})
      ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
    `);
    console.log("\n=== 2. PAYMENT DETAIL ===");
    console.table(pdRes.recordset);

    // 3. RestaurantOrderCur
    const roRes = await pool.request().query(`
      SELECT 
        roc.OrderNumber,
        roc.Tableno,
        roc.TotalAmount,
        CONVERT(VARCHAR(23), roc.CreatedOn, 121) AS OrderCreatedOn,
        CONVERT(VARCHAR(23), roc.OrderDateTime, 121) AS OrderDateTime
      FROM RestaurantOrderCur roc
      WHERE roc.OrderNumber IN (${quoted})
      ORDER BY roc.OrderNumber ASC
    `);
    console.log("\n=== 3. RESTAURANT ORDER CUR ===");
    console.table(roRes.recordset);

    // 4. RestaurantOrderDetailCur
    const rodRes = await pool.request().query(`
      SELECT 
        rodc.OrderNumber,
        rodc.DishName,
        rodc.Quantity,
        rodc.PricePerUnit,
        rodc.TotalDetailLineAmount,
        CONVERT(VARCHAR(23), rodc.CreatedOn, 121) AS ItemCreatedOn
      FROM RestaurantOrderDetailCur rodc
      WHERE rodc.OrderNumber IN (${quoted})
      ORDER BY rodc.OrderNumber ASC, rodc.DishName ASC
    `);
    console.log("\n=== 4. RESTAURANT ORDER DETAIL CUR ===");
    console.table(rodRes.recordset);

    // 5. SettlementItemDetail
    const sidRes = await pool.request().query(`
      SELECT 
        sh.BillNo,
        sid.DishName,
        sid.Qty,
        sid.Price,
        CONVERT(VARCHAR(23), sid.OrderDateTime, 121) AS SidTime
      FROM SettlementHeader sh
      LEFT JOIN SettlementItemDetail sid ON sid.SettlementID = sh.SettlementID
      WHERE sh.BillNo IN (${quoted})
      ORDER BY sh.BillNo ASC, sid.DishName ASC
    `);
    console.log("\n=== 5. SETTLEMENT ITEM DETAIL ===");
    console.table(sidRes.recordset);

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

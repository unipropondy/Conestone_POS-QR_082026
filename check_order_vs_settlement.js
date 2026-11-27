const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;
    const resBills = await pool.request().query(`
      SELECT 
        SettlementID, 
        BillNo, 
        TableNo, 
        SysAmount, 
        CONVERT(VARCHAR(19), LastSettlementDate, 120) AS ST, 
        IsCancelled,
        CancellationReason
      FROM SettlementHeader 
      WHERE BillNo >= '20261127-0230' AND BillNo <= '20261127-0242'
      ORDER BY BillNo ASC
    `);
    console.log("Settlements 0230-0242:", JSON.stringify(resBills.recordset, null, 2));

    const resRo = await pool.request().query(`
      SELECT 
        OrderNumber, 
        TableNumber, 
        TotalAmount, 
        CONVERT(VARCHAR(19), CreatedDate, 120) AS CD
      FROM RestaurantOrderCur 
      WHERE OrderNumber >= '20261127-0230' AND OrderNumber <= '20261127-0242'
      ORDER BY OrderNumber ASC
    `);
    console.log("RestaurantOrderCur 0230-0242:", JSON.stringify(resRo.recordset, null, 2));

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;

    const pdCols = await pool.request().query(`
      SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'PaymentDetail'
    `);
    console.log("PaymentDetail columns:", pdCols.recordset.map(c => c.COLUMN_NAME).join(', '));

    const sampleBills = [
      '20261127-0231', '20261127-0232', '20261127-0233',
      '20261127-0006', '20261127-0007', '20261127-0008', '20261127-0009',
      '20261127-0198', '20261127-0207', '20261127-0208', '20261127-0209', '20261127-0210'
    ];
    const quoted = sampleBills.map(b => `'${b}'`).join(',');

    const billsRes = await pool.request().query(`
      SELECT 
        sh.SettlementID,
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS SettlementTimestamp,
        (SELECT TOP 1 PayMode FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayMode
      FROM SettlementHeader sh
      WHERE sh.BillNo IN (${quoted})
      ORDER BY sh.BillNo ASC
    `);

    console.log("=== DETAILED BILL HEADERS ===");
    console.table(billsRes.recordset);

    const itemsRes = await pool.request().query(`
      SELECT 
        rod.OrderNumber,
        rod.ItemCode,
        rod.ItemDescription,
        rod.Qty,
        rod.Price,
        CONVERT(VARCHAR(23), rod.OrderDate, 121) AS ItemOrderDate
      FROM RestaurantOrderDetailCur rod
      WHERE rod.OrderNumber IN ('20261127-0231', '20261127-0232', '20261127-0233')
      ORDER BY rod.OrderNumber, rod.ItemDescription
    `);
    console.log("\n=== LINE ITEMS FOR 0231, 0232, 0233 ===");
    console.table(itemsRes.recordset);

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;

    const testOrders = [
      '20261127-0231', '20261127-0232', '20261127-0233',
      '20261127-0198', '20261127-0207', '20261127-0208', '20261127-0209', '20261127-0210',
      '20261127-0006', '20261127-0007', '20261127-0008', '20261127-0009',
      '20261127-0236'
    ];
    const quoted = testOrders.map(o => `'${o}'`).join(',');

    const ordersRes = await pool.request().query(`
      SELECT 
        roc.OrderNumber,
        roc.OrderId,
        roc.Tableno,
        roc.TotalAmount,
        CONVERT(VARCHAR(23), roc.CreatedOn, 121) AS CreatedOn,
        CONVERT(VARCHAR(23), roc.OrderDateTime, 121) AS OrderDateTime,
        CONVERT(VARCHAR(23), roc.TimeBilled, 121) AS TimeBilled,
        roc.TerminalCode,
        roc.StatusCode,
        roc.InformedKitchen
      FROM RestaurantOrderCur roc
      WHERE roc.OrderNumber IN (${quoted})
      ORDER BY roc.OrderNumber ASC
    `);

    console.log("=== RESTAURANT ORDER CUR (HEADER) ===");
    console.table(ordersRes.recordset);

    const detailsRes = await pool.request().query(`
      SELECT 
        rodc.OrderNumber,
        rodc.DishName,
        rodc.Quantity,
        rodc.PricePerUnit,
        rodc.TotalDetailLineAmount,
        CONVERT(VARCHAR(23), rodc.CreatedOn, 121) AS DetailCreatedOn,
        rodc.ModifiersJSON
      FROM RestaurantOrderDetailCur rodc
      WHERE rodc.OrderNumber IN (${quoted})
      ORDER BY rodc.OrderNumber ASC, rodc.DishName ASC
    `);

    console.log("\n=== RESTAURANT ORDER DETAIL CUR (ITEMS) ===");
    console.table(detailsRes.recordset);

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

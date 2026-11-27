const { poolPromise } = require('./backend/config/db');

async function check() {
  try {
    const pool = await poolPromise;
    const orders = await pool.request().query(`
      SELECT OrderNumber, TotalAmount, CreatedOn, CreatedBy, ModifiedOn, isOrderClosed, StatusCode, Tableno
      FROM RestaurantOrder
      WHERE OrderNumber IN ('20261127-0236', '20261127-0237', '20261127-0238', '20261127-0239')
      UNION ALL
      SELECT OrderNumber, TotalAmount, CreatedOn, CreatedBy, ModifiedOn, isOrderClosed, StatusCode, Tableno
      FROM RestaurantOrderCur
      WHERE OrderNumber IN ('20261127-0236', '20261127-0237', '20261127-0238', '20261127-0239')
    `);
    console.log('Orders:', JSON.stringify(orders.recordset, null, 2));

    const settlements = await pool.request().query(`
      SELECT SettlementId, BillNo, BillAmount, SettlementDate, CreatedBy, CashierId
      FROM SettlementHeader
      WHERE BillNo IN ('20261127-0236', '20261127-0237', '20261127-0238', '20261127-0239')
    `);
    console.log('Settlements:', JSON.stringify(settlements.recordset, null, 2));

    const items = await pool.request().query(`
      SELECT OrderId, OrderNumber, DishId, ItemName, Quantity, Amount, CreatedOn
      FROM RestaurantOrderDetail
      WHERE OrderNumber IN ('20261127-0236', '20261127-0237', '20261127-0238', '20261127-0239')
      UNION ALL
      SELECT OrderId, OrderNumber, DishId, ItemName, Quantity, Amount, CreatedOn
      FROM RestaurantOrderDetailCur
      WHERE OrderNumber IN ('20261127-0236', '20261127-0237', '20261127-0238', '20261127-0239')
    `);
    console.log('Items:', JSON.stringify(items.recordset, null, 2));

    process.exit(0);
  } catch (err) {
    console.error('DB error:', err.message);
    process.exit(1);
  }
}

check();

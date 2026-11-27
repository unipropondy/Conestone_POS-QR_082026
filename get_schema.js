const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;

    // 1. Get column names for both tables
    const rocCols = await pool.request().query(`
      SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'RestaurantOrderCur'
    `);
    console.log("RestaurantOrderCur columns:\n", rocCols.recordset.map(c => c.COLUMN_NAME).join(', '));

    const rodcCols = await pool.request().query(`
      SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'RestaurantOrderDetailCur'
    `);
    console.log("\nRestaurantOrderDetailCur columns:\n", rodcCols.recordset.map(c => c.COLUMN_NAME).join(', '));

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

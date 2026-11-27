const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;

    // Check if there are Hist tables for older days
    const tablesRes = await pool.request().query(`
      SELECT TABLE_NAME 
      FROM INFORMATION_SCHEMA.TABLES 
      WHERE TABLE_NAME LIKE 'RestaurantOrder%' OR TABLE_NAME LIKE 'Settlement%'
    `);
    console.log("Relevant tables:", tablesRes.recordset.map(t => t.TABLE_NAME).join(', '));

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

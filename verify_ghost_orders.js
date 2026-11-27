const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;

    // Check if 0232 or 0233 exist in RestaurantOrderCur at all
    const checkRo = await pool.request().query(`
      SELECT OrderNumber FROM RestaurantOrderCur 
      WHERE OrderNumber IN ('20261127-0232', '20261127-0233', '20261127-0207', '20261127-0208', '20261127-0209', '20261127-0210', '20261127-0007', '20261127-0008', '20261127-0009')
    `);
    console.log("Found in RestaurantOrderCur:", checkRo.recordset);

    // Check RestaurantOrderDetailCur
    const checkRod = await pool.request().query(`
      SELECT OrderNumber, COUNT(*) as ItemCount FROM RestaurantOrderDetailCur 
      WHERE OrderNumber IN ('20261127-0231', '20261127-0232', '20261127-0233', '20261127-0198', '20261127-0207', '20261127-0208')
      GROUP BY OrderNumber
    `);
    console.log("Item Counts in RestaurantOrderDetailCur:\n", checkRod.recordset);

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;
    const res = await pool.request().query(`
      SELECT 
        SettlementID, 
        BillNo, 
        TableNo, 
        SysAmount, 
        CONVERT(VARCHAR(19), LastSettlementDate, 120) AS ST, 
        CreatedBy,
        IsCancelled,
        CancellationReason
      FROM SettlementHeader 
      WHERE BillNo LIKE '%0236%' 
         OR BillNo LIKE '%0237%' 
         OR BillNo LIKE '%0238%' 
         OR BillNo LIKE '%0239%'
      ORDER BY BillNo ASC
    `);
    console.log("Results:", JSON.stringify(res.recordset, null, 2));
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

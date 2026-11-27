const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;

    const sampleBills = [
      '20261127-0231', '20261127-0232', '20261127-0233',
      '20261127-0198', '20261127-0207', '20261127-0208', '20261127-0209', '20261127-0210'
    ];
    const quoted = sampleBills.map(b => `'${b}'`).join(',');

    const billsRes = await pool.request().query(`
      SELECT 
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS SettlementTimestamp,
        pd.Paymode,
        pd.Amount,
        pd.ReferenceNumber,
        pd.Remarks
      FROM SettlementHeader sh
      LEFT JOIN PaymentDetail pd ON pd.RestaurantBillId = sh.SettlementID
      WHERE sh.BillNo IN (${quoted})
      ORDER BY sh.BillNo ASC
    `);

    console.table(billsRes.recordset);
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

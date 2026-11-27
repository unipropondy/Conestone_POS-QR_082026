const { poolPromise } = require('./backend/config/db');
const fs = require('fs');

(async () => {
  try {
    const pool = await poolPromise;
    const auditData = JSON.parse(fs.readFileSync('two_days_audit.json', 'utf8'));

    const allGhostBills = [
      ...auditData.yesterday.ghostBills,
      ...auditData.today.ghostBills
    ];

    const ghostIds = allGhostBills.map(g => `'${g.settlementId}'`).join(',');
    const ghostBillNos = allGhostBills.map(g => `'${g.ghostBillNo}'`).join(',');

    // Check presence in related tables
    const tablesToCheck = [
      { name: 'SettlementHeader', key: 'SettlementID' },
      { name: 'RestaurantInvoice', key: 'RestaurantBillId' },
      { name: 'RestaurantInvoiceCur', key: 'RestaurantBillId' },
      { name: 'SettlementTotalSales', key: 'SettlementID' },
      { name: 'SettlementDetail', key: 'SettlementId' },
      { name: 'SettlementTranDetail', key: 'SettlementID' },
      { name: 'SettlementCreditSales', key: 'SettlementID' },
      { name: 'SettlementDiscountDetail', key: 'SettlementId' },
      { name: 'PaymentDetail', key: 'RestaurantBillId' },
      { name: 'SettlementItemDetail', key: 'SettlementID' }
    ];

    console.log("Checking record counts in each settlement table for the 109 ghost bills...");
    const counts = {};

    for (const t of tablesToCheck) {
      try {
        const r = await pool.request().query(`
          SELECT COUNT(*) AS cnt FROM [${t.name}] WHERE [${t.key}] IN (${ghostIds})
        `);
        counts[t.name] = r.recordset[0].cnt;
      } catch (err) {
        counts[t.name] = `Error: ${err.message}`;
      }
    }

    console.table(counts);

    // Also check foreign key constraints on SettlementHeader
    const fkRes = await pool.request().query(`
      SELECT 
        fk.name AS FK_name,
        OBJECT_NAME(fk.parent_object_id) AS TableName,
        COL_NAME(fc.parent_object_id, fc.parent_column_id) AS ColumnName,
        OBJECT_NAME(fk.referenced_object_id) AS ReferencedTable
      FROM sys.foreign_keys AS fk
      INNER JOIN sys.foreign_key_columns AS fc 
        ON fk.object_id = fc.constraint_object_id
      WHERE OBJECT_NAME(fk.referenced_object_id) IN ('SettlementHeader', 'RestaurantInvoice')
    `);
    console.log("\nForeign Key Constraints referencing SettlementHeader / RestaurantInvoice:");
    console.table(fkRes.recordset);

    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

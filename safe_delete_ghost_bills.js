const { poolPromise, sql } = require('./backend/config/db');
const fs = require('fs');

(async () => {
  try {
    const pool = await poolPromise;
    console.log("Connected to database for safe ghost bill deletion.");

    // Load verified ghost bills
    const auditData = JSON.parse(fs.readFileSync('double_check_verified.json', 'utf8'));
    const ghostBills = [
      ...auditData.yesterday.ghostList,
      ...auditData.today.ghostList
    ];

    console.log(`Loaded ${ghostBills.length} verified ghost duplicate bills.`);

    const ghostIds = ghostBills.map(g => `'${g.ghostSettlementId}'`).join(',');
    const ghostBillNos = ghostBills.map(g => `'${g.ghostBillNo}'`).join(',');

    // ==========================================
    // STEP 1: BACKUP ALL ROWS TO DISK FIRST
    // ==========================================
    console.log("\n[STEP 1/4] Backing up all records from 9 tables to local JSON file...");

    const backupData = {
      backupDate: new Date().toISOString(),
      ghostCount: ghostBills.length,
      ghostBillNos: ghostBills.map(g => g.ghostBillNo),
      tables: {}
    };

    const tablesToBackup = [
      { name: 'SettlementHeader', key: 'SettlementID' },
      { name: 'RestaurantInvoice', key: 'RestaurantBillId' },
      { name: 'RestaurantInvoiceCur', key: 'RestaurantBillId' },
      { name: 'SettlementTotalSales', key: 'SettlementID' },
      { name: 'SettlementDetail', key: 'SettlementId' },
      { name: 'SettlementTranDetail', key: 'SettlementID' },
      { name: 'SettlementDiscountDetail', key: 'SettlementId' },
      { name: 'PaymentDetail', key: 'RestaurantBillId' },
      { name: 'SettlementItemDetail', key: 'SettlementID' }
    ];

    for (const t of tablesToBackup) {
      const q = await pool.request().query(`SELECT * FROM [${t.name}] WHERE [${t.key}] IN (${ghostIds})`);
      backupData.tables[t.name] = q.recordset || [];
      console.log(`  Backed up [${t.name}]: ${q.recordset.length} rows`);
    }

    fs.writeFileSync('ghost_bills_backup_20261127.json', JSON.stringify(backupData, null, 2));
    console.log("✅ Backup successfully saved to ghost_bills_backup_20261127.json");

    // ==========================================
    // STEP 2: SAFETY CHECK - ENSURE NO VALID BILLS ARE IN THE LIST
    // ==========================================
    console.log("\n[STEP 2/4] Verifying safety: Ensuring 0 kitchen orders are touched...");
    const safetyCheck = await pool.request().query(`
      SELECT OrderNumber FROM RestaurantOrderCur WHERE OrderNumber IN (${ghostBillNos})
    `);

    if (safetyCheck.recordset && safetyCheck.recordset.length > 0) {
      throw new Error(`ABORT! Safety check failed: Found ${safetyCheck.recordset.length} bills in RestaurantOrderCur!`);
    }
    console.log("✅ Safety check passed: 0 bills exist in RestaurantOrderCur.");

    // ==========================================
    // STEP 3: EXECUTE TRANSACTIONAL DELETION
    // ==========================================
    console.log("\n[STEP 3/4] Starting SQL Transaction for deletion...");
    const transaction = new sql.Transaction(pool);
    await transaction.begin();

    try {
      const req = transaction.request();

      console.log("  Deleting from child settlement details...");
      const d1 = await req.query(`DELETE FROM SettlementItemDetail WHERE SettlementID IN (${ghostIds})`);
      console.log(`    Deleted SettlementItemDetail: ${d1.rowsAffected[0]} rows`);

      const d2 = await req.query(`DELETE FROM PaymentDetail WHERE RestaurantBillId IN (${ghostIds})`);
      console.log(`    Deleted PaymentDetail: ${d2.rowsAffected[0]} rows`);

      const d3 = await req.query(`DELETE FROM SettlementTotalSales WHERE SettlementID IN (${ghostIds})`);
      console.log(`    Deleted SettlementTotalSales: ${d3.rowsAffected[0]} rows`);

      const d4 = await req.query(`DELETE FROM SettlementDetail WHERE SettlementId IN (${ghostIds})`);
      console.log(`    Deleted SettlementDetail: ${d4.rowsAffected[0]} rows`);

      const d5 = await req.query(`DELETE FROM SettlementTranDetail WHERE SettlementID IN (${ghostIds})`);
      console.log(`    Deleted SettlementTranDetail: ${d5.rowsAffected[0]} rows`);

      const d6 = await req.query(`DELETE FROM SettlementDiscountDetail WHERE SettlementId IN (${ghostIds})`);
      console.log(`    Deleted SettlementDiscountDetail: ${d6.rowsAffected[0]} rows`);

      const d7 = await req.query(`DELETE FROM SettlementCreditSales WHERE SettlementID IN (${ghostIds})`);
      console.log(`    Deleted SettlementCreditSales: ${d7.rowsAffected[0]} rows`);

      console.log("  Deleting from Invoice tables...");
      const d8 = await req.query(`DELETE FROM RestaurantInvoice WHERE RestaurantBillId IN (${ghostIds})`);
      console.log(`    Deleted RestaurantInvoice: ${d8.rowsAffected[0]} rows`);

      const d9 = await req.query(`DELETE FROM RestaurantInvoiceCur WHERE RestaurantBillId IN (${ghostIds})`);
      console.log(`    Deleted RestaurantInvoiceCur: ${d9.rowsAffected[0]} rows`);

      console.log("  Deleting from SettlementHeader...");
      const d10 = await req.query(`DELETE FROM SettlementHeader WHERE SettlementID IN (${ghostIds})`);
      console.log(`    Deleted SettlementHeader: ${d10.rowsAffected[0]} rows`);

      if (d10.rowsAffected[0] !== ghostBills.length) {
        throw new Error(`Expected to delete ${ghostBills.length} headers, but deleted ${d10.rowsAffected[0]}! Rolling back.`);
      }

      await transaction.commit();
      console.log("✅ TRANSACTION COMMITTED SUCCESSFULLY!");
    } catch (txErr) {
      console.error("❌ Error during transaction, rolling back...", txErr);
      await transaction.rollback();
      throw txErr;
    }

    // ==========================================
    // STEP 4: POST-DELETION VERIFICATION
    // ==========================================
    console.log("\n[STEP 4/4] Verifying post-deletion database state...");
    const postCheck = await pool.request().query(`
      SELECT COUNT(*) AS remainingGhostCount 
      FROM SettlementHeader 
      WHERE SettlementID IN (${ghostIds})
    `);
    console.log(`  Remaining ghost bills in SettlementHeader: ${postCheck.recordset[0].remainingGhostCount}`);

    // Verify valid bills remain intact
    const validSampleBills = ['20261127-0236', '20261127-0231', '20261127-0198', '20261126-0242', '20261126-0319', '20261126-0326'];
    const validQuoted = validSampleBills.map(b => `'${b}'`).join(',');
    const validCheck = await pool.request().query(`
      SELECT BillNo, TableNo, SysAmount FROM SettlementHeader WHERE BillNo IN (${validQuoted})
    `);
    console.log("  Valid primary bills verified intact in SettlementHeader:");
    console.table(validCheck.recordset);

    console.log("\n========================================================");
    console.log(`SUCCESS: All ${ghostBills.length} ghost duplicate records cleaned cleanly.`);
    console.log("========================================================");

    process.exit(0);
  } catch (err) {
    console.error("FATAL ERROR:", err);
    process.exit(1);
  }
})();

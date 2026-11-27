const { poolPromise, sql } = require('./backend/config/db');

async function checkTodayDuplicates() {
  try {
    const pool = await poolPromise;
    console.log('✅ Connected to database. Querying today\'s settlements...');

    // 1. Get all settlements created today
    const res = await pool.request().query(`
      SELECT 
        sh.SettlementID,
        sh.BillNo,
        sh.TableNo,
        sh.OrderType,
        sh.SysAmount,
        sh.SubTotal,
        sh.CreatedBy,
        sh.IsCancelled,
        sh.CancellationReason,
        CONVERT(VARCHAR(19), sh.LastSettlementDate, 120) AS SettlementTime,
        (SELECT TOP 1 PayMode FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayMode
      FROM SettlementHeader sh
      WHERE sh.BillNo LIKE '20261127%'
         OR CAST(sh.LastSettlementDate AS DATE) = '2026-11-27'
         OR CAST(sh.start_date AS DATE) = '2026-11-27'
      ORDER BY sh.BillNo ASC
    `);

    const records = res.recordset || [];
    console.log(`\n======================================================`);
    console.log(`TOTAL SETTLEMENTS FOUND FOR TODAY: ${records.length}`);
    console.log(`======================================================\n`);

    // Group by TableNo + SysAmount + PayMode to find potential duplicate clusters
    const clusters = {};
    for (const r of records) {
      const key = `${r.TableNo || 'UNKNOWN'}_$${Number(r.SysAmount).toFixed(2)}_${r.PayMode || 'UNKNOWN'}`;
      if (!clusters[key]) clusters[key] = [];
      clusters[key].push(r);
    }

    console.log('--- POTENTIAL DUPLICATE CLUSTERS (Same Table, Same Amount, Same PayMode) ---');
    let duplicateClustersFound = 0;
    for (const [key, group] of Object.entries(clusters)) {
      if (group.length > 1) {
        duplicateClustersFound++;
        console.log(`\n⚠️  Cluster [${key}]: ${group.length} records`);
        group.forEach(g => {
          console.log(`   BillNo: ${g.BillNo} | Time: ${g.SettlementTime} | Table: ${g.TableNo} | Amount: $${g.SysAmount} | Cancelled: ${g.IsCancelled ? 'YES (' + g.CancellationReason + ')' : 'NO'}`);
        });
      }
    }

    if (duplicateClustersFound === 0) {
      console.log('✅ No duplicate clusters found today!');
    }

    console.log('\n--- ALL SETTLEMENTS TODAY ---');
    records.forEach(r => {
      console.log(`Bill: ${r.BillNo.padEnd(14)} | Table: ${(r.TableNo || '-').padEnd(8)} | Mode: ${(r.PayMode || '-').padEnd(16)} | Amt: $${Number(r.SysAmount).toFixed(2).padStart(6)} | Time: ${r.SettlementTime} | Cancelled: ${r.IsCancelled ? 'YES' : 'NO'}`);
    });

    process.exit(0);
  } catch (err) {
    console.error('❌ Error checking database:', err.message);
    process.exit(1);
  }
}

checkTodayDuplicates();

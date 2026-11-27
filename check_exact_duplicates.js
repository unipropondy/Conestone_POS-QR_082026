const { poolPromise, sql } = require('./backend/config/db');

async function checkExactTimeDuplicates() {
  try {
    const pool = await poolPromise;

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
        sh.LastSettlementDate,
        (SELECT TOP 1 PayMode FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayMode
      FROM SettlementHeader sh
      WHERE sh.BillNo LIKE '20261127%'
         OR CAST(sh.LastSettlementDate AS DATE) = '2026-11-27'
      ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
    `);

    const records = res.recordset || [];
    
    // Detect burst duplicates: same TableNo, same SysAmount, created within 10 seconds of previous
    const duplicateGroups = [];
    let currentGroup = [];

    for (let i = 0; i < records.length; i++) {
      const cur = records[i];
      if (currentGroup.length === 0) {
        currentGroup.push(cur);
      } else {
        const first = currentGroup[0];
        const prev = currentGroup[currentGroup.length - 1];
        const timeDiffSec = (new Date(cur.LastSettlementDate) - new Date(prev.LastSettlementDate)) / 1000;
        
        const sameTable = (cur.TableNo || '').trim() === (first.TableNo || '').trim();
        const sameAmount = Number(cur.SysAmount).toFixed(2) === Number(first.SysAmount).toFixed(2);
        
        if (sameTable && sameAmount && timeDiffSec <= 15) {
          currentGroup.push(cur);
        } else {
          if (currentGroup.length > 1) {
            duplicateGroups.push([...currentGroup]);
          }
          currentGroup = [cur];
        }
      }
    }
    if (currentGroup.length > 1) {
      duplicateGroups.push([...currentGroup]);
    }

    console.log(`\n======================================================`);
    console.log(`FOUND ${duplicateGroups.length} BURST DUPLICATE INCIDENTS TODAY`);
    console.log(`======================================================\n`);

    let totalExtraBills = 0;
    let totalExtraAmount = 0;

    duplicateGroups.forEach((group, idx) => {
      const valid = group[0];
      const duplicates = group.slice(1);
      const extraAmt = duplicates.reduce((sum, d) => sum + Number(d.SysAmount), 0);
      totalExtraBills += duplicates.length;
      totalExtraAmount += extraAmt;

      console.log(`Incident #${idx + 1}: Table ${valid.TableNo || 'Direct'} | Amount: $${valid.SysAmount} | Valid: ${valid.BillNo} (${valid.SettlementTime})`);
      duplicates.forEach(d => {
        console.log(`   ❌ DUPLICATE BILL: ${d.BillNo} (${d.SettlementTime}) | Cancelled: ${d.IsCancelled ? 'YES' : 'NO'}`);
      });
      console.log(`   --> ${duplicates.length} extra duplicates totaling +$${extraAmt.toFixed(2)}\n`);
    });

    console.log(`======================================================`);
    console.log(`TOTAL EXTRA DUPLICATE BILLS TODAY: ${totalExtraBills}`);
    console.log(`TOTAL INFLATED AMOUNT IN SALES TODAY: $${totalExtraAmount.toFixed(2)}`);
    console.log(`======================================================`);

    process.exit(0);
  } catch (err) {
    console.error('❌ Error checking database:', err.message);
    process.exit(1);
  }
}

checkExactTimeDuplicates();

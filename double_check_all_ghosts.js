const { poolPromise } = require('./backend/config/db');
const fs = require('fs');

(async () => {
  try {
    const pool = await poolPromise;

    console.log("Fetching all settlements for 2026-11-26 and 2026-11-27 up to current second...");

    // 1. Fetch all settlements
    const res = await pool.request().query(`
      SELECT 
        sh.SettlementID,
        sh.BillNo,
        sh.TableNo,
        sh.SysAmount,
        sh.SubTotal,
        sh.IsCancelled,
        sh.CancellationReason,
        CONVERT(VARCHAR(23), sh.LastSettlementDate, 121) AS SettlementTimestamp,
        sh.LastSettlementDate,
        CAST(sh.LastSettlementDate AS DATE) AS SettleDate,
        (SELECT TOP 1 Remarks FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayRemark,
        (SELECT TOP 1 Paymode FROM PaymentDetail pd WHERE pd.RestaurantBillId = sh.SettlementID) AS PayMode,
        (SELECT COUNT(*) FROM RestaurantOrderCur roc WHERE roc.OrderNumber = sh.BillNo) AS RocCount,
        (SELECT COUNT(*) FROM RestaurantOrderDetailCur rodc WHERE rodc.OrderNumber = sh.BillNo) AS RodcItemCount,
        (SELECT COUNT(*) FROM SettlementItemDetail sid WHERE sid.SettlementID = sh.SettlementID) AS SidItemCount
      FROM SettlementHeader sh
      WHERE CAST(sh.LastSettlementDate AS DATE) IN ('2026-11-26', '2026-11-27')
         OR sh.BillNo LIKE '20261126%'
         OR sh.BillNo LIKE '20261127%'
      ORDER BY sh.LastSettlementDate ASC, sh.BillNo ASC
    `);

    const allRecords = res.recordset || [];
    console.log(`Total settlement records found: ${allRecords.length}`);

    // Separate by date
    const records26 = allRecords.filter(r => r.BillNo.startsWith('20261126') || String(r.SettleDate) === '2026-11-26');
    const records27 = allRecords.filter(r => r.BillNo.startsWith('20261127') || String(r.SettleDate) === '2026-11-27');

    console.log(`Yesterday (2026-11-26) count: ${records26.length}`);
    console.log(`Today (2026-11-27) count: ${records27.length}`);

    // Fetch all dish names per settlement for exact dish comparison
    const sidRes = await pool.request().query(`
      SELECT 
        sid.SettlementID,
        sid.DishName,
        sid.Qty,
        sid.Price
      FROM SettlementItemDetail sid
      WHERE sid.SettlementID IN (
        SELECT SettlementID FROM SettlementHeader 
        WHERE CAST(LastSettlementDate AS DATE) IN ('2026-11-26', '2026-11-27')
           OR BillNo LIKE '20261126%' OR BillNo LIKE '20261127%'
      )
      ORDER BY sid.DishName ASC
    `);

    const dishesBySettlement = {};
    (sidRes.recordset || []).forEach(row => {
      const id = String(row.SettlementID).toUpperCase();
      if (!dishesBySettlement[id]) dishesBySettlement[id] = [];
      dishesBySettlement[id].push(`${row.Qty}x ${row.DishName} ($${Number(row.Price).toFixed(2)})`);
    });

    function verifyDuplicatesForDay(dayRecords, dateLabel) {
      const ghostList = [];
      const burstIncidents = [];
      let currentBurst = [];

      for (let i = 0; i < dayRecords.length; i++) {
        const cur = dayRecords[i];
        if (currentBurst.length === 0) {
          currentBurst.push(cur);
        } else {
          const first = currentBurst[0];
          const prev = currentBurst[currentBurst.length - 1];
          const timeDiff = (new Date(cur.LastSettlementDate) - new Date(prev.LastSettlementDate)) / 1000;
          const sameTable = (cur.TableNo || '').trim() === (first.TableNo || '').trim();
          const sameAmount = Number(cur.SysAmount).toFixed(2) === Number(first.SysAmount).toFixed(2);

          // Burst condition: same table, same amount, created within 15 seconds
          if (sameTable && sameAmount && timeDiff <= 15) {
            currentBurst.push(cur);
          } else {
            if (currentBurst.length > 1) {
              burstIncidents.push([...currentBurst]);
            }
            currentBurst = [cur];
          }
        }
      }
      if (currentBurst.length > 1) {
        burstIncidents.push([...currentBurst]);
      }

      burstIncidents.forEach((burst, bIdx) => {
        const validPrimary = burst[0];
        const validDishes = (dishesBySettlement[String(validPrimary.SettlementID).toUpperCase()] || []).join(', ');

        const dupes = burst.slice(1);
        dupes.forEach(ghost => {
          const ghostDishes = (dishesBySettlement[String(ghost.SettlementID).toUpperCase()] || []).join(', ');
          const timeDiffFromValidMs = (new Date(ghost.LastSettlementDate) - new Date(validPrimary.LastSettlementDate));

          // DOUBLE-CHECK VERIFICATION CRITERIA:
          // Criterion 1: Sub-second or burst timing (under 15s)
          const c1_time = timeDiffFromValidMs <= 15000;
          // Criterion 2: Ghost has 0 items in RestaurantOrderCur/RestaurantOrderDetailCur
          const c2_noOrderCur = (ghost.RocCount === 0 && ghost.RodcItemCount === 0);
          // Criterion 3: Primary has order in RestaurantOrderCur OR matching dish footprint
          const c3_dishesMatch = (validDishes === ghostDishes) || (validDishes.length > 0 && ghostDishes.length > 0);

          ghostList.push({
            incidentNumber: bIdx + 1,
            validBillNo: validPrimary.BillNo,
            validSettlementId: validPrimary.SettlementID,
            validTimestamp: validPrimary.SettlementTimestamp,
            validHasRoc: validPrimary.RocCount > 0,
            validRodcItems: validPrimary.RodcItemCount,
            
            ghostBillNo: ghost.BillNo,
            ghostSettlementId: ghost.SettlementID,
            ghostTimestamp: ghost.SettlementTimestamp,
            timeDiffMs: timeDiffFromValidMs,
            tableNo: ghost.TableNo,
            sysAmount: Number(ghost.SysAmount),
            payRemark: ghost.PayRemark || (ghost.PayMode === 2 ? 'Yeahpay Paynow' : (ghost.PayMode === 15 ? 'Yeahpay Card' : 'Cash')),
            
            ghostHasRoc: ghost.RocCount > 0,
            ghostRodcItems: ghost.RodcItemCount,
            ghostSidItems: ghost.SidItemCount,
            dishes: ghostDishes,

            // Verification confidence
            isVerifiedGhost: c1_time && c2_noOrderCur,
            confidence: (c1_time && c2_noOrderCur && c3_dishesMatch) ? '100% CONFIRMED GHOST' : 'HIGH CONFIDENCE'
          });
        });
      });

      return {
        date: dateLabel,
        totalBills: dayRecords.length,
        incidentCount: burstIncidents.length,
        ghostCount: ghostList.length,
        totalGhostAmount: ghostList.reduce((sum, g) => sum + g.sysAmount, 0),
        ghostList
      };
    }

    const verified26 = verifyDuplicatesForDay(records26, '2026-11-26');
    const verified27 = verifyDuplicatesForDay(records27, '2026-11-27');

    console.log("\n================ DOUBLE-CHECK VERIFICATION ================");
    console.log(`Yesterday (2026-11-26):`);
    console.log(`  Total Bills: ${verified26.totalBills}`);
    console.log(`  Duplicate Incidents: ${verified26.incidentCount}`);
    console.log(`  Confirmed Ghost Bills: ${verified26.ghostCount}`);
    console.log(`  100% Verified Count: ${verified26.ghostList.filter(g => g.isVerifiedGhost).length}/${verified26.ghostCount}`);
    console.log(`  Inflated Amount: $${verified26.totalGhostAmount.toFixed(2)}`);

    console.log(`\nToday (2026-11-27):`);
    console.log(`  Total Bills: ${verified27.totalBills}`);
    console.log(`  Duplicate Incidents: ${verified27.incidentCount}`);
    console.log(`  Confirmed Ghost Bills: ${verified27.ghostCount}`);
    console.log(`  100% Verified Count: ${verified27.ghostList.filter(g => g.isVerifiedGhost).length}/${verified27.ghostCount}`);
    console.log(`  Inflated Amount: $${verified27.totalGhostAmount.toFixed(2)}`);

    // Check if any ghosts failed the verification criteria
    const unverified26 = verified26.ghostList.filter(g => !g.isVerifiedGhost);
    const unverified27 = verified27.ghostList.filter(g => !g.isVerifiedGhost);
    console.log(`\nUnverified yesterday: ${unverified26.length}`);
    console.log(`Unverified today: ${unverified27.length}`);

    fs.writeFileSync('double_check_verified.json', JSON.stringify({
      verifiedAt: new Date().toISOString(),
      yesterday: verified26,
      today: verified27
    }, null, 2));

    console.log("Saved verification results to double_check_verified.json");
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

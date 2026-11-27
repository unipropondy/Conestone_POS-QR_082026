const { poolPromise } = require('./backend/config/db');

(async () => {
  try {
    const pool = await poolPromise;
    const res = await pool.request().query(`
      SELECT TABLE_NAME, COLUMN_NAME 
      FROM INFORMATION_SCHEMA.COLUMNS 
      WHERE DATA_TYPE IN ('varchar', 'nvarchar', 'char', 'nchar')
        AND TABLE_NAME NOT LIKE 'sys%'
    `);
    
    console.log("Searching tables for 20261127-0237...");
    const tables = {};
    for (const row of res.recordset) {
      if (!tables[row.TABLE_NAME]) tables[row.TABLE_NAME] = [];
      tables[row.TABLE_NAME].push(row.COLUMN_NAME);
    }

    for (const [table, cols] of Object.entries(tables)) {
      const whereClauses = cols.map(c => `[${c}] LIKE '%0237%'`).join(' OR ');
      try {
        const check = await pool.request().query(`SELECT TOP 5 * FROM [${table}] WHERE ${whereClauses}`);
        if (check.recordset && check.recordset.length > 0) {
          const match = check.recordset.filter(r => JSON.stringify(r).includes('20261127-0237'));
          if (match.length > 0) {
            console.log(`FOUND in table [${table}]:`, match);
          }
        }
      } catch (e) {
        // skip tables with errors
      }
    }
    console.log("Search finished.");
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
})();

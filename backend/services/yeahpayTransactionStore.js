const { sql } = require('../config/db');

let tableEnsured = false;

async function ensureYeahPayTable(pool) {
    if (tableEnsured) return;
    try {
        await pool.request().query(`
            IF OBJECT_ID('dbo.YeahPayTransactions', 'U') IS NULL
            BEGIN
                CREATE TABLE [dbo].[YeahPayTransactions] (
                    [Id] INT IDENTITY(1,1) PRIMARY KEY,
                    [BizOrderId] NVARCHAR(100) NOT NULL UNIQUE,
                    [TableId] NVARCHAR(100) NULL,
                    [OrderId] NVARCHAR(100) NULL,
                    [SettlementId] UNIQUEIDENTIFIER NULL,
                    [PayMode] NVARCHAR(50) NOT NULL,
                    [PayModeId] INT NULL,
                    [Action] NVARCHAR(50) NOT NULL,
                    [DeviceSN] NVARCHAR(100) NULL,
                    [Amount] DECIMAL(18, 2) NOT NULL,
                    [Status] NVARCHAR(20) NOT NULL DEFAULT 'PENDING',
                    [GatewayReferenceNo] NVARCHAR(100) NULL,
                    [ResponseCode] INT NULL,
                    [ResponseMsg] NVARCHAR(500) NULL,
                    [ResponsePayload] NVARCHAR(MAX) NULL,
                    [IsSettled] BIT NOT NULL DEFAULT 0,
                    [CreatedAt] DATETIME NOT NULL DEFAULT GETDATE(),
                    [UpdatedAt] DATETIME NOT NULL DEFAULT GETDATE()
                );
                CREATE INDEX IX_YeahPayTransactions_Lookup
                    ON [dbo].[YeahPayTransactions] ([TableId], [OrderId], [IsSettled], [CreatedAt] DESC);
            END
        `);
        tableEnsured = true;
    } catch (err) {
        console.warn('⚠️ [YeahPayStore] ensureYeahPayTable warning:', err.message);
    }
}

async function createPendingTransaction(pool, {
    bizOrderId,
    tableId = null,
    orderId = null,
    payMode,
    payModeId = null,
    action,
    deviceSn = null,
    amount
}) {
    await ensureYeahPayTable(pool);
    await pool.request()
        .input('BizOrderId', sql.NVarChar(100), String(bizOrderId))
        .input('TableId', sql.NVarChar(100), tableId ? String(tableId) : null)
        .input('OrderId', sql.NVarChar(100), orderId ? String(orderId) : null)
        .input('PayMode', sql.NVarChar(50), String(payMode))
        .input('PayModeId', sql.Int, payModeId != null ? Number(payModeId) : null)
        .input('Action', sql.NVarChar(50), String(action))
        .input('DeviceSN', sql.NVarChar(100), deviceSn ? String(deviceSn) : null)
        .input('Amount', sql.Decimal(18, 2), Number(amount))
        .query(`
            IF NOT EXISTS (SELECT 1 FROM [dbo].[YeahPayTransactions] WHERE BizOrderId = @BizOrderId)
            BEGIN
                INSERT INTO [dbo].[YeahPayTransactions] (
                    BizOrderId, TableId, OrderId, PayMode, PayModeId, Action, DeviceSN, Amount, Status, IsSettled, CreatedAt, UpdatedAt
                ) VALUES (
                    @BizOrderId, @TableId, @OrderId, @PayMode, @PayModeId, @Action, @DeviceSN, @Amount, 'PENDING', 0, GETDATE(), GETDATE()
                );
            END
        `);
}

async function updateTransactionResult(pool, {
    bizOrderId,
    status,
    gatewayReferenceNo = null,
    responseCode = null,
    responseMsg = null,
    responsePayload = null,
    deviceSn = null,
    payModeId = null,
    amount = null,
    action = null
}) {
    await ensureYeahPayTable(pool);
    await pool.request()
        .input('BizOrderId', sql.NVarChar(100), String(bizOrderId))
        .input('Status', sql.NVarChar(20), String(status))
        .input('GatewayReferenceNo', sql.NVarChar(100), gatewayReferenceNo ? String(gatewayReferenceNo) : null)
        .input('ResponseCode', sql.Int, responseCode != null ? Number(responseCode) : null)
        .input('ResponseMsg', sql.NVarChar(500), responseMsg ? String(responseMsg).slice(0, 500) : null)
        .input('ResponsePayload', sql.NVarChar(sql.MAX), responsePayload ? (typeof responsePayload === 'string' ? responsePayload : JSON.stringify(responsePayload)) : null)
        .query(`
            UPDATE [dbo].[YeahPayTransactions]
            SET Status = @Status,
                GatewayReferenceNo = COALESCE(@GatewayReferenceNo, GatewayReferenceNo),
                ResponseCode = COALESCE(@ResponseCode, ResponseCode),
                ResponseMsg = COALESCE(@ResponseMsg, ResponseMsg),
                ResponsePayload = COALESCE(@ResponsePayload, ResponsePayload),
                UpdatedAt = GETDATE()
            WHERE BizOrderId = @BizOrderId
        `);

    // Audit to PaymentGatewayTransactions if present
    try {
        await pool.request()
            .input('PayModeId', sql.Int, payModeId != null ? Number(payModeId) : null)
            .input('DeviceSN', sql.NVarChar(100), deviceSn ? String(deviceSn) : '')
            .input('RequestPayload', sql.NVarChar(sql.MAX), JSON.stringify({ bizOrderId, action, amount }))
            .input('ResponsePayload', sql.NVarChar(sql.MAX), responsePayload ? (typeof responsePayload === 'string' ? responsePayload : JSON.stringify(responsePayload)) : '')
            .input('ResponseCode', sql.Int, responseCode != null ? Number(responseCode) : -1)
            .input('ResponseMsg', sql.NVarChar(500), responseMsg ? String(responseMsg).slice(0, 500) : '')
            .input('Status', sql.NVarChar(20), String(status))
            .query(`
                IF OBJECT_ID('PaymentGatewayTransactions', 'U') IS NOT NULL
                BEGIN
                    INSERT INTO PaymentGatewayTransactions (
                        PayModeId, DeviceSN, RequestPayload, ResponsePayload, ResponseCode, ResponseMsg, Status, RequestTime, ResponseTime
                    ) VALUES (
                        @PayModeId, @DeviceSN, @RequestPayload, @ResponsePayload, @ResponseCode, @ResponseMsg, @Status, GETDATE(), GETDATE()
                    );
                END
            `);
    } catch (auditErr) {
        console.warn('⚠️ [YeahPayStore] PaymentGatewayTransactions audit warning:', auditErr.message);
    }
}

async function getTransactionByBizOrderId(pool, bizOrderId) {
    await ensureYeahPayTable(pool);
    const res = await pool.request()
        .input('BizOrderId', sql.NVarChar(100), String(bizOrderId))
        .query(`SELECT TOP 1 * FROM [dbo].[YeahPayTransactions] WHERE BizOrderId = @BizOrderId`);
    return res.recordset[0] || null;
}

async function findUnsettledTransaction(pool, { bizOrderId, tableId, orderId, amount, maxAgeMinutes = 20 }) {
    await ensureYeahPayTable(pool);
    if (bizOrderId) {
        const byId = await getTransactionByBizOrderId(pool, bizOrderId);
        if (byId) return byId;
    }

    const req = pool.request()
        .input('MaxAge', sql.Int, maxAgeMinutes);
    const filters = [
        'IsSettled = 0',
        "Status IN ('SUCCESS', 'PENDING')",
        'CreatedAt >= DATEADD(MINUTE, -@MaxAge, GETDATE())'
    ];

    if (orderId) {
        req.input('OrderId', sql.NVarChar(100), String(orderId));
        filters.push('OrderId = @OrderId');
    } else if (tableId) {
        req.input('TableId', sql.NVarChar(100), String(tableId));
        filters.push('TableId = @TableId');
    } else {
        return null;
    }

    if (amount != null && !isNaN(Number(amount)) && Number(amount) > 0) {
        req.input('Amount', sql.Decimal(18, 2), Number(amount));
        filters.push('ABS(Amount - @Amount) < 0.01');
    }

    const res = await req.query(`
        SELECT TOP 1 *
        FROM [dbo].[YeahPayTransactions] WITH (NOLOCK)
        WHERE ${filters.join(' AND ')}
        ORDER BY CASE WHEN Status = 'SUCCESS' THEN 0 ELSE 1 END, CreatedAt DESC
    `);
    return res.recordset[0] || null;
}

/**
 * Verify a pre-processed YeahPay terminal transaction inside a settlement SQL transaction,
 * ensuring it was genuinely confirmed SUCCESS and preventing duplicate settlement.
 */
async function verifyAndConsumeInTransaction(transaction, {
    bizOrderId = null,
    referenceNo = null,
    tableId = null,
    orderId = null,
    settlementId = null,
    amount
}) {
    const createReq = () =>
        typeof transaction?.request === 'function'
            ? transaction.request()
            : new sql.Request(transaction);
    const req = createReq();
    req.input('Amount', sql.Decimal(18, 2), Number(amount));

    let query = '';
    if (bizOrderId) {
        req.input('BizOrderId', sql.NVarChar(100), String(bizOrderId));
        query = `
            SELECT TOP 1 *
            FROM [dbo].[YeahPayTransactions] WITH (UPDLOCK, ROWLOCK)
            WHERE BizOrderId = @BizOrderId AND ABS(Amount - @Amount) < 0.01
        `;
    } else if (referenceNo) {
        req.input('RefNo', sql.NVarChar(100), String(referenceNo));
        query = `
            SELECT TOP 1 *
            FROM [dbo].[YeahPayTransactions] WITH (UPDLOCK, ROWLOCK)
            WHERE (GatewayReferenceNo = @RefNo OR BizOrderId = @RefNo)
              AND ABS(Amount - @Amount) < 0.01
            ORDER BY CreatedAt DESC
        `;
    } else if (orderId || tableId) {
        req.input('OrderId', sql.NVarChar(100), orderId ? String(orderId) : '');
        req.input('TableId', sql.NVarChar(100), tableId ? String(tableId) : '');
        query = `
            SELECT TOP 1 *
            FROM [dbo].[YeahPayTransactions] WITH (UPDLOCK, ROWLOCK)
            WHERE Status = 'SUCCESS'
              AND IsSettled = 0
              AND ABS(Amount - @Amount) < 0.01
              AND CreatedAt >= DATEADD(MINUTE, -30, GETDATE())
              AND (
                  (@OrderId <> '' AND OrderId = @OrderId)
                  OR (@TableId <> '' AND TableId = @TableId)
              )
            ORDER BY CreatedAt DESC
        `;
    } else {
        return { verified: false, reason: 'Missing transaction reference for YeahPay verification.' };
    }

    const checkTable = await createReq().query(`SELECT OBJECT_ID('dbo.YeahPayTransactions', 'U') AS ObjId`);
    if (!checkTable.recordset[0]?.ObjId) {
        return { verified: false, reason: 'YeahPayTransactions table not initialized.' };
    }

    const res = await req.query(query);
    const row = res.recordset[0];

    if (!row) {
        return { verified: false, reason: 'No matching YeahPay transaction found in database.' };
    }

    if (row.Status !== 'SUCCESS') {
        return { verified: false, reason: `Terminal transaction status is ${row.Status}, not SUCCESS.` };
    }

    if (row.IsSettled) {
        if (settlementId && row.SettlementId && String(row.SettlementId).toLowerCase() === String(settlementId).toLowerCase()) {
            return {
                verified: true,
                alreadySettledForThisBill: true,
                bizOrderId: row.BizOrderId,
                gatewayReferenceNo: row.GatewayReferenceNo || row.BizOrderId,
                payMode: row.PayMode
            };
        }
        return { verified: false, reason: 'This YeahPay transaction has already been settled.' };
    }

    await createReq()
        .input('Id', sql.Int, row.Id)
        .input('SettlementId', sql.UniqueIdentifier, settlementId || null)
        .query(`
            UPDATE [dbo].[YeahPayTransactions]
            SET IsSettled = 1,
                SettlementId = COALESCE(@SettlementId, SettlementId),
                UpdatedAt = GETDATE()
            WHERE Id = @Id
        `);

    return {
        verified: true,
        alreadySettledForThisBill: false,
        bizOrderId: row.BizOrderId,
        gatewayReferenceNo: row.GatewayReferenceNo || row.BizOrderId,
        payMode: row.PayMode
    };
}

module.exports = {
    ensureYeahPayTable,
    createPendingTransaction,
    updateTransactionResult,
    getTransactionByBizOrderId,
    findUnsettledTransaction,
    verifyAndConsumeInTransaction
};

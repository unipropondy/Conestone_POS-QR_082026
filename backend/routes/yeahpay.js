// DEMO_2026_PONDY/backend/routes/yeahpay.js

const express = require('express');
const router = express.Router();
const YeahPayService = require('../services/yeahpay.service');  // ✅ Class
const { poolPromise, sql } = require('../config/db');
const {
    createPendingTransaction,
    updateTransactionResult,
    findUnsettledTransaction,
} = require('../services/yeahpayTransactionStore');

const FIXED_APP_ID = process.env.APP_ID || 'bin38m42efz4ta6f';

// Helper to resolve deviceSn, salt & payModeId from DB
async function resolveTerminalConfig(isCard) {
    try {
        const pool = await poolPromise;
        const targetDesc = isCard ? '%CARD%' : '%PAYNOW%';
        const result = await pool.request()
            .input('pattern', sql.VarChar(50), targetDesc)
            .query(`
                SELECT TOP 1 Position, PayMode, DeviceSN, DeviceSalt 
                FROM [dbo].[Paymode] 
                WHERE (UPPER(PayMode) LIKE @pattern OR UPPER(Description) LIKE @pattern)
                  AND DeviceSN IS NOT NULL AND LTRIM(RTRIM(DeviceSN)) <> ''
                ORDER BY Position ASC
            `);

        if (result.recordset.length > 0) {
            return {
                payModeId: result.recordset[0].Position,
                payModeName: (result.recordset[0].PayMode || '').trim(),
                deviceSn: (result.recordset[0].DeviceSN || '').trim(),
                salt: (result.recordset[0].DeviceSalt || '').trim()
            };
        }

        // Fallback: any paymode with DeviceSN configured
        const fallback = await pool.request().query(`
            SELECT TOP 1 Position, PayMode, DeviceSN, DeviceSalt 
            FROM [dbo].[Paymode] 
            WHERE DeviceSN IS NOT NULL AND LTRIM(RTRIM(DeviceSN)) <> ''
            ORDER BY Position ASC
        `);

        if (fallback.recordset.length > 0) {
            return {
                payModeId: fallback.recordset[0].Position,
                payModeName: (fallback.recordset[0].PayMode || '').trim(),
                deviceSn: (fallback.recordset[0].DeviceSN || '').trim(),
                salt: (fallback.recordset[0].DeviceSalt || '').trim()
            };
        }
    } catch (e) {
        console.error('Error fetching terminal config from Paymode table:', e.message);
    }
    return { payModeId: null, payModeName: '', deviceSn: '', salt: '' };
}

// ✅ CREATE INSTANCE with config
const yeahpayService = new YeahPayService();

function broadcastTerminalStatus(io, tableId, amount, isCard, result, isSplit, splitRowId) {
    if (!io) return;
    const targetTableId = tableId || "COUNTER";
    
    let status = "failed";
    let message = "";
    const responseCode = result.code;
    
    if (result.success || responseCode === 0) {
        status = "success";
        message = `✅ $${parseFloat(amount).toFixed(2)} paid successfully`;
    } else if (responseCode === -1027) {
        status = "cancelled";
        message = `❌ Transaction cancelled on terminal`;
    } else if (responseCode === -1028 || responseCode === -1008) {
        status = "failed";
        message = `⏰ Transaction timeout`;
    } else {
        status = "failed";
        message = `❌ ${result.msg || result.error || 'Payment declined'}`;
    }

    console.log(`🔌 [Server] Broadcasting terminal sync for Table ${targetTableId} → Status: ${status}`);
    io.emit("terminal_payment_sync", {
        tableId: targetTableId,
        session: {
            tableId: targetTableId,
            status,
            message,
            method: isCard ? 'YEAHPAY CARD' : 'YEAHPAY PAYNOW',
            total: parseFloat(amount) || 0,
            bizOrderId: result.bizOrderId || null,
            referenceNo: result.referenceNo || result.bizOrderId || null,
            isSplit: !!isSplit,
            splitRowId
        }
    });
}

async function handleYeahPayCharge(req, res, isCard) {
    const payModeLabel = isCard ? 'YEAHPAY CARD' : 'YEAHPAY PAYNOW';
    const action = isCard ? 'TRADE.CARD.CONSUME' : 'TRADE.QRCODE.PayNowPay';
    const prefix = isCard ? 'CARD' : 'PAYNOW';

    let { amount, deviceSn, salt, tableId, orderId, bizOrderId, isSplit, splitRowId } = req.body;
    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
        return res.status(400).json({ success: false, code: -1, msg: 'Valid payment amount is required' });
    }

    const dbConfig = await resolveTerminalConfig(isCard);
    if (!deviceSn) {
        deviceSn = dbConfig.deviceSn;
        salt = dbConfig.salt;
    } else if (!salt) {
        salt = dbConfig.salt;
    }

    if (!deviceSn) {
        return res.status(400).json({
            success: false,
            code: -1,
            msg: 'DeviceSN is not configured in Paymode table'
        });
    }

    const pool = await poolPromise;

    // 🛡️ Duplicate / Double-Charge Prevention & Safe Reconciliation
    // Check if there is already an unsettled SUCCESS or in-flight PENDING transaction
    if (!isSplit || bizOrderId) {
        const existing = await findUnsettledTransaction(pool, {
            bizOrderId: bizOrderId || null,
            tableId: !isSplit ? (tableId || null) : null,
            orderId: !isSplit ? (orderId || null) : null,
            amount: numAmount,
            maxAgeMinutes: 15
        });

        if (existing) {
            if (existing.Status === 'SUCCESS') {
                const recovered = {
                    success: true,
                    code: 0,
                    msg: 'Payment already confirmed on terminal',
                    bizOrderId: existing.BizOrderId,
                    referenceNo: existing.GatewayReferenceNo || existing.BizOrderId,
                    alreadyPaidOnTerminal: true
                };
                console.log(`🛡️ [YeahPay] Returning existing unsettled SUCCESS txn ${existing.BizOrderId} (prevented double charge).`);
                broadcastTerminalStatus(req.io, tableId, numAmount, isCard, recovered, isSplit, splitRowId);
                return res.json(recovered);
            }

            if (existing.Status === 'PENDING') {
                const ageMs = Date.now() - new Date(existing.CreatedAt).getTime();
                if (ageMs < 170000) {
                    console.log(`🛡️ [YeahPay] Transaction ${existing.BizOrderId} already in-flight (${Math.round(ageMs / 1000)}s).`);
                    return res.json({
                        success: false,
                        code: -1009,
                        inProgress: true,
                        bizOrderId: existing.BizOrderId,
                        msg: 'Transaction already in progress on terminal. Checking status...'
                    });
                }
            }
        }
    }

    const resolvedBizOrderId = bizOrderId || `${prefix}${Date.now()}${Math.random().toString(36).substr(2, 8)}`;

    await createPendingTransaction(pool, {
        bizOrderId: resolvedBizOrderId,
        tableId: tableId || null,
        orderId: orderId || null,
        payMode: payModeLabel,
        payModeId: dbConfig.payModeId,
        action,
        deviceSn,
        amount: numAmount
    });

    console.log(isCard ? '💳 YeahPay Card:' : '📱 YeahPay PayNow:', { amount: numAmount, deviceSn, tableId, orderId, bizOrderId: resolvedBizOrderId });

    let result = isCard
        ? await yeahpayService.processCardPayment({ amount: numAmount, deviceSn, salt, appId: FIXED_APP_ID, bizOrderId: resolvedBizOrderId })
        : await yeahpayService.processPayNowPayment({ amount: numAmount, deviceSn, salt, appId: FIXED_APP_ID, bizOrderId: resolvedBizOrderId });

    console.log('📤 YeahPay Result:', { success: result.success, code: result.code, msg: result.msg, bizOrderId: resolvedBizOrderId, referenceNo: result.referenceNo });

    // If sync call timed out or had a network error (code -1, -1028, -1008), verify directly with YeahPay query API
    if (!result.success && (result.code === -1 || result.code === -1028 || result.code === -1008)) {
        console.log(`🔄 [YeahPay] Sync call returned ${result.code}; querying YeahPay for ${resolvedBizOrderId}...`);
        const queried = await yeahpayService.queryTransaction({
            bizOrderId: resolvedBizOrderId,
            deviceSn,
            salt,
            appId: FIXED_APP_ID
        });
        if (queried.success) {
            console.log(`✅ [YeahPay] Query confirmed SUCCESS for ${resolvedBizOrderId}! Ref: ${queried.referenceNo}`);
            result = {
                ...queried,
                bizOrderId: resolvedBizOrderId
            };
        }
    }

    const finalStatus = (result.success || result.code === 0)
        ? 'SUCCESS'
        : result.code === -1027
            ? 'CANCELLED'
            : (result.code === -1 || result.code === -1028 || result.code === -1008)
                ? 'PENDING'
                : 'FAILED';

    await updateTransactionResult(pool, {
        bizOrderId: resolvedBizOrderId,
        status: finalStatus,
        gatewayReferenceNo: result.referenceNo || (finalStatus === 'SUCCESS' ? resolvedBizOrderId : null),
        responseCode: result.code,
        responseMsg: result.msg,
        responsePayload: result.data || result,
        deviceSn,
        payModeId: dbConfig.payModeId,
        amount: numAmount,
        action
    });

    broadcastTerminalStatus(req.io, tableId, numAmount, isCard, result, isSplit, splitRowId);
    return res.json({
        ...result,
        bizOrderId: resolvedBizOrderId,
        referenceNo: result.referenceNo || (finalStatus === 'SUCCESS' ? resolvedBizOrderId : null)
    });
}

// YeahPay PayNow Payment
router.post('/paynow-payment', async (req, res) => {
    try {
        await handleYeahPayCharge(req, res, false);
    } catch (error) {
        console.error('❌ YeahPay Error:', error);
        const failResult = { success: false, code: -1, msg: error.message };
        broadcastTerminalStatus(req.io, req.body.tableId, req.body.amount, false, failResult, req.body.isSplit, req.body.splitRowId);
        res.status(500).json(failResult);
    }
});

// YeahPay Card Payment
router.post('/card-payment', async (req, res) => {
    try {
        await handleYeahPayCharge(req, res, true);
    } catch (error) {
        console.error('❌ YeahPay Card Error:', error);
        const failResult = { success: false, code: -1, msg: error.message };
        broadcastTerminalStatus(req.io, req.body.tableId, req.body.amount, true, failResult, req.body.isSplit, req.body.splitRowId);
        res.status(500).json(failResult);
    }
});

// Generic Kiosk /pay endpoint alias mapping to paynow or card
router.post('/pay', async (req, res) => {
    try {
        const { amount, action, payWay, tableId } = req.body;
        const isCard = payWay === "CARD" || (action && action.includes("CARD"));
        
        let config = await resolveTerminalConfig(isCard);
        if (!config.deviceSn) {
            return res.status(400).json({
                success: false,
                code: -1,
                msg: "DeviceSN not found in Paymode configuration"
            });
        }

        let result;
        if (isCard) {
            result = await yeahpayService.processCardPayment({
                amount,
                deviceSn: config.deviceSn,
                salt: config.salt,
                appId: FIXED_APP_ID
            });
        } else {
            result = await yeahpayService.processPayNowPayment({
                amount,
                deviceSn: config.deviceSn,
                salt: config.salt,
                appId: FIXED_APP_ID
            });
        }

        broadcastTerminalStatus(req.io, tableId, amount, isCard, result, false, null);
        res.json(result);
    } catch (error) {
        console.error("❌ YeahPay /pay Error:", error);
        res.status(500).json({ success: false, code: -1, msg: error.message });
    }
});

async function handleStatusQuery(req, res) {
    try {
        const params = req.method === 'GET' ? req.query : req.body;
        const { bizOrderId, tableId, orderId, amount } = params || {};
        const pool = await poolPromise;

        const txn = await findUnsettledTransaction(pool, {
            bizOrderId: bizOrderId || null,
            tableId: tableId || null,
            orderId: orderId || null,
            amount: amount != null ? parseFloat(amount) : null,
            maxAgeMinutes: 30
        });

        if (!txn) {
            return res.json({
                success: false,
                status: 'NOT_FOUND',
                msg: 'No matching YeahPay transaction found'
            });
        }

        if (txn.Status === 'SUCCESS') {
            return res.json({
                success: true,
                code: 0,
                status: 'SUCCESS',
                bizOrderId: txn.BizOrderId,
                referenceNo: txn.GatewayReferenceNo || txn.BizOrderId,
                payMode: txn.PayMode,
                amount: Number(txn.Amount),
                isSettled: !!txn.IsSettled,
                settlementId: txn.SettlementId || null,
                msg: 'Payment verified'
            });
        }

        if (txn.Status === 'PENDING') {
            const isCard = String(txn.PayMode || '').toUpperCase().includes('CARD');
            const cfg = await resolveTerminalConfig(isCard);
            const deviceSn = txn.DeviceSN || cfg.deviceSn;
            const salt = cfg.salt;

            if (deviceSn && salt) {
                const queried = await yeahpayService.queryTransaction({
                    bizOrderId: txn.BizOrderId,
                    deviceSn,
                    salt,
                    appId: FIXED_APP_ID
                });

                if (queried.success) {
                    await updateTransactionResult(pool, {
                        bizOrderId: txn.BizOrderId,
                        status: 'SUCCESS',
                        gatewayReferenceNo: queried.referenceNo || txn.BizOrderId,
                        responseCode: queried.code,
                        responseMsg: queried.msg,
                        responsePayload: queried.data,
                        deviceSn,
                        payModeId: txn.PayModeId,
                        amount: txn.Amount,
                        action: txn.Action
                    });

                    broadcastTerminalStatus(req.io, txn.TableId || tableId, txn.Amount, isCard, {
                        ...queried,
                        bizOrderId: txn.BizOrderId
                    }, false, null);

                    return res.json({
                        success: true,
                        code: 0,
                        status: 'SUCCESS',
                        bizOrderId: txn.BizOrderId,
                        referenceNo: queried.referenceNo || txn.BizOrderId,
                        payMode: txn.PayMode,
                        amount: Number(txn.Amount),
                        isSettled: false,
                        msg: 'Payment verified from YeahPay'
                    });
                }

                if (queried.status === 'CANCELLED' || queried.status === 'FAILED') {
                    await updateTransactionResult(pool, {
                        bizOrderId: txn.BizOrderId,
                        status: queried.status,
                        responseCode: queried.code,
                        responseMsg: queried.msg,
                        responsePayload: queried.data,
                        deviceSn,
                        payModeId: txn.PayModeId,
                        amount: txn.Amount,
                        action: txn.Action
                    });
                    return res.json({
                        success: false,
                        code: queried.code,
                        status: queried.status,
                        bizOrderId: txn.BizOrderId,
                        msg: queried.msg || `Transaction ${queried.status.toLowerCase()}`
                    });
                }
            }

            return res.json({
                success: false,
                code: -1009,
                status: 'PENDING',
                bizOrderId: txn.BizOrderId,
                payMode: txn.PayMode,
                amount: Number(txn.Amount),
                msg: 'Transaction still pending on terminal'
            });
        }

        return res.json({
            success: false,
            code: txn.ResponseCode || -1,
            status: txn.Status,
            bizOrderId: txn.BizOrderId,
            msg: txn.ResponseMsg || `Transaction ${String(txn.Status || '').toLowerCase()}`
        });
    } catch (error) {
        console.error('❌ YeahPay /status Error:', error);
        return res.status(500).json({ success: false, status: 'ERROR', msg: error.message });
    }
}

router.get('/status', handleStatusQuery);
router.post('/query', handleStatusQuery);

// Generic Kiosk /cancel endpoint
router.post('/cancel', async (req, res) => {
    res.json({ success: true, msg: "Payment cancelled" });
});

module.exports = router;

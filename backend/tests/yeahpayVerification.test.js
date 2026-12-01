const assert = require('assert');
const crypto = require('crypto');
const axios = require('axios');
const sql = require('mssql');

// Stub config/db before loading yeahpayTransactionStore so unit tests don't open live DB connections
require.cache[require.resolve('../config/db')] = {
  id: require.resolve('../config/db'),
  filename: require.resolve('../config/db'),
  loaded: true,
  exports: { sql, poolPromise: Promise.resolve(null) }
};

const YeahPayService = require('../services/yeahpay.service');
const { verifyAndConsumeInTransaction } = require('../services/yeahpayTransactionStore');

// Helper to encrypt a mock YeahPay response using the service's own public/private key pair
function buildMockEncryptedResponse(service, payloadObj) {
  const aesKey = crypto.randomBytes(16);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-128-cbc', aesKey, iv);
  let encryptedData = cipher.update(JSON.stringify(payloadObj), 'utf8', 'hex');
  encryptedData += cipher.final('hex');

  // Encrypt AES key with client's public key derived from clientPrivateKeyPem
  const pubKey = crypto.createPublicKey(service.clientPrivateKeyPem);
  const encryptedKey = crypto.publicEncrypt(
    { key: pubKey, padding: crypto.constants.RSA_PKCS1_PADDING },
    aesKey
  ).toString('hex');

  return {
    data: {
      key: encryptedKey,
      data: encryptedData,
      securityTrailer: { nonce: iv.toString('hex') }
    }
  };
}

async function runTests() {
  console.log('🧪 Running YeahPay Verification & Reconciliation Tests...');

  const service = new YeahPayService();

  // 1. Test extractReferenceNo
  assert.strictEqual(
    service.extractReferenceNo({ tradeCardResponse: { referenceNo: '2026120172802130001852' } }, 'CARD123'),
    '2026120172802130001852',
    'Should extract card referenceNo'
  );
  assert.strictEqual(
    service.extractReferenceNo({ tradeScanPaymentResponse: { orderId: 'PN998877' } }, 'PAYNOW123'),
    'PN998877',
    'Should extract PayNow orderId'
  );
  assert.strictEqual(
    service.extractReferenceNo({}, 'FALLBACK123'),
    'FALLBACK123',
    'Should fall back to bizOrderId'
  );

  // 2. Test queryTransaction with mocked axios.post (SUCCESS)
  const originalPost = axios.post;
  try {
    axios.post = async () => buildMockEncryptedResponse(service, {
      code: 0,
      msg: 'success',
      tradeCardResponse: {
        tradeState: 'SUCCESS',
        referenceNo: '2026120172802130001852'
      }
    });

    const queryRes = await service.queryTransaction({
      bizOrderId: 'CARD1700000001',
      deviceSn: 'SN12345',
      salt: 'testsalt',
      appId: 'testapp'
    });

    assert.strictEqual(queryRes.success, true);
    assert.strictEqual(queryRes.status, 'SUCCESS');
    assert.strictEqual(queryRes.referenceNo, '2026120172802130001852');
    assert.strictEqual(queryRes.bizOrderId, 'CARD1700000001');

    // 3. Test queryTransaction fallback to TRADE.QUERY on unknown action
    let callCount = 0;
    axios.post = async (_url, body) => {
      callCount++;
      if (body.messageHeader.action === 'TRADE.ORDER.QUERY') {
        return buildMockEncryptedResponse(service, { code: -1001, msg: 'Unsupported action' });
      }
      return buildMockEncryptedResponse(service, {
        code: 0,
        msg: 'success',
        queryResponse: { status: 'PAID', orderId: 'REF_FALLBACK_999' }
      });
    };

    const fallbackRes = await service.queryTransaction({
      bizOrderId: 'PAYNOW1700000002',
      deviceSn: 'SN12345',
      salt: 'testsalt',
      appId: 'testapp'
    });

    assert.strictEqual(callCount, 2, 'Should fall back to TRADE.QUERY');
    assert.strictEqual(fallbackRes.success, true);
    assert.strictEqual(fallbackRes.status, 'SUCCESS');
    assert.strictEqual(fallbackRes.referenceNo, 'REF_FALLBACK_999');

    // 4. Test queryTransaction PENDING state
    axios.post = async () => buildMockEncryptedResponse(service, {
      code: 0,
      msg: 'waiting',
      tradeCardResponse: { tradeState: 'PENDING' }
    });
    const pendingRes = await service.queryTransaction({
      bizOrderId: 'CARD1700000003',
      deviceSn: 'SN12345',
      salt: 'testsalt',
      appId: 'testapp'
    });
    assert.strictEqual(pendingRes.success, false);
    assert.strictEqual(pendingRes.status, 'PENDING');
  } finally {
    axios.post = originalPost;
  }

  // 5. Test verifyAndConsumeInTransaction safety checks (mock SQL transaction)
  function createMockTransaction(mockRow) {
    let row = mockRow ? { ...mockRow } : null;
    return {
      getRow: () => row,
      request() {
        const inputs = {};
        return {
          input(name, _type, val) { inputs[name] = val; return this; },
          async query(sqlText) {
            if (sqlText.includes("OBJECT_ID('dbo.YeahPayTransactions'")) {
              return { recordset: [{ ObjId: 12345 }] };
            }
            if (sqlText.includes('SELECT TOP 1 *')) {
              if (!row) return { recordset: [] };
              if (inputs.BizOrderId && row.BizOrderId !== inputs.BizOrderId) return { recordset: [] };
              if (Math.abs(row.Amount - inputs.Amount) >= 0.01) return { recordset: [] };
              return { recordset: [row] };
            }
            if (sqlText.includes('UPDATE [dbo].[YeahPayTransactions]')) {
              row.IsSettled = 1;
              row.SettlementId = inputs.SettlementId;
              return { rowsAffected: [1] };
            }
            return { recordset: [] };
          }
        };
      }
    };
  }

  // 5a. Reject missing transaction
  const missingTx = createMockTransaction(null);
  const resMissing = await verifyAndConsumeInTransaction(missingTx, {
    bizOrderId: 'CARD_MISSING',
    amount: 9.00,
    settlementId: '11111111-1111-1111-1111-111111111111'
  });
  assert.strictEqual(resMissing.verified, false);

  // 5b. Reject PENDING transaction (never mark PAID unless terminal confirmed SUCCESS)
  const pendingTx = createMockTransaction({
    Id: 1,
    BizOrderId: 'CARD_PENDING',
    Amount: 9.00,
    Status: 'PENDING',
    IsSettled: 0
  });
  const resPending = await verifyAndConsumeInTransaction(pendingTx, {
    bizOrderId: 'CARD_PENDING',
    amount: 9.00,
    settlementId: '11111111-1111-1111-1111-111111111111'
  });
  assert.strictEqual(resPending.verified, false);

  // 5c. Accept SUCCESS & mark IsSettled = 1, then reject duplicate settlement for different bill
  const successTx = createMockTransaction({
    Id: 2,
    BizOrderId: 'CARD_OK',
    GatewayReferenceNo: '2026120172802130001852',
    PayMode: 'YEAHPAY CARD',
    Amount: 9.00,
    Status: 'SUCCESS',
    IsSettled: 0,
    SettlementId: null
  });
  const resOk = await verifyAndConsumeInTransaction(successTx, {
    bizOrderId: 'CARD_OK',
    amount: 9.00,
    settlementId: '11111111-1111-1111-1111-111111111111'
  });
  assert.strictEqual(resOk.verified, true);
  assert.strictEqual(resOk.gatewayReferenceNo, '2026120172802130001852');
  assert.strictEqual(successTx.getRow().IsSettled, 1);

  const resDup = await verifyAndConsumeInTransaction(successTx, {
    bizOrderId: 'CARD_OK',
    amount: 9.00,
    settlementId: '22222222-2222-2222-2222-222222222222'
  });
  assert.strictEqual(resDup.verified, false, 'Should reject settling same terminal txn on another bill');

  console.log('✅ All YeahPay Verification & Reconciliation Tests Passed!');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});

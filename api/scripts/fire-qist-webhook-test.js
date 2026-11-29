require('dotenv').config({ path: require('node:path').resolve(__dirname, '../.env') });

const apiKey = process.env.QIST_TEST_API_KEY;
const sessionId = process.env.QIST_TEST_SESSION_ID;
const requestId = process.env.QIST_TEST_CREDIT_REQUEST_ID;

if (!apiKey || !apiKey.startsWith('sk_test_')) {
  console.error('QIST_TEST_API_KEY (sk_test_...) ortam değişkeni gerekli.');
  process.exit(2);
}
if ((!sessionId && !requestId) || (sessionId && !/^cs_[A-Za-z0-9_-]{4,250}$/.test(sessionId)) || (requestId && !/^\d+$/.test(requestId))) {
  console.error('QIST_TEST_SESSION_ID veya ödeme talebine ait QIST_TEST_CREDIT_REQUEST_ID gerekli.');
  process.exit(2);
}

async function main() {
  let targetSessionId = sessionId;
  if (!targetSessionId) {
    const db = require('../db');
    try {
      const result = await db.pool.query(
        `SELECT provider_session_id FROM credit_payment_sessions
          WHERE credit_request_id=$1 ORDER BY attempt DESC LIMIT 1`,
        [requestId]
      );
      targetSessionId = result.rows[0]?.provider_session_id;
    } finally { await db.pool.end(); }
    if (!targetSessionId) throw new Error('payment session missing');
  }
  const response = await fetch('https://pay.qistdigital.com/api/v1/test/fire-webhook', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ session_id: targetSessionId }),
    signal: AbortSignal.timeout(20000),
  });
  let data = {};
  try { data = await response.json(); } catch {}
  const receiverStatus = Number(
    data.receiver_status ?? data.webhook_status ?? data.webhook_response_status ?? data.response_status
  );
  console.log(`Qist simulator HTTP: ${response.status}`);
  console.log(`Webhook receiver HTTP: ${Number.isFinite(receiverStatus) && receiverStatus ? receiverStatus : 'response field unavailable'}`);
  if (!response.ok || receiverStatus !== 200) process.exitCode = 1;
}

main().catch(() => {
  console.error('Qist webhook simulator isteği tamamlanamadı. Ağ ve test yapılandırmasını kontrol edin.');
  process.exitCode = 1;
});

# Qist credit top-up integration

Credit requests create a Qist hosted checkout in USD for the exact requested amount. Qist's hosted page offers card and supported cryptocurrency payment methods and settles to the merchant's configured USDC wallet. The application credits the user only after it verifies both the signed webhook and the Qist session status. Card and wallet payment details stay on Qist's hosted page.

## Server configuration

Set these in the API runtime secret store; do not commit them or place them in frontend variables:

- `QIST_API_KEY`: merchant API key (`sk_live_...` for production; `sk_test_...` only for webhook simulation).
- `QIST_WEBHOOK_SECRET`: signing secret from the Qist dashboard.
- `QIST_WEBHOOK_URL`: optional session webhook override. Use the public HTTPS API URL ending in `/webhooks/qist`; otherwise configure that URL as the Qist dashboard default.
- `QIST_SUCCESS_URL` and `QIST_CANCEL_URL`: optional HTTPS return pages in this application.

The API runs migration `015_qist_credit_payments.sql` at startup. It stores the provider session ID, hosted URL, amount, currency, payment state, and public transaction reference; it does not store payment credentials or webhook bodies.

## Signed webhook test

Qist does not provide a settlement sandbox. Its `sk_test_...` key is for the signed webhook simulator and does not perform a payment.

1. Point `QIST_WEBHOOK_URL` to a reachable HTTPS API endpoint. For local development, expose port 3000 with an HTTPS tunnel and use `https://<tunnel-host>/webhooks/qist`.
2. Temporarily set the API runtime's `QIST_API_KEY` to the Qist test key, set `QIST_WEBHOOK_SECRET`, and set `QIST_WEBHOOK_TEST_MODE=true`.
3. Sign in to the app and submit a credit request. Note its request ID from the credit requests list.
4. Set `QIST_TEST_API_KEY` and `QIST_TEST_CREDIT_REQUEST_ID` in the shell, then run `npm --prefix api run test:qist-webhook`. The script reads the matching test session ID from the configured database and does not print it.
5. The simulator's signed event must receive HTTP 200. Test mode verifies the signature and matches the session, amount, and order reference, but never credits the account.
6. For production, use `sk_live_...`, the dashboard webhook secret, and `QIST_WEBHOOK_TEST_MODE=false` (or unset). A production `order.paid` is independently checked with `GET /api/v1/sessions/{id}` before credits are added.

Never test by making a real charge unless the merchant deliberately authorizes the payment and refund.

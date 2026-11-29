# Clover Hosted iFrame for MyKanos

## Credential types

Clover merchant dashboard creates separate Ecommerce API credential pairs by integration type. The older `API` pair is intended for an API integration. The `Hosted iFrame + API/SDK` pair is intended for the Clover iframe tokenizer. They should not be treated as interchangeable.

For MyKanos, configure:

- `CLOVER_MYKANOS_PUBLIC_KEY`: Hosted iFrame public token / `apiAccessKey`; returned to the authorized POS browser so Clover.js can initialize.
- `CLOVER_MYKANOS_PRIVATE_KEY`: Hosted iFrame private token; server-side Bearer credential for charges and transaction actions.
- `CLOVER_MYKANOS_MERCHANT_ID`: Clover merchant identifier.
- `CLOVER_MYKANOS_ECOMMERCE_PRIVATE_KEY`: compatibility alias; the active charge path uses `CLOVER_MYKANOS_PRIVATE_KEY`.

`CLOVER_MYKANOS_API_TOKEN` is no longer read. Keep private keys in the API secret store, never in `VITE_*` values or browser code. The application has no source-code credential defaults.

## Payment flow

1. The authenticated POS loads the public key and merchant ID for an enabled Clover provider.
2. Clover.js loads the merchant's Hosted iFrame fields and produces a `clv_` source token in the browser.
3. The browser sends only that token, the amount, currency, operation, and request metadata to `/pos/payments`.
4. The API charges with the private Bearer key, `ecom` channel, and the request idempotency key. It does not receive or tokenize card number or CVV.

The token is used for that submitted operation and is not saved as a reusable enrollment. Existing merchant authorizations and server-side fee settings continue to apply.

## Verification and deployment

Run API tests and the web production build. A successful local/mock test does not establish Clover authorization. For provider verification, use only a Clover sandbox merchant and its official test instruments. A production payment is not part of the deployment check.

Production requires HTTPS, an enabled MyKanos provider, the Hosted iFrame credential pair in the API secret store, and Clover Ecommerce permissions for the merchant. Rotate any live keys that were previously committed or exposed in source control.

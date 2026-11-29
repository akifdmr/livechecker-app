# Global Payments Genius POS

The Genius adapter is available only to the merchant POS flow. It is deliberately kept out of the card-check provider registry and accepts Global Payments payment-method tokens (`PMT_...`) only. Tokens created by another processor are not interchangeable.

## Environment

Configure these values in the API secret store:

- `GLOBALPAYMENT_GENIUS_APP_ID`
- `GLOBALPAYMENT_GENIUS_APP_KEY`
- `GLOBALPAYMENT_GENIUS_COUNTRY` — the merchant's registered country, ISO-3166-1 alpha-2.
- `GLOBALPAYMENT_GENIUS_ACCOUNT_NAME` — defaults to `transaction_processing`.
- `GLOBALPAYMENT_GENIUS_TOKENIZATION_ACCOUNT_NAME` — optional; set only if the merchant has multiple tokenization accounts.
- `GLOBALPAYMENT_GENIUS_CURRENCY` — defaults to `USD`.
- `GLOBALPAYMENT_GENIUS_ENV` — defaults to `sandbox`; set to `production` only for production credentials.
- `GLOBALPAYMENT_GENIUS_ENABLED` — defaults to enabled when App ID, App Key, and merchant country are configured. The example file keeps it disabled until explicitly enabled.

The adapter obtains short-lived API access tokens server-side using the app key and never returns or logs credentials or access tokens. It sends `sale` as an automatic capture and `preauth` as a sale with `capture_mode=LATER`. Capture, refund, reverse, and transaction-status lookup use the existing POS transaction controls.

## POS usage

Select Global Payments Genius on the POS page and enter the amount first. The page requests a 10-minute restricted access token with only `PMT_POST_Create_Single`, then renders Global Payments Drop-In UI. The one-time `PMT_...` token is sent directly to the selected sale or preauthorization and is not stored as an enrollment. Raw card numbers and CVV values remain inside Global Payments hosted fields.

The integration starts in sandbox mode. A production authorization was not performed as part of implementation.

## Official references

- [Global Payments access token guide](https://developer.globalpayments.com/docs/getting-started/generate-token)
- [Global Payments Drop-In UI guide](https://developer.globalpayments.com/docs/payments/online/drop-in-ui-guide)
- [Global Payments card storage guide](https://developer.globalpayments.com/docs/card-storage)
- [Global Payments transaction API](https://developer.globalpayments.com/api/transactions)

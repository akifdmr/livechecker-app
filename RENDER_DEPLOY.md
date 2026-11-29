# Render deployment

This repository can be deployed as a Render Blueprint from `render.yaml`. It creates a public web service for the API, a public SignalR service, a static React site, and a private Render Postgres database. The API runs migrations during startup and reports database readiness at `/health`.

## Before syncing the Blueprint

1. Push the application source to the Git repository connected to Render. Keep local `.env` files, provider account data, card/account datasets, and build output out of Git.
2. In the Blueprint prompt, set `PROCESSOR_VAULT_KEY` to a fresh 64-character hexadecimal value. Generate one locally with `openssl rand -hex 32`; add the result only to Render.
3. Provide the first administrator's `ADMIN_EMAIL` and a unique `ADMIN_PASSWORD` of at least 12 characters. The API's one-time setup hook creates that admin after the initial deployment.
4. Let Render generate `JWT_SECRET`, `CVV_SALT`, and `SIGNALR_INTERNAL_SECRET`. Do not reuse development secrets.
5. Review the selected Render plans and region before creating resources. The Blueprint uses Frankfurt for the app services and a small paid Postgres plan.
6. Sync the Blueprint and wait for the API `/health` check, SignalR `/health` check, and static-site build to pass.

The API and hub URLs are wired into the frontend build and allowed-origin settings through Render service references. If you attach custom domains, add the web origin to `FRONTEND_ORIGINS` and `SIGNALR_ALLOWED_ORIGINS` in the Render dashboard, then rebuild the static site.

## Provider setup

Provider implementations remain disabled until their merchant credentials and hosted/tokenized or terminal product access are configured. Set only credentials for merchant accounts you control, in Render's service environment. The app does not read local `api/.env` files in Render.

The admin provider registry supports dynamic entries for Clover, Authorize.Net, Stripe, Moneris, myPOS, Global Payments Genius, PayPal, PayPal NVP, and Kurv. New entries start disabled; enable one after its sandbox settings and permitted operations are reviewed.

Common environment variables in this checkout:

| Provider | Render variables |
| --- | --- |
| Authorize.Net | `AUTHORIZE_ENVIRONMENT`, `AUTHORIZE_API_LOGIN_ID`, `AUTHORIZE_TRANSACTION_KEY`, `AUTHORIZE_CLIENT_KEY`; merchant-specific `AUTHORIZE_*` variables are listed in `api/config/index.js` |
| Clover | Per-merchant `CLOVER_*_MERCHANT_ID`, `CLOVER_*_PUBLIC_KEY`, `CLOVER_*_PRIVATE_KEY`, and `CLOVER_*_ECOMMERCE_PRIVATE_KEY` |
| Stripe | `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`; hosted subscription checkout also needs `STRIPE_SUBSCRIPTION_UNIT_AMOUNT`, `STRIPE_SUBSCRIPTION_CURRENCY`, `STRIPE_SUBSCRIPTION_PRODUCT_NAME`, `STRIPE_SUBSCRIPTION_INTERVAL`, `STRIPE_SUBSCRIPTION_INTERVAL_COUNT`, `STRIPE_CHECKOUT_SUCCESS_URL`, and `STRIPE_CHECKOUT_CANCEL_URL` |
| Moneris | `MONERIS_ENVIRONMENT`, `MONERIS_MERCHANT_ID`, `MONERIS_API_KEY`, `MONERIS_CLIENT_ID`, `MONERIS_CLIENT_SECRET` |
| myPOS | `MYPOS_ENVIRONMENT`, `MYPOS_INTEGRATION_CLIENT_ID`, `MYPOS_INTEGRATION_CLIENT_SECRET`, `MYPOS_PARTNER_ID`, `MYPOS_APPLICATION_ID`, `MYPOS_MERCHANT_CLIENT_ID`, `MYPOS_MERCHANT_CLIENT_SECRET`, `MYPOS_TERMINAL_ID` |
| Global Payments Genius | `GLOBALPAYMENT_GENIUS_APP_ID`, `GLOBALPAYMENT_GENIUS_APP_KEY`, `GLOBALPAYMENT_GENIUS_COUNTRY` and the account/currency settings documented in `api/docs/GLOBALPAYMENTS_GENIUS.md` |
| PayPal Checkout | `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_ENVIRONMENT`, `PAYPAL_RETURN_URL`, `PAYPAL_CANCEL_URL` |
| PayPal NVP | `PAYPAL_DIAMOND_USERNAME`, `PAYPAL_DIAMOND_PASSWORD`, `PAYPAL_NVP_CERT_FILENAME`, `PAYPAL_NVP_CERT_PASSPHRASE`, plus HTTPS return/cancel URLs. Add the PEM as an API service Secret File and set the filename to `/etc/secrets/<filename>` |
| Kurv | `KURV_API_KEY`, `KURV_ENVIRONMENT` |
| Poynt terminal | `POYNT_TERMINAL_ENABLED=true`, `POYNT_APP_ID`, `POYNT_PRIVATE_KEY` or a Render secret file, and the merchant's authorized terminal setup in the admin panel |

NMI, Resin, and Braintree in this codebase are raw-card verification adapters. They are not eligible for hosted/tokenized payment routing and must not be enabled as payment processors. The payment UI only supports provider-issued tokens, hosted checkout, or authorized terminal flows.

## Verify provider operations safely

- Use each provider's sandbox credentials and official sandbox payment instruments.
- Start with non-payment connection checks where the provider supports them. Authorize.Net and Kurv have non-charging checks in the admin provider screen.
- Complete a hosted/tokenized sandbox flow before enabling a production provider. A successful connection check alone does not verify sale, 3DS/OTP return handling, capture, refund, or void behavior.
- Do not send raw card numbers, CVV, OTP values, or local card files to API routes, logs, Docker images, or Render environment variables.

Provider references: [Authorize.Net Accept.js](https://developer.authorize.net/api/reference/features/acceptjs.html), [Clover Ecommerce API](https://docs.clover.com/dev/reference/api-reference-overview), [Stripe Checkout](https://docs.stripe.com/checkout/quickstart), [Moneris hosted checkout](https://developer.moneris.com/hosted-solutions/docs/hosted-checkout-introduction), [myPOS ePOS](https://developers.mypos.com/apis/epos), [Global Payments Hosted Fields](https://developer.globalpayments.com/docs/payments/online/hosted-fields-guide), [PayPal Orders API](https://developer.paypal.com/api/orders/v2), [Kurv Gateway](https://docs.kurv.app/).

## Local Docker

`docker compose up --build` remains the local all-in-one option. The Docker build context excludes `api/datas/**`, local files under `api/data/` other than the public routing-bank reference CSV, and all `.env` files. The app database is PostgreSQL; local state stored only in container filesystems is not a production persistence mechanism.

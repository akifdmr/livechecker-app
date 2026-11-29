# Authorize.Net

The POS integration uses Authorize.Net AcceptUI. Payment data is entered on the provider's hosted form; the app sends only the short-lived `opaqueData` nonce to the server for `createTransactionRequest`.

## Configuration

For the existing `mykanos` provider, configure these server environment variables:

- `AUTHORIZE_MYKANOS_LOGIN_ID`
- `AUTHORIZE_MYKANOS_TRANSACTION_KEY`
- `AUTHORIZE_MYKANOS_PUBLIC_KEY`
- `AUTHORIZE_ENVIRONMENT` as `sandbox` or `production` (or `AUTHORIZE_MYKANOS_ENVIRONMENT` to override it for this provider)

The provider loads only when all three credentials are present. No credential fallback is embedded in source code. AcceptUI and the transaction API use the same selected environment.

## Safe connection check

In Swagger, call `POST /pos/providers/mykanos/test` as an administrator. It invokes Authorize.Net `authenticateTestRequest` and does not create a payment. Other active Authorize.Net provider keys can be checked the same way.

The POS page loads the hosted AcceptUI form and submits the resulting `opaqueData` with the selected sale or preauthorization. Use a sandbox provider key and sandbox test cards to verify a complete transaction. Production payment calls can move funds; the credential check does not.

Production AcceptUI must be served from the secured production site. See [Authorize.Net Accept.js](https://developer.authorize.net/api/reference/features/acceptjs.html), [API authentication test](https://developer.authorize.net/api/reference/index.html), and the [sandbox testing guide](https://developer.authorize.net/hello_world/testing_guide.html).

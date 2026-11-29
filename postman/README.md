# Postman: User Accounts

Import `Manager-User-Accounts.postman_collection.json` into Postman. The collection defaults to `http://localhost:3000`; change its `baseUrl` variable if the API uses another address.

## Start here

1. Set `newUsername` and `newPassword` to values for a test account. Usernames are 3-32 characters and unique regardless of letter case; the password must be at least 8 characters.
2. Send **Public Auth → Create account**. The response script stores the new account ID and copies its credentials to the login variables. Self-registered accounts start as `viewer` with 0 credits.
3. Send **Public Auth → Login**. The response script stores the bearer token for the remaining requests.
4. Use **My Account** to view or update the username and profile, then change the password.

For **Admin - Users**, log in with an administrator account instead. Set `loginUsername` and `loginPassword`, send Login, then list users, get one user's safe detail data, block/unblock an account, change a username, or set its password. The admin API rejects non-admin tokens. Blocking an account revokes access on its next API request.

The collection covers account management endpoints only. It does not include payment or card-check requests.

## Payment providers

Import `Manager-All-Payment-Providers.postman_collection.json` for the configured processor catalogue and provider-specific hosted/tokenized or terminal requests. It includes static provider keys, runtime-added provider templates, Stripe and PayPal hosted checkout, Global Payments token issuance, Authorize.Net/Clover hosted configuration, Moneris token use, myPOS/Poynt terminal actions, and Qist hosted credit checkout.

1. Set `baseUrl` to the API origin followed by `/api` (for example `http://localhost:3000/api`).
2. Set `username` and `password`, then send **Authentication and provider catalog → Login**. The response script stores the returned bearer token in the collection variable.
3. Send **List active POS providers** and **Admin: list configured and runtime providers** to see which configured providers are available to that account.
4. For token-based providers, create the token through that provider's hosted/tokenized client flow, then use the matching provider folder. Do not send PAN/CVV values in Postman.
5. For Poynt OAuth, set `baseUrl` and `appOrigin` to the same HTTPS application origin, send the authorization request, then complete merchant authorization in a browser.

Sale, preauthorization, capture, refund, void, and PayPal capture requests can cause real provider actions. Use an authorized sandbox/test merchant and test terminal only. The collection contains no provider credentials or card data; enter credentials only in a local Postman environment when an endpoint explicitly requires them. Webhook callbacks are intentionally omitted because they require provider signatures.

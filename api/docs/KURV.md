# Kurv hosted payment requests

The integration uses Kurv's documented Payment Request API. Card entry takes place on the hosted Kurv page; this app accepts no PAN or CVV. A WEB payment request requires a customer email or mobile number even when Kurv does not send an invoice. The POS currently collects the customer's name and email, then opens the returned `short_url`/`long_url` hosted link.

Configure these server environment variables:

- `KURV_API_KEY`: Kurv API key. Use `kp_test_...` for sandbox or `kp_live_...` for production.
- `KURV_ENVIRONMENT`: `sandbox` or `production`; if omitted, the environment is inferred from the key prefix, but the provider stays disabled until an administrator activates it. The key prefix must match.
- `KURV_CURRENCY`: default ISO 4217 currency, `USD` by default.

Swagger exposes `POST /payments/kurv/payment-requests` to create a hosted request and `GET /payments/kurv/payment-requests/{transactionId}` to retrieve a minimal status response. Creating a payment request can send the invoice by SMS or email depending on `requestMethods`; the POS uses WEB and opens the hosted link in a separate tab. The create operation is billed through the existing `hosted_checkout` credit fee and written to the merchant transaction log.

For other POS providers, use `GET /pos/providers` to list currently enabled provider keys, then call `POST /pos/payments` with one provider key at a time and a provider-issued token enrollment. That operation can cause a real sale or preauthorization; use only provider sandbox credentials and tokens when exercising it.

Official references:

- [Kurv API documentation](https://docs.kurv.app/)
- [Kurv API authentication](https://docs.kurv.app/#authentication)
- [Kurv payment requests](https://docs.kurv.app/#payment-requests)

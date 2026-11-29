// ============================================================
// config.js — LiveChecker Backend Configuration
// ============================================================
const path = require('path');

// ============================================================
// ORTAM
// ============================================================
const APP_ENV = process.env.APP_ENV || process.env.NODE_ENV || 'development';
const IS_DEV = APP_ENV === 'development' || APP_ENV === 'dev';
const IS_PROD = !IS_DEV;

// ============================================================
// ENV HELPERS
// ============================================================
function envOr(name, fallback) {
  const value = process.env[name];
  if (value && value.trim()) return value.trim();

  if (IS_PROD && fallback) {
    console.warn(
      `[CONFIG][SECURITY] ${name} env'de tanımlı değil; ` +
      `kaynak koddaki fallback kullanılıyor. Üretimde env'den gelmeli.`
    );
  }
  return fallback;
}

function envBool(name, fallback) {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return v === 'true' || v === '1';
}

function authorizeEnvironment(name) {
  const value = String(process.env[name] || process.env.AUTHORIZE_ENVIRONMENT || 'production').trim().toLowerCase();
  return value === 'sandbox' ? 'sandbox' : 'production';
}

function authorizeEndpoint(environment) {
  return environment === 'sandbox'
    ? 'https://apitest.authorize.net/xml/v1/request.api'
    : 'https://api.authorize.net/xml/v1/request.api';
}

const KURV_API_KEY = process.env.KURV_API_KEY || '';
const KURV_ENVIRONMENT = String(process.env.KURV_ENVIRONMENT || (KURV_API_KEY.startsWith('kp_live_') ? 'production' : 'sandbox')).trim().toLowerCase();

console.log(`[CONFIG] Ortam: ${APP_ENV} | Dev modu: ${IS_DEV}`);

// ============================================================
// ORTAK AVS / CVV RULE SET'LERİ
// ============================================================
const DEFAULT_AVS_RULES = {
  accept: ['X', 'Y'],
  acceptPartial: ['P', 'Z', 'W', 'A'],
  reject: ['N', 'R', 'E'],
  unknown: ['U', 'S', 'G', 'B'],
};

const DEFAULT_CVV_RULES = {
  accept: ['M'],
  reject: ['N'],
  unknown: ['P', 'S', 'U'],
};

// ============================================================
// CONFIG
// ============================================================
module.exports = {
  // ----------------------------------------------------------
  // Ortam & Genel
  // ----------------------------------------------------------
  APP_ENV,
  IS_DEV,
  IS_PROD,
  SERVE_WEB: envBool('SERVE_WEB', false),
  PORT: Number(process.env.PORT || 3000),
  PROCESSOR_VAULT_KEY: process.env.PROCESSOR_VAULT_KEY || '',

  BIN_CSV_PATH: path.join(__dirname, '..', 'binlist.csv'),
  EXTERNAL_BIN_API: 'https://lookups.binspoints.com/api/v1/bin/{bin}',

  DELAY_BETWEEN_CARDS: 3000,
  WEIGHT_RECALC_INTERVAL: 20,
  HEALTH_WINDOW_SIZE: 100,
  MIN_WEIGHT: 0,
  MAX_WEIGHT: 5,
  ERROR_THRESHOLD: 0.5,
  CIRCUIT_BREAKER_THRESHOLD: 3,
  CIRCUIT_BREAKER_TIMEOUT: 600,

  // ----------------------------------------------------------
  // Provider Priority (dev + live-check)
  // ----------------------------------------------------------
  DEV_PROVIDER_PRIORITY: ['mykanos_authorize'],

  // apps/api/config.js
  LIVE_CHECK: {
    provider: 'mykanos_authorize',
    providerPriority: ['mykanos_authorize'], // ⭐ clover3 önce
    enableFailover: true,
    preferResinWhenNoCvv: false,
  },

  BALANCE_CHECK: {
    provider: 'mykanos_authorize',
    providerPriority: ['mykanos_authorize'],
    enableFailover: true,
    authAmount: 1.2,
    refundAmount: 0.7,
    currency: 'USD',
  },

  MONERIS_ENABLED: envBool('MONERIS_ENABLED', false),

  // Global Payments Genius is registered only in the merchant POS provider map.
  // Its sandbox default keeps live payments opt-in until the environment is set explicitly.
  GLOBALPAYMENT_GENIUS: {
    type: 'globalpayments-genius',
    name: 'Global Payments Genius',
    enabled: envBool(
      'GLOBALPAYMENT_GENIUS_ENABLED',
      !!(process.env.GLOBALPAYMENT_GENIUS_APP_ID && process.env.GLOBALPAYMENT_GENIUS_APP_KEY && process.env.GLOBALPAYMENT_GENIUS_COUNTRY)
    ) && !!(process.env.GLOBALPAYMENT_GENIUS_APP_ID && process.env.GLOBALPAYMENT_GENIUS_APP_KEY && process.env.GLOBALPAYMENT_GENIUS_COUNTRY),
    appId: envOr('GLOBALPAYMENT_GENIUS_APP_ID', ''),
    appKey: envOr('GLOBALPAYMENT_GENIUS_APP_KEY', ''),
    environment: envOr('GLOBALPAYMENT_GENIUS_ENV', 'sandbox'),
    accountName: envOr('GLOBALPAYMENT_GENIUS_ACCOUNT_NAME', 'transaction_processing'),
    tokenizationAccountName: envOr('GLOBALPAYMENT_GENIUS_TOKENIZATION_ACCOUNT_NAME', ''),
    country: envOr('GLOBALPAYMENT_GENIUS_COUNTRY', ''),
    currency: envOr('GLOBALPAYMENT_GENIUS_CURRENCY', 'USD'),
  },

  // GoDaddy Poynt Payment Bridge. Terminal card entry stays on the Poynt device.
  POYNT_TERMINAL: {
    type: 'poynt-terminal',
    name: 'GoDaddy Poynt Terminal',
    appId: envOr('POYNT_APP_ID', ''),
    privateKey: envOr('POYNT_PRIVATE_KEY', ''),
    privateKeyPath: envOr('POYNT_PRIVATE_KEY_PATH', ''),
    currency: envOr('POYNT_CURRENCY', 'USD').toUpperCase(),
    enabled: envBool('POYNT_TERMINAL_ENABLED', false) && Boolean(
      process.env.POYNT_APP_ID && (process.env.POYNT_PRIVATE_KEY || process.env.POYNT_PRIVATE_KEY_PATH)
    ),
  },

  // ============================================================
  // PROVIDERS
  // ============================================================
  PROVIDERS: {
    // Kurv uses its own hosted payment-request page. API keys remain server-side.
    kurv: {
      key: 'mykanos_kurv',
      type: 'kurv',
      name: 'MyKanOS Kurv',
      apiKey: KURV_API_KEY,
      environment: KURV_ENVIRONMENT,
      currency: envOr('KURV_CURRENCY', 'USD').toUpperCase(),
      enabled: Boolean(process.env.KURV_ENVIRONMENT && KURV_API_KEY && (
        (String(process.env.KURV_ENVIRONMENT || 'sandbox').toLowerCase() === 'sandbox' && process.env.KURV_API_KEY.startsWith('kp_test_')) ||
        (String(process.env.KURV_ENVIRONMENT || '').toLowerCase() === 'production' && process.env.KURV_API_KEY.startsWith('kp_live_'))
      )),
      basePriority: 8,
    },
    // --------------------------------------------------------
    // AUTHORIZE.NET
    // --------------------------------------------------------
    authorize: [
      // ⭐ Aktif: HamzaMedine
      {
        key: 'hamza_authorize',
        type: 'authorize',
        name: 'Authorize.net',
        environment: authorizeEnvironment('AUTHORIZE_HAMZA_ENVIRONMENT'),
        endpoint: authorizeEndpoint(authorizeEnvironment('AUTHORIZE_HAMZA_ENVIRONMENT')),

        // Credentials
        username: envOr('AUTHORIZE_HAMZA_USERNAME', ''),
        password: envOr('AUTHORIZE_HAMZA_PASSWORD', ''),
        apiLoginId: envOr('AUTHORIZE_HAMZA_LOGIN_ID', ''),
        transactionKey: envOr('AUTHORIZE_HAMZA_TXN_KEY', ''),
        clientKey: envOr('AUTHORIZE_HAMZA_CLIENT_KEY', ''),
        signatureKey: envOr('AUTHORIZE_HAMZA_SIG_KEY', ''),

        enabled: !!envOr('AUTHORIZE_HAMZA_LOGIN_ID', '') && !!envOr('AUTHORIZE_HAMZA_TXN_KEY', '') && !!envOr('AUTHORIZE_HAMZA_CLIENT_KEY', ''),
        basePriority: 10,
        avsRules: DEFAULT_AVS_RULES,
        cvvRules: DEFAULT_CVV_RULES,
      },

      // ⏸ Hintli (env ile aktifleştirilebilir)
      {
        key: 'hintli_authorize',
        type: 'authorize',
        name: 'Authorize.net (Hintli)',
        environment: authorizeEnvironment('AUTHORIZE_HINTLI_ENVIRONMENT'),
        endpoint: authorizeEndpoint(authorizeEnvironment('AUTHORIZE_HINTLI_ENVIRONMENT')),

        username: envOr('AUTHORIZE_USERNAME', ''),
        password: envOr('AUTHORIZE_PASSWORD', ''),
        apiLoginId: envOr('AUTHORIZE_API_LOGIN_ID', ''),
        transactionKey: envOr('AUTHORIZE_TRANSACTION_KEY', ''),
        clientKey: envOr('AUTHORIZE_CLIENT_KEY', ''),
        signatureKey: envOr('AUTHORIZE_SIGNATURE_KEY', ''),

        enabled: !!envOr('AUTHORIZE_API_LOGIN_ID', '') && !!envOr('AUTHORIZE_TRANSACTION_KEY', '') && !!envOr('AUTHORIZE_CLIENT_KEY', ''),
        basePriority: 10,
        avsRules: DEFAULT_AVS_RULES,
        cvvRules: DEFAULT_CVV_RULES,
      },

      // ⏸ Diamondscafford (env ile aktifleştirilebilir)
      {
        key: 'diamondscafford_authorize',
        type: 'authorize',
        name: 'Authorize.net (Diamondscafford)',
        environment: authorizeEnvironment('AUTHORIZE_DIAMOND_ENVIRONMENT'),
        endpoint: authorizeEndpoint(authorizeEnvironment('AUTHORIZE_DIAMOND_ENVIRONMENT')),

        username: envOr('AUTHORIZE_USERNAME', ''),
        password: envOr('AUTHORIZE_PASSWORD', ''),
        apiLoginId: envOr('AUTHORIZE_DIAMOND_LOGIN_ID', ''),
        transactionKey: envOr('AUTHORIZE_DIAMOND_TXN_KEY', ''),
        clientKey: envOr('AUTHORIZE_CLIENT_KEY', ''),
        signatureKey: envOr('AUTHORIZE_SIGNATURE_KEY', ''),

        enabled: !!envOr('AUTHORIZE_DIAMOND_LOGIN_ID', '') && !!envOr('AUTHORIZE_DIAMOND_TXN_KEY', '') && !!envOr('AUTHORIZE_CLIENT_KEY', ''),
        basePriority: 10,
        avsRules: DEFAULT_AVS_RULES,
        cvvRules: DEFAULT_CVV_RULES,
      },

      // ⏸ SammyLogi
      {
        key: 'SammyLogi_authorize',
        type: 'authorize',
        name: 'Authorize.net (SammyLogi)',
        environment: authorizeEnvironment('AUTHORIZE_SAMMY_ENVIRONMENT'),
        endpoint: authorizeEndpoint(authorizeEnvironment('AUTHORIZE_SAMMY_ENVIRONMENT')),

        username: envOr('AUTHORIZE_USERNAME', ''),
        password: envOr('AUTHORIZE_PASSWORD', ''),
        apiLoginId: envOr('AUTHORIZE_SAMMY_LOGIN_ID', ''),
        transactionKey: envOr('AUTHORIZE_SAMMY_TXN_KEY', ''),
        clientKey: envOr('AUTHORIZE_CLIENT_KEY', ''),
        signatureKey: envOr('AUTHORIZE_SIGNATURE_KEY', ''),

        enabled: !!envOr('AUTHORIZE_SAMMY_LOGIN_ID', '') && !!envOr('AUTHORIZE_SAMMY_TXN_KEY', '') && !!envOr('AUTHORIZE_CLIENT_KEY', ''),
        basePriority: 10,
        avsRules: DEFAULT_AVS_RULES,
        cvvRules: DEFAULT_CVV_RULES,
      },
      // ⏸ Acaysoftware
      {
        key: 'acaysoftware_authorize',
        type: 'authorize',
        name: 'Authorize.net (Acaysoftware)',
        environment: authorizeEnvironment('AUTHORIZE_ACAY_ENVIRONMENT'),
        endpoint: authorizeEndpoint(authorizeEnvironment('AUTHORIZE_ACAY_ENVIRONMENT')),
        username: envOr('AUTHORIZE_USERNAME', ''),
        password: envOr('AUTHORIZE_PASSWORD', ''),
        apiLoginId: envOr('AUTHORIZE_ACAY_LOGIN_ID', ''),
        transactionKey: envOr('AUTHORIZE_ACAY_TXN_KEY', ''),
        clientKey: envOr('AUTHORIZE_CLIENT_KEY', ''),
        signatureKey: envOr('AUTHORIZE_SIGNATURE_KEY', ''),

        enabled: !!envOr('AUTHORIZE_ACAY_LOGIN_ID', '') && !!envOr('AUTHORIZE_ACAY_TXN_KEY', '') && !!envOr('AUTHORIZE_CLIENT_KEY', ''),
        basePriority: 10,
        avsRules: DEFAULT_AVS_RULES,
        cvvRules: DEFAULT_CVV_RULES,
      },
          {
        key: 'mykanos_authorize',
        type: 'authorize',
        name: 'Authorize.net (MYKANOS)',
        environment: authorizeEnvironment('AUTHORIZE_MYKANOS_ENVIRONMENT'),
        endpoint: authorizeEndpoint(authorizeEnvironment('AUTHORIZE_MYKANOS_ENVIRONMENT')),
        username: envOr('AUTHORIZE_MYKANOS_USERNAME', ''),
        password: envOr('AUTHORIZE_MYKANOS_PASSWORD', ''),
        apiLoginId: envOr('AUTHORIZE_MYKANOS_LOGIN_ID', ''),
        transactionKey: envOr('AUTHORIZE_MYKANOS_TRANSACTION_KEY', ''),
        clientKey: envOr('AUTHORIZE_MYKANOS_PUBLIC_KEY', ''),
        signatureKey: envOr('AUTHORIZE_MYKANOS_SIGNATURE_KEY', ''),

        enabled: !!envOr('AUTHORIZE_MYKANOS_LOGIN_ID', '') &&
          !!envOr('AUTHORIZE_MYKANOS_TRANSACTION_KEY', '') && !!envOr('AUTHORIZE_MYKANOS_PUBLIC_KEY', ''),
        basePriority: 10,
        avsRules: DEFAULT_AVS_RULES,
        cvvRules: DEFAULT_CVV_RULES,
      },
    ],

    // --------------------------------------------------------
    // CLOVER
    // ⚠️ Public Key token endpoint, Private Key charge/capture/refund
    // --------------------------------------------------------
    clover: [
      // ⭐ HamzaMedine — HAMZA AND MADINA HALAL
      // ⚠️ Mevcut public key (fac77958-...) REVOKE edilmiş →
      //    `.env`'e CLOVER_HAMZA_PUBLIC_KEY olarak yeni UUID gir.
      {
        key: 'clover3',
        type: 'clover',
        name: 'HamzaMedine',
        currency: 'USD', // TODO: Charge 400 derse CAD dene
        zeroAuth: true, // ⭐ $0 auth destekliyor (test edilmedi — muhtemelen evet)
        chargeUrl: 'https://scl.clover.com/v1/charges',
        merchantId: envOr('CLOVER_HAMZA_MERCHANT_ID', ''),
        publicKey: envOr('CLOVER_HAMZA_PUBLIC_KEY', ''),
        privateKey: envOr('CLOVER_HAMZA_PRIVATE_KEY', ''),
        ecommercePrivateKey: envOr('CLOVER_HAMZA_ECOMMERCE_PRIVATE_KEY', ''),
        // ⭐ YENİ — static proxy
        staticProxy: process.env.CLOVER_STATIC_PROXY, // "http://user:pass@1.2.3.4:8080"
        forwardedFor: process.env.CLOVER_FORWARDED_FOR, // "203.0.113.42" (opsiyonel)
        enabled: !!(envOr('CLOVER_HAMZA_MERCHANT_ID', '') && envOr('CLOVER_HAMZA_PUBLIC_KEY', '') && envOr('CLOVER_HAMZA_PRIVATE_KEY', '')),
        basePriority: 5,
      },

      // ⏸ BOOSTEDEURO
      {
        key: 'BOOSTEDEURO_clover',
        type: 'clover',
        name: 'BOOSTEDEURO (Clover)',
        currency: envOr('CLOVER_BOOSTEDEURO_CURRENCY', 'EUR'),
        chargeUrl: 'https://scl.clover.com/v1/charges',

        merchantId: envOr('CLOVER_BOOSTEDEURO_MERCHANT_ID', ''),
        publicKey: envOr('CLOVER_BOOSTEDEURO_PUBLIC_KEY', ''),
        privateKey: envOr('CLOVER_BOOSTEDEURO_PRIVATE_KEY', ''),
        ecommercePrivateKey: envOr('CLOVER_BOOSTEDEURO_ECOMMERCE_PRIVATE_KEY', ''),

        enabled: !!(envOr('CLOVER_BOOSTEDEURO_MERCHANT_ID', '') && envOr('CLOVER_BOOSTEDEURO_PUBLIC_KEY', '') && envOr('CLOVER_BOOSTEDEURO_PRIVATE_KEY', '')),
        basePriority: 5,
      },

      // ⏸ Acaysoftware
      {
        key: 'acaysoftware_clover',
        type: 'clover',
        name: 'acaysoftware (Clover)',
        currency: envOr('CLOVER_ACAYSOFTWARE_CURRENCY', 'USD'),
        chargeUrl: 'https://scl.clover.com/v1/charges',

        merchantId: envOr('CLOVER_ACAYSOFTWARE_MERCHANT_ID', ''),
        publicKey: envOr('CLOVER_ACAYSOFTWARE_PUBLIC_KEY', ''),
        privateKey: envOr('CLOVER_ACAYSOFTWARE_PRIVATE_KEY', ''),
        ecommercePrivateKey: envOr('CLOVER_ACAYSOFTWARE_ECOMMERCE_PRIVATE_KEY', ''),

        enabled: !!(envOr('CLOVER_ACAYSOFTWARE_MERCHANT_ID', '') && envOr('CLOVER_ACAYSOFTWARE_PUBLIC_KEY', '') && envOr('CLOVER_ACAYSOFTWARE_PRIVATE_KEY', '')),
        basePriority: 5,
      },

      // ⭐ S&S Auto express — Kanada
      {
        key: 'SNSAUTO_clover',
        type: 'clover',
        name: 'SNSAUTO (S&S Auto express)',
        currency: envOr('CLOVER_SNS_CURRENCY', 'CAD'), // ⭐ Curl ile doğrulandı
        zeroAuth: false, // ⭐ $0 auth destekliyor (test edilmedi — muhtemelen evet)
        chargeUrl: 'https://scl.clover.com/v1/charges',

        merchantId: envOr('CLOVER_SNS_MERCHANT_ID', ''),
        publicKey: envOr('CLOVER_SNS_PUBLIC_KEY', ''),
        privateKey: envOr('CLOVER_SNS_PRIVATE_KEY', ''),
        ecommercePrivateKey: envOr('CLOVER_SNS_ECOMMERCE_PRIVATE_KEY', ''),

        enabled: !!(envOr('CLOVER_SNS_MERCHANT_ID', '') && envOr('CLOVER_SNS_PUBLIC_KEY', '') && envOr('CLOVER_SNS_PRIVATE_KEY', '')),
        basePriority: 5,
      },
      {
        key: 'mykanos_clover',
        type: 'clover',
        name: 'mykanos (Clover)',
        currency: 'USD',
        zeroAuth: true,
        chargeUrl: 'https://scl.clover.com/v1/charges',
        tokenUrl: 'https://token.clover.com/v1/tokens',
        ecomind: envOr('CLOVER_ECOMIND', 'moto'), // ⭐ EKLE
        merchantId: envOr('CLOVER_MYKANOS_MERCHANT_ID', ''),
        publicKey: envOr('CLOVER_MYKANOS_PUBLIC_KEY', ''),
        privateKey: envOr('CLOVER_MYKANOS_PRIVATE_KEY', ''),
        ecommercePrivateKey: envOr('CLOVER_MYKANOS_ECOMMERCE_PRIVATE_KEY', ''),
        // ⭐ YENİ — static proxy
        staticProxy: process.env.CLOVER_STATIC_PROXY, // "http://user:pass@1.2.3.4:8080"
        forwardedFor: process.env.CLOVER_FORWARDED_FOR, // "203.0.113.42" (opsiyonel)
        enabled: !!(envOr('CLOVER_MYKANOS_MERCHANT_ID', '') && envOr('CLOVER_MYKANOS_PUBLIC_KEY', '') && envOr('CLOVER_MYKANOS_PRIVATE_KEY', '')),
        basePriority: 5,
      },
      {
        key: 'ramazanauto',
        type: 'clover',
        name: 'ramazanauto (Clover)',
        currency: 'USD', // TODO: Charge 400 derse CAD dene
        zeroAuth: false, // ⭐ $0 auth destekliyor (test edilmedi — muhtemelen evet)
        chargeUrl: 'https://scl.clover.com/v1/charges',
        merchantId: envOr('CLOVER_RAMAZANAUTO_MERCHANT_ID', ''),
        publicKey: envOr('CLOVER_RAMAZANAUTO_PUBLIC_KEY', ''),
        privateKey: envOr('CLOVER_RAMAZANAUTO_PRIVATE_KEY', ''),
        ecommercePrivateKey: envOr('CLOVER_RAMAZANAUTO_ECOMMERCE_PRIVATE_KEY', ''),
        ecomind: envOr('CLOVER_ECOMIND', 'moto'), // ⭐ EKLE
        // ⭐ YENİ — static proxy
        staticProxy: process.env.CLOVER_STATIC_PROXY, // "http://user:pass@1.2.3.4:8080"
        forwardedFor: process.env.CLOVER_FORWARDED_FOR, // "203.0.113.42" (opsiyonel)
        enabled: false, // ⭐ Aktif (env ile devre dışı bırakılabilir)
        basePriority: 5,
      },
    ],


    // --------------------------------------------------------
    // STRIPE
    // --------------------------------------------------------
    stripe: {
      type: 'stripe',
      name: 'Stripe',
      apiKey: envOr('STRIPE_SECRET_KEY', ''),
      publishedKey: envOr('STRIPE_PUBLISHABLE_KEY', ''),
      enabled: envBool('STRIPE_ENABLED', !!process.env.STRIPE_SECRET_KEY),
      basePriority: 8,
    },
    // --------------------------------------------------------
    // MONERIS
    // --------------------------------------------------------
    moneris: {
      type: 'moneris',
      name: 'Moneris',
      enabled: envBool('MONERIS_ENABLED', false),
      basePriority: 6,
      environment: envOr('MONERIS_ENVIRONMENT', 'production'),
      baseUrl: envOr('MONERIS_BASE_URL', 'https://api.moneris.io'),
      sandboxBaseUrl: envOr('MONERIS_SANDBOX_BASE_URL', 'https://api.sb.moneris.io'),

      clientId: envOr('MONERIS_CLIENT_ID', ''),
      clientSecret: envOr('MONERIS_CLIENT_SECRET', ''),
      apiKey: envOr('MONERIS_API_KEY', ''),
      merchantId: envOr('MONERIS_MERCHANT_ID', ''),

      apiVersion: envOr('MONERIS_API_VERSION', '2024-09-17'),
      scope: envOr('MONERIS_SCOPE', 'payment.write'),
      currency: envOr('MONERIS_CURRENCY', 'CAD'),
      timeout: Number(envOr('MONERIS_TIMEOUT', '30000')),
    },

    // --------------------------------------------------------
    // myPOS ePOS
    // --------------------------------------------------------
    mypos: {
      type: 'mypos',
      name: 'myPOS ePOS',
      environment: envOr('MYPOS_ENVIRONMENT', 'demo'),

      integrationClientId: envOr('MYPOS_INTEGRATION_CLIENT_ID', ''),
      integrationClientSecret: envOr('MYPOS_INTEGRATION_CLIENT_SECRET', ''),
      partnerId: envOr('MYPOS_PARTNER_ID', ''),
      applicationId: envOr('MYPOS_APPLICATION_ID', ''),
      merchantClientId: envOr('MYPOS_MERCHANT_CLIENT_ID', ''),
      merchantClientSecret: envOr('MYPOS_MERCHANT_CLIENT_SECRET', ''),
      terminalId: envOr('MYPOS_TERMINAL_ID', ''),

      currency: envOr('MYPOS_CURRENCY', 'EUR'),
      appName: envOr('MYPOS_APP_NAME', 'Manager POS'),
      appVersion: envOr('MYPOS_APP_VERSION', '1.0.0'),
      timeout: Number(envOr('MYPOS_TIMEOUT', '30000')),

      enabled: envBool(
        'MYPOS_ENABLED',
        !!(
          process.env.MYPOS_INTEGRATION_CLIENT_ID &&
          process.env.MYPOS_INTEGRATION_CLIENT_SECRET &&
          process.env.MYPOS_PARTNER_ID &&
          process.env.MYPOS_APPLICATION_ID &&
          process.env.MYPOS_MERCHANT_CLIENT_ID &&
          process.env.MYPOS_MERCHANT_CLIENT_SECRET &&
          process.env.MYPOS_TERMINAL_ID
        )
      ),
      basePriority: 1,
    },

    // PayPal Orders v2 hosted approval flow. Credentials stay in environment variables.
    paypal: {
      type: 'paypal',
      name: 'PayPal Checkout',
      clientId: envOr('PAYPAL_CLIENT_ID', ''),
      clientSecret: envOr('PAYPAL_CLIENT_SECRET', ''),
      environment: envOr('PAYPAL_ENVIRONMENT', 'sandbox'),
      currency: envOr('PAYPAL_CURRENCY', 'USD'),
      returnUrl: envOr('PAYPAL_RETURN_URL', ''),
      cancelUrl: envOr('PAYPAL_CANCEL_URL', ''),
      enabled: Boolean(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET) &&
        envBool('PAYPAL_ENABLED', true),
      basePriority: 1,
    },
    paypalDiamondNvp: {
      type: 'paypal-nvp',
      name: 'PayPal NVP Diamond',
      apiUsername: envOr('PAYPAL_DIAMOND_USERNAME', ''),
      apiPassword: envOr('PAYPAL_DIAMOND_PASSWORD', ''),
      certificateFile: envOr('PAYPAL_NVP_CERT_FILENAME', 'PAYPAL_DIAMOND_cert_key_pem.txt'),
      certificatePassphrase: envOr('PAYPAL_NVP_CERT_PASSPHRASE', ''),
      environment: envOr('PAYPAL_NVP_ENVIRONMENT', 'sandbox'),
      currency: envOr('PAYPAL_DIAMOND_CURRENCY', envOr('PAYPAL_CURRENCY', 'USD')),
      returnUrl: envOr('PAYPAL_NVP_RETURN_URL', envOr('PAYPAL_RETURN_URL', '')),
      cancelUrl: envOr('PAYPAL_NVP_CANCEL_URL', envOr('PAYPAL_CANCEL_URL', '')),
      enabled: Boolean(process.env.PAYPAL_DIAMOND_USERNAME && process.env.PAYPAL_DIAMOND_PASSWORD) &&
        envBool('PAYPAL_NVP_ENABLED', false),
      basePriority: 1,
    },
  },
};

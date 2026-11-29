const config = require('../config');
const db = require('../db');
const ProviderFactory = require('../core/ProviderFactory');
const { providerConfigEntries } = require('../utils/providerConfigEntries');
const { encrypt, decrypt } = require('../utils/processorVault');
const { getSettings } = require('./settings');

// Expose only integrations that accept provider tokens, hosted checkout, or
// card-present terminal requests. Raw-card verification adapters stay out.
const SUPPORTED_TYPES = new Set([
  'clover', 'authorize', 'stripe', 'moneris', 'mypos',
  'globalpayments-genius', 'paypal', 'paypal-nvp', 'kurv',
]);
const CREDENTIAL_FIELDS = {
  clover: ['merchantId', 'publicKey', 'privateKey'],
  authorize: ['apiLoginId', 'transactionKey', 'clientKey'],
  stripe: ['apiKey'],
  moneris: ['merchantId'],
  mypos: ['integrationClientId', 'integrationClientSecret', 'partnerId', 'applicationId', 'merchantClientId', 'merchantClientSecret', 'terminalId'],
  'globalpayments-genius': ['appId', 'appKey', 'accountName', 'country'],
  paypal: ['clientId', 'clientSecret'],
  'paypal-nvp': ['apiUsername', 'apiPassword', 'certificateFile'],
  kurv: ['apiKey'],
};
const TYPE_OPERATIONS = {
  clover: ['sale', 'preauth', 'capture', 'refund', 'void'],
  authorize: ['sale', 'preauth', 'capture', 'refund', 'void'],
  stripe: ['sale', 'preauth', 'capture', 'refund', 'void'],
  moneris: ['sale', 'preauth', 'capture', 'refund', 'void'],
  mypos: ['sale'],
  'globalpayments-genius': ['sale', 'preauth', 'capture', 'refund', 'void'],
  paypal: ['sale', 'capture', 'refund'],
  'paypal-nvp': ['sale', 'capture'],
  kurv: ['sale'],
};
const ALL_OPERATIONS = new Set(['sale', 'preauth', 'capture', 'refund', 'void']);

function clean(value, max = 500) { return String(value || '').trim().slice(0, max); }
function normalizeKey(value) {
  const key = clean(value, 64).toLowerCase();
  if (!/^[a-z][a-z0-9_-]{1,63}$/.test(key)) throw Object.assign(new Error('Provider key 2-64 karakter olmalı; harf ile başlamalı.'), { statusCode: 400 });
  return key;
}
function providerOperations(provider) {
  const caps = typeof provider?.capabilities === 'function' ? provider.capabilities() : provider?.capabilities || {};
  const supports = (op) => caps[op] === true;
  const operations = [];
  if (supports('sale') || typeof provider?.sale === 'function' || caps.hostedCheckout === true || caps.hostedPaymentRequest === true) operations.push('sale');
  if (supports('preAuthorization') || typeof provider?.preAuth === 'function' || typeof provider?.preauth === 'function') operations.push('preauth');
  if (supports('capture') || typeof provider?.capture === 'function') operations.push('capture');
  if (supports('refund') || typeof provider?.refund === 'function') operations.push('refund');
  if (supports('void') || typeof provider?.voidTransaction === 'function') operations.push('void');
  return operations.length ? operations : ['sale'];
}
function normalizeOperations(type, value, supported = TYPE_OPERATIONS[type] || ['sale']) {
  if (value === undefined) return supported;
  if (!Array.isArray(value) || value.some((op) => !ALL_OPERATIONS.has(op) || !supported.includes(op))) {
    throw Object.assign(new Error('Bu provider türü için işlem seçimi geçersiz.'), { statusCode: 400 });
  }
  return [...new Set(value)];
}
function normalizeConfig(input, existing = {}) {
  const type = clean(input.type || existing.type, 30).toLowerCase();
  if (!SUPPORTED_TYPES.has(type)) throw Object.assign(new Error('Bu provider türü hosted/tokenized ödeme veya yetkili terminal desteğiyle kullanılamıyor.'), { statusCode: 400 });
  const merged = { ...existing, ...input, type };
  const result = {
    key: normalizeKey(input.key || existing.key), type,
    name: clean(input.name || existing.name, 100),
    currency: clean(input.currency || existing.currency || 'USD', 3).toUpperCase(),
    enabled: true,
  };
  if (!result.name) throw Object.assign(new Error('Provider adı gerekli.'), { statusCode: 400 });
  if (!/^[A-Z]{3}$/.test(result.currency)) throw Object.assign(new Error('Üç harfli para birimi kodu gerekli.'), { statusCode: 400 });
  for (const field of CREDENTIAL_FIELDS[type]) {
    result[field] = clean(input[field] || existing[field] || merged[field], 4096);
    if (!result[field] && !(type === 'moneris' && ['clientId', 'clientSecret', 'apiKey'].includes(field))) {
      throw Object.assign(new Error(`${field} gerekli.`), { statusCode: 400 });
    }
  }
  if (type === 'clover') {
    result.environment = clean(merged.environment || 'sandbox', 20).toLowerCase();
    if (!['sandbox', 'production'].includes(result.environment)) throw Object.assign(new Error('Clover ortamı sandbox veya production olmalı.'), { statusCode: 400 });
    result.tokenUrl = result.environment === 'production' ? 'https://token.clover.com/v1/tokens' : 'https://token-sandbox.dev.clover.com/v1/tokens';
    result.chargeUrl = result.environment === 'production' ? 'https://scl.clover.com/v1/charges' : 'https://scl-sandbox.dev.clover.com/v1/charges';
    result.ecommercePrivateKey = clean(merged.ecommercePrivateKey || result.privateKey, 4096);
  }
  if (type === 'authorize') {
    result.environment = clean(merged.environment || 'production', 20).toLowerCase();
    if (!['sandbox', 'production'].includes(result.environment)) throw Object.assign(new Error('Authorize.Net ortamı sandbox veya production olmalı.'), { statusCode: 400 });
    result.endpoint = result.environment === 'production' ? 'https://api.authorize.net/xml/v1/request.api' : 'https://apitest.authorize.net/xml/v1/request.api';
  }
  if (type === 'paypal' || type === 'paypal-nvp') {
    result.environment = clean(merged.environment || 'sandbox', 20).toLowerCase();
    if (!['sandbox', 'production'].includes(result.environment)) throw Object.assign(new Error('PayPal ortamı sandbox veya production olmalı.'), { statusCode: 400 });
    result.returnUrl = clean(merged.returnUrl, 1000); result.cancelUrl = clean(merged.cancelUrl, 1000);
    if (![result.returnUrl, result.cancelUrl].every((url) => /^https:\/\//i.test(url))) throw Object.assign(new Error('PayPal dönüş ve iptal URL’leri HTTPS olmalı.'), { statusCode: 400 });
  }
  if (type === 'stripe' && !/^(?:sk|rk)_(?:test|live)_/.test(result.apiKey)) {
    throw Object.assign(new Error('Stripe secret/restricted key biçimi geçersiz.'), { statusCode: 400 });
  }
  if (type === 'moneris') {
    result.environment = clean(merged.environment || 'sandbox', 20).toLowerCase();
    if (!['sandbox', 'production'].includes(result.environment)) throw Object.assign(new Error('Moneris ortamı sandbox veya production olmalı.'), { statusCode: 400 });
    result.apiKey = clean(merged.apiKey, 4096);
    result.clientId = clean(merged.clientId, 500);
    result.clientSecret = clean(merged.clientSecret, 4096);
    if (!result.apiKey && !(result.clientId && result.clientSecret)) {
      throw Object.assign(new Error('Moneris API key veya client ID/secret çifti gerekli.'), { statusCode: 400 });
    }
  }
  if (type === 'mypos') {
    result.environment = clean(merged.environment || 'sandbox', 20).toLowerCase();
    if (!['sandbox', 'production'].includes(result.environment)) throw Object.assign(new Error('myPOS ortamı sandbox veya production olmalı.'), { statusCode: 400 });
    if (!/^\d{8}$/.test(result.terminalId)) throw Object.assign(new Error('myPOS terminal ID sekiz haneli olmalı.'), { statusCode: 400 });
  }
  if (type === 'globalpayments-genius') {
    result.environment = clean(merged.environment || 'sandbox', 20).toLowerCase();
    if (!['sandbox', 'production'].includes(result.environment)) throw Object.assign(new Error('Global Payments ortamı sandbox veya production olmalı.'), { statusCode: 400 });
    if (!/^[A-Z]{2}$/.test(result.country)) throw Object.assign(new Error('Global Payments ülke kodu iki harfli ISO kodu olmalı.'), { statusCode: 400 });
  }
  if (type === 'paypal-nvp') {
    result.certificateFile = clean(merged.certificateFile, 180);
    result.certificatePassphrase = clean(merged.certificatePassphrase, 1024);
  }
  if (type === 'kurv') {
    result.environment = clean(merged.environment || 'sandbox', 20).toLowerCase();
    if (!['sandbox', 'production'].includes(result.environment)) throw Object.assign(new Error('Kurv ortamı sandbox veya production olmalı.'), { statusCode: 400 });
    const prefix = result.environment === 'production' ? 'kp_live_' : 'kp_test_';
    if (!result.apiKey.startsWith(prefix)) throw Object.assign(new Error(`Kurv ${result.environment} ortamı için ${prefix} ile başlayan API key gerekli.`), { statusCode: 400 });
  }
  return result;
}
function hasCredentials(type, value = {}) {
  if (type === 'kurv') {
    const prefix = value.environment === 'production' ? 'kp_live_' : 'kp_test_';
    return Boolean(value.apiKey && value.apiKey.startsWith(prefix));
  }
  if (type === 'moneris') return Boolean(value.merchantId && (value.apiKey || (value.clientId && value.clientSecret)));
  return (CREDENTIAL_FIELDS[type] || []).every((field) => Boolean(value[field]));
}
function hasProviderCredentials(type, value = {}) {
  if (type === 'kurv') return hasCredentials(type, value);
  if (CREDENTIAL_FIELDS[type]) return hasCredentials(type, value);
  return Object.entries(value).some(([field, item]) => /(secret|password|token|api.?key|private.?key|transaction.?key|merchant.?id|login.?id|username|app.?id)/i.test(field) && Boolean(item));
}
function publicProvider(key, cfg, available, enabled, managed, priority, operations) {
  const capabilities = cfg.type === 'paypal' ? { hostedCheckout: true, capture: true, refund: true }
    : cfg.type === 'paypal-nvp' ? { hostedCheckout: true, capture: true }
      : cfg.type === 'authorize' ? { sale: true, preauth: true, capture: true, refund: true, void: true, hostedTokenization: true }
        : cfg.type === 'clover' ? { sale: true, preauth: true, capture: true, refund: true, void: true, tokenizedPayment: true }
          : cfg.type === 'kurv' ? { hostedPaymentRequest: true }
          : cfg.type === 'stripe' ? { tokenizedPayment: true, hostedCheckout: true }
            : cfg.type === 'moneris' ? { tokenizedPayment: true, hostedTokenization: true }
              : cfg.type === 'mypos' ? { terminalPayment: true }
                : cfg.type === 'globalpayments-genius' ? { tokenizedPayment: true, hostedTokenization: true }
          : { sale: true };
  return {
    key, name: cfg.name || key, label: `${cfg.name || key}${cfg.currency ? ` (${cfg.currency})` : ''}`,
    type: cfg.type, currency: cfg.currency || 'USD', enabled: Boolean(enabled), available: Boolean(available), managed,
    hasCredentials: hasCredentials(cfg.type, cfg), environment: cfg.environment || null,
    ...(cfg.type === 'paypal-nvp' ? { certificateFile: cfg.certificateFile || null } : {}),
    priority: Number(priority) || 100, operations: operations || TYPE_OPERATIONS[cfg.type] || [], capabilities,
  };
}

class ProviderRegistry {
  constructor(paymentProviders) { this.paymentProviders = paymentProviders; this.loaded = false; this.dynamicConfigs = new Map(); this.dynamicVersions = new Map(); }

  async ensureLoaded() {
    if (this.loaded) return;
    const settings = await getSettings();
    const legacyOverrides = settings?.charge_provider_overrides || {};
    for (const [key, cfg] of providerConfigEntries(config.PROVIDERS || {})) {
      if (!cfg?.type) continue;
      if (!this.paymentProviders[key]) {
        try { this.paymentProviders[key] = ProviderFactory.create(key, cfg).provider; } catch (_) { /* unsupported provider remains visible but unavailable */ }
      }
      const allowedOperations = providerOperations(this.paymentProviders[key]);
      const fields = CREDENTIAL_FIELDS[cfg.type] || [];
      const publicConfig = Object.fromEntries(Object.entries(cfg).filter(([field]) => !fields.includes(field) && !/secret|password|token|key|credential/i.test(field)));
      await db.pool.query(
        `INSERT INTO payment_provider_catalog(provider_key, provider_type, display_name, currency, enabled, priority, operations, managed, config_public)
         VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,FALSE,$8::jsonb)
         ON CONFLICT(provider_key) DO UPDATE SET provider_type=EXCLUDED.provider_type, display_name=EXCLUDED.display_name,
           currency=EXCLUDED.currency, config_public=EXCLUDED.config_public, updated_at=NOW()`,
        [key, cfg.type, cfg.name || key, cfg.currency || 'USD', Object.prototype.hasOwnProperty.call(legacyOverrides, key) ? legacyOverrides[key] === true : cfg.enabled === true,
          Number(cfg.basePriority) || 100, JSON.stringify(allowedOperations), JSON.stringify(publicConfig)]
      );
    }
    for (const [key, record] of Object.entries(settings?.dynamic_payment_providers || {})) {
      try {
        const saved = decrypt(record.encryptedConfig);
        const normalized = normalizeConfig({ ...saved, key });
        await db.pool.query(
          `INSERT INTO payment_provider_catalog(provider_key,provider_type,display_name,currency,enabled,priority,operations,managed,encrypted_config)
           VALUES($1,$2,$3,$4,$5,100,$6::jsonb,TRUE,$7::jsonb) ON CONFLICT(provider_key) DO NOTHING`,
          [key, normalized.type, normalized.name, normalized.currency, settings.charge_provider_overrides?.[key] === true,
            JSON.stringify(TYPE_OPERATIONS[normalized.type] || ['sale']), JSON.stringify(record.encryptedConfig)]
        );
      } catch (error) {
        console.error(`[PROVIDER-REGISTRY] legacy provider import failed: ${key} (${error.code || 'CONFIG_ERROR'})`);
      }
    }
    const records = await db.pool.query('SELECT *, updated_at::text AS catalog_version FROM payment_provider_catalog WHERE managed=TRUE ORDER BY provider_key');
    for (const row of records.rows) {
      try {
        if (!row.encrypted_config) continue;
        const normalized = normalizeConfig({ ...decrypt(row.encrypted_config), key: row.provider_key });
        this.dynamicConfigs.set(row.provider_key, normalized);
        this.paymentProviders[row.provider_key] = ProviderFactory.create(row.provider_key, normalized).provider;
        this.dynamicVersions.set(row.provider_key, row.catalog_version);
      } catch (error) {
        console.error(`[PROVIDER-REGISTRY] encrypted provider unavailable: ${row.provider_key} (${error.code || 'CONFIG_ERROR'})`);
      }
    }
    this.loaded = true;
  }

  async refreshManagedProviders() {
    const result = await db.pool.query('SELECT provider_key, encrypted_config, updated_at::text AS catalog_version FROM payment_provider_catalog WHERE managed=TRUE');
    const seen = new Set();
    for (const row of result.rows) {
      const key = row.provider_key;
      const version = row.catalog_version;
      seen.add(key);
      if (this.dynamicVersions.get(key) === version) continue;
      try {
        const normalized = normalizeConfig({ ...decrypt(row.encrypted_config), key });
        const provider = ProviderFactory.create(key, normalized).provider;
        this.dynamicConfigs.set(key, normalized);
        this.paymentProviders[key] = provider;
        this.dynamicVersions.set(key, version);
      } catch (error) {
        console.error(`[PROVIDER-REGISTRY] managed provider refresh failed: ${key} (${error.code || 'CONFIG_ERROR'})`);
      }
    }
    for (const key of this.dynamicConfigs.keys()) {
      if (seen.has(key)) continue;
      this.dynamicConfigs.delete(key);
      this.dynamicVersions.delete(key);
      delete this.paymentProviders[key];
    }
  }

  async list() {
    await this.ensureLoaded();
    await this.refreshManagedProviders();
    const result = await db.pool.query('SELECT * FROM payment_provider_catalog ORDER BY priority, display_name, provider_key');
    return result.rows.map((row) => {
      const cfg = this.dynamicConfigs.get(row.provider_key) || { ...row.config_public, key: row.provider_key, type: row.provider_type, name: row.display_name, currency: row.currency };
      const runtimeProvider = this.paymentProviders[row.provider_key];
      const credentialsPresent = hasProviderCredentials(row.provider_type, runtimeProvider?.config || cfg);
      // Existing enabled config providers stay available across rollout even if
      // their credential field names do not match the generic presence heuristic.
      const available = Boolean(runtimeProvider && credentialsPresent);
      const item = publicProvider(row.provider_key, cfg, available, row.enabled, row.managed, row.priority, row.operations);
      item.operationPriorities = row.operation_priorities && typeof row.operation_priorities === 'object' ? row.operation_priorities : {};
      item.supportedOperations = providerOperations(this.paymentProviders[row.provider_key]);
      item.hasCredentials = credentialsPresent;
      return item;
    });
  }

  async create(input) {
    await this.ensureLoaded();
    const normalized = normalizeConfig(input);
    const { provider } = ProviderFactory.create(normalized.key, normalized);
    const operations = normalizeOperations(normalized.type, input.operations);
    await db.pool.query(
      `INSERT INTO payment_provider_catalog(provider_key,provider_type,display_name,currency,enabled,priority,operations,managed,encrypted_config)
       VALUES($1,$2,$3,$4,FALSE,$5,$6::jsonb,TRUE,$7::jsonb)`,
      [normalized.key, normalized.type, normalized.name, normalized.currency, Math.max(1, Number(input.priority) || 100), JSON.stringify(operations), JSON.stringify(encrypt(normalized))]
    );
    this.dynamicConfigs.set(normalized.key, normalized);
    this.dynamicVersions.delete(normalized.key);
    return publicProvider(normalized.key, normalized, true, false, true, input.priority, operations);
  }

  async update(keyInput, input) {
    await this.ensureLoaded();
    await this.refreshManagedProviders();
    const key = normalizeKey(keyInput);
    const current = this.dynamicConfigs.get(key);
    if (!current) throw Object.assign(new Error('Yalnızca panelden eklenen provider kimlik bilgileri düzenlenebilir; katalog ayarlarını doğrudan güncelleyebilirsiniz.'), { statusCode: 404 });
    const normalized = normalizeConfig({ ...current, ...input, key }, current);
    const operations = normalizeOperations(normalized.type, input.operations);
    const priority = Math.max(1, Number(input.priority) || 100);
    const { provider } = ProviderFactory.create(key, normalized);
    await db.pool.query(
      `UPDATE payment_provider_catalog SET display_name=$2,currency=$3,priority=$4,operations=$5::jsonb,encrypted_config=$6::jsonb,updated_at=NOW() WHERE provider_key=$1`,
      [key, normalized.name, normalized.currency, priority, JSON.stringify(operations), JSON.stringify(encrypt(normalized))]
    );
    this.paymentProviders[key] = provider; this.dynamicConfigs.set(key, normalized);
    this.dynamicVersions.delete(key);
    const rows = await db.pool.query('SELECT enabled FROM payment_provider_catalog WHERE provider_key=$1', [key]);
    return publicProvider(key, normalized, true, rows.rows[0]?.enabled, true, priority, operations);
  }

  async setEnabled(keyInput, enabled) {
    await this.ensureLoaded();
    await this.refreshManagedProviders();
    const key = normalizeKey(keyInput);
    if (typeof enabled !== 'boolean') throw Object.assign(new Error('Provider durumu geçersiz.'), { statusCode: 400 });
    if (enabled && (!this.paymentProviders[key] || !hasProviderCredentials(this.paymentProviders[key].type, this.paymentProviders[key].config || {}))) {
      throw Object.assign(new Error('Provider kimlik bilgileri yapılandırılmamış veya provider yüklenemiyor.'), { statusCode: 409 });
    }
    const result = await db.pool.query('UPDATE payment_provider_catalog SET enabled=$2,updated_at=NOW() WHERE provider_key=$1 RETURNING provider_key', [key, enabled]);
    if (!result.rowCount) throw Object.assign(new Error('Provider bulunamadı.'), { statusCode: 404 });
    return { key, enabled };
  }

  async setPolicy(keyInput, { priority, operations, operationPriorities }) {
    await this.ensureLoaded();
    await this.refreshManagedProviders();
    const key = normalizeKey(keyInput);
    const result = await db.pool.query('SELECT provider_type, operations, operation_priorities FROM payment_provider_catalog WHERE provider_key=$1', [key]);
    if (!result.rowCount) throw Object.assign(new Error('Provider bulunamadı.'), { statusCode: 404 });
    const nextPriority = Number(priority);
    if (!Number.isInteger(nextPriority) || nextPriority < 1 || nextPriority > 10000) throw Object.assign(new Error('Öncelik 1-10000 arasında bir tam sayı olmalı.'), { statusCode: 400 });
    const nextOps = normalizeOperations(result.rows[0].provider_type, operations === undefined ? result.rows[0].operations : operations, providerOperations(this.paymentProviders[key]));
    const currentPriorities = result.rows[0].operation_priorities && typeof result.rows[0].operation_priorities === 'object' ? result.rows[0].operation_priorities : {};
    const nextPriorities = { ...currentPriorities };
    if (operationPriorities !== undefined) {
      if (!operationPriorities || typeof operationPriorities !== 'object' || Array.isArray(operationPriorities)) {
        throw Object.assign(new Error('İşlem öncelikleri nesne olmalı.'), { statusCode: 400 });
      }
      for (const [operation, value] of Object.entries(operationPriorities)) {
        if (!ALL_OPERATIONS.has(operation) || !nextOps.includes(operation)) {
          throw Object.assign(new Error('İşlem önceliği yalnızca izin verilen işlemler için tanımlanabilir.'), { statusCode: 400 });
        }
        const operationPriority = Number(value);
        if (!Number.isInteger(operationPriority) || operationPriority < 1 || operationPriority > 10000) {
          throw Object.assign(new Error('İşlem önceliği 1-10000 arasında bir tam sayı olmalı.'), { statusCode: 400 });
        }
        nextPriorities[operation] = operationPriority;
      }
    }
    for (const operation of Object.keys(nextPriorities)) if (!nextOps.includes(operation)) delete nextPriorities[operation];
    await db.pool.query('UPDATE payment_provider_catalog SET priority=$2, operations=$3::jsonb, operation_priorities=$4::jsonb, updated_at=NOW() WHERE provider_key=$1', [key, nextPriority, JSON.stringify(nextOps), JSON.stringify(nextPriorities)]);
    return { key, priority: nextPriority, operations: nextOps, operationPriorities: nextPriorities };
  }

  async remove(keyInput) {
    await this.ensureLoaded();
    const key = normalizeKey(keyInput);
    const result = await db.pool.query('DELETE FROM payment_provider_catalog WHERE provider_key=$1 AND managed=TRUE', [key]);
    if (!result.rowCount) throw Object.assign(new Error('Yalnızca panelden eklenen provider silinebilir.'), { statusCode: 404 });
    delete this.paymentProviders[key]; this.dynamicConfigs.delete(key); this.dynamicVersions.delete(key);
  }
}
module.exports = { ProviderRegistry };

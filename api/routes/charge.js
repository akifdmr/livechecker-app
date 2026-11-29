const express = require('express');
const config = require('../config');
const { authMiddleware } = require('../auth');
const CHARGE_PROVIDER_TYPES = new Set(['clover', 'authorize']);
const TYPE_LABEL = { clover: 'Clover', authorize: 'Authorize.net' };

module.exports = function registerChargeRoutes(deps) {
  const router = express.Router();
  const adminOnly = (req, res) => {
    if (req.user?.role === 'admin') return true;
    res.status(403).json({ error: 'Admin gerekli' });
    return false;
  };

  router.get('/admin/providers', authMiddleware, async (req, res) => {
    if (!adminOnly(req, res)) return;
    try {
      await deps.providerRegistry?.ensureLoaded();
      const providers = deps.providerRegistry
        ? await deps.providerRegistry.list()
        : [];
      res.set('Cache-Control', 'no-store');
      res.json({ providers, credentialStorageReady: /^[a-f\d]{64}$/i.test(String(config.PROCESSOR_VAULT_KEY || '')) });
    } catch (e) {
      res.status(e.statusCode || 503).json({ error: e.code === 'VAULT_KEY_MISSING'
        ? 'Provider sırlarını saklamak için sunucuda PROCESSOR_VAULT_KEY ayarlayın.'
        : 'Provider listesi alınamadı.' });
    }
  });

  router.post('/admin/providers', authMiddleware, async (req, res) => {
    if (!adminOnly(req, res)) return;
    try {
      if (!deps.providerRegistry) throw Object.assign(new Error('Provider registry unavailable'), { statusCode: 503 });
      const provider = await deps.providerRegistry.create(req.body || {});
      res.status(201).json({ provider });
    } catch (e) {
      res.status(e.statusCode || 400).json({ error: e.code === 'VAULT_KEY_MISSING'
        ? 'Provider sırlarını saklamak için sunucuda PROCESSOR_VAULT_KEY ayarlayın.'
        : e.message || 'Provider eklenemedi.' });
    }
  });

  router.put('/admin/providers/:key', authMiddleware, async (req, res) => {
    if (!adminOnly(req, res)) return;
    try {
      const provider = await deps.providerRegistry.update(req.params.key, req.body || {});
      res.json({ provider });
    } catch (e) {
      res.status(e.statusCode || 400).json({ error: e.code === 'VAULT_KEY_MISSING'
        ? 'Provider sırlarını saklamak için sunucuda PROCESSOR_VAULT_KEY ayarlayın.'
        : e.message || 'Provider güncellenemedi.' });
    }
  });

  router.put('/admin/providers/:key/status', authMiddleware, async (req, res) => {
    if (!adminOnly(req, res)) return;
    try {
      const result = await deps.providerRegistry.setEnabled(req.params.key, req.body?.enabled);
      res.json(result);
    } catch (e) {
      res.status(e.statusCode || 400).json({ error: e.message || 'Provider durumu değiştirilemedi.' });
    }
  });

  router.put('/admin/providers/:key/policy', authMiddleware, async (req, res) => {
    if (!adminOnly(req, res)) return;
    try {
      const result = await deps.providerRegistry.setPolicy(req.params.key, req.body || {});
      res.json(result);
    } catch (e) { res.status(e.statusCode || 400).json({ error: e.message || 'Provider ayarı kaydedilemedi.' }); }
  });

  router.delete('/admin/providers/:key', authMiddleware, async (req, res) => {
    if (!adminOnly(req, res)) return;
    try {
      await deps.providerRegistry.remove(req.params.key);
      res.json({ success: true });
    } catch (e) {
      res.status(e.statusCode || 400).json({ error: e.message || 'Provider silinemedi.' });
    }
  });

  router.get('/charge/providers', authMiddleware, async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      const isAdmin = req.user?.role === 'admin';
      await deps.providerRegistry?.ensureLoaded();
      const rows = await deps.providerRegistry?.list() || [];
      // Keep the existing checker selector's provider family and capability contract.
      // POS and hosted-payment catalogs are exposed through their own endpoints.
      const all = rows.filter((p) => CHARGE_PROVIDER_TYPES.has(p.type)).map((p) => ({
        key: p.key, label: `${TYPE_LABEL[p.type] || p.type} · ${p.name}${p.currency ? ` (${p.currency})` : ''}`,
        type: p.type, currency: p.currency, enabled: p.enabled && p.available,
        available: p.available, priority: p.priority, operations: p.operations,
        operationPriorities: p.operationPriorities || {},
        capabilities: {
          sale: p.capabilities.sale === true,
          preauth: p.capabilities.preAuth === true || p.capabilities.preAuthorization === true,
          capture: p.capabilities.capture === true,
          void: p.capabilities.void === true,
          refund: p.capabilities.refund === true,
          zeroAuth: false,
        },
        modalOperations: (() => {
          const runtime = deps.providers?.[p.key];
          const supported = [];
          // Only provider-issued tokens are accepted here. Raw-card verification
          // adapters are deliberately excluded from the payment selector.
          if (typeof runtime?.sale === 'function') supported.push('sale');
          if (typeof runtime?.preAuth === 'function' || typeof runtime?.preauth === 'function') supported.push('preauth');
          return supported;
        })(),
      }));
      // Transaction selectors only receive processors that can run now.
      // Admins can still inspect and activate disabled entries via /admin/providers.
      const providers = all.filter((p) => p.enabled && p.available);
      res.json({ providers, isAdmin });
    } catch (e) {
      console.error('[charge/providers]', e);
      res.status(500).json({ error: 'Provider listesi alınamadı' });
    }
  });

  router.put('/admin/charge-providers', authMiddleware, async (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin gerekli' });
    try {
      const { overrides } = req.body || {};
      if (!overrides || typeof overrides !== 'object') {
        return res.status(400).json({ error: 'overrides objesi gerekli' });
      }
      await deps.providerRegistry?.ensureLoaded();
      const availableKeys = new Set((await deps.providerRegistry.list()).map((p) => p.key));
      for (const [key, enabled] of Object.entries(overrides)) {
        if (typeof enabled !== 'boolean' || !availableKeys.has(key)) {
          return res.status(400).json({ error: `Provider etkin değil veya ayar geçersiz: ${key}` });
        }
      }
      for (const [key, enabled] of Object.entries(overrides)) await deps.providerRegistry.setEnabled(key, enabled);
      res.json({ success: true, overrides });
    } catch (e) {
      console.error('[admin/charge-providers]', e);
      res.status(500).json({ error: 'Kaydedilemedi' });
    }
  });

  return router;
};

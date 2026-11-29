// apps/api/routes/chargeProviders.js
const express = require('express');
const config = require('../config');
const { getSettings, saveSettings } = require('../services/settings');

const RAW_CARD_TYPES = ['clover', 'authorize', 'nmi'];
const TYPE_LABEL = { clover: 'Clover', authorize: 'Authorize.net', nmi: 'NMI' };

function flattenProviders() {
  const out = [];
  for (const [group, list] of Object.entries(config.PROVIDERS || {})) {
    const items = Array.isArray(list) ? list : [list];
    for (const p of items) {
      if (!p || !p.key || !p.type) continue;
      if (!RAW_CARD_TYPES.includes(p.type)) continue;
      out.push({ ...p, _group: group });
    }
  }
  return out;
}

function isEnabled(p, overrides) {
  if (Object.prototype.hasOwnProperty.call(overrides, p.key)) {
    return overrides[p.key] === true;
  }
  return p.enabled !== false;
}

function toOption(p, enabled) {
  return {
    key: p.key,
    label: `${TYPE_LABEL[p.type] || p.type} · ${p.name || p.key}${p.currency ? ` (${p.currency})` : ''}`,
    type: p.type,
    currency: p.currency || 'USD',
    enabled,
    capabilities: {
      sale: true,
      preauth: true,
      capture: true,
      void: p.type === 'clover' || p.type === 'authorize',
      refund: true,
      zeroAuth: p.zeroAuth === true,
    },
  };
}

module.exports = function registerChargeProviderRoutes(deps) {
  const { authenticate } = deps;
  const router = express.Router();

  // GET /api/charge/providers
  router.get('/charge/providers', authenticate, async (req, res) => {
    try {
      const settings = await getSettings();
      const overrides = settings?.charge_provider_overrides || {};
      const isAdmin = req.user?.role === 'admin';

      const all = flattenProviders().map((p) => toOption(p, isEnabled(p, overrides)));
      const providers = isAdmin ? all : all.filter((p) => p.enabled);

      res.json({ providers, isAdmin });
    } catch (e) {
      console.error('[charge/providers]', e);
      res.status(500).json({ error: 'Provider listesi alınamadı' });
    }
  });

  // PUT /api/charge-providers — admin toggle
  router.put('/charge-providers', authenticate, async (req, res) => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin gerekli' });
    try {
      const { overrides } = req.body || {};
      if (!overrides || typeof overrides !== 'object') {
        return res.status(400).json({ error: 'overrides objesi gerekli' });
      }
      const current = await getSettings();
      await saveSettings({ ...current, charge_provider_overrides: overrides });
      res.json({ success: true, overrides });
    } catch (e) {
      console.error('[admin/charge-providers]', e);
      res.status(500).json({ error: 'Kaydedilemedi' });
    }
  });

  return router;
};
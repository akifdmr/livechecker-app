// ============================================================
// routes/cardImage.js — sanitized mockup generation only
// - POST /card-image/mock     (synthetic sample artwork)
// - GET  /card-image/archive  (liste)
// - GET  /card-image/archive/:id
// - DELETE /card-image/archive/:id
// ============================================================
const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../auth');
const { downloadAndSave, deleteFile } = require('../utils/cardImageStorage');
const { CreditsSettingsService } = require('../services/CreditsSettingsService');

module.exports = (deps) => {
  const { dbService } = deps;
  const financeService = new CreditsSettingsService(dbService.pool);

  // ============================================================
  // HELPERS
  // ============================================================
  const sampleMeta = {
    bin: '000000', brand: 'Sample', type: 'Mockup', category: 'Fictional sample',
    issuer: '', country: '', isoCode2: '', isoCode3: '',
  };

  function buildSamplePrompt() {
    return [
      'A clearly fictional, stylized two-panel payment-card concept illustration, front and back views side-by-side, not photorealistic.',
      'No real payment network logos, bank names, people, signatures, magnetic stripes, barcodes, or holograms.',
      'Both panels show only large placeholder text: SAMPLE / NOT A VALID PAYMENT CARD.',
      'Use abstract geometric shapes and a blank chip illustration; do not show any numbers, dates, names, or security codes.',
      'Prominent high-contrast SAMPLE watermark across both panels, clean studio mockup, landscape composition.',
    ].join(' ');
  }

  let nextPredictionAt = 0;
  const predictionIntervalMs = 1100;

  async function waitForPredictionSlot() {
    const now = Date.now();
    const scheduledAt = Math.max(now, nextPredictionAt);
    nextPredictionAt = scheduledAt + predictionIntervalMs;
    const waitMs = scheduledAt - now;
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  class ReplicateError extends Error {
    constructor(message, { statusCode = 502, code = 'REPLICATE_ERROR', retryAfterSeconds = null } = {}) {
      super(message);
      this.statusCode = statusCode;
      this.code = code;
      this.retryAfterSeconds = retryAfterSeconds;
    }
  }

  function readRetryAfter(response, payload) {
    const header = response.headers.get('retry-after');
    if (header && Number.isFinite(Number(header))) return Math.max(1, Math.ceil(Number(header)));
    const detail = String(payload?.detail || '');
    const match = detail.match(/(?:~|in\s+)(\d+)\s*(seconds?|secs?|s)\b/i);
    if (match) return Math.max(1, Number(match[1]));
    const dateMs = header ? Date.parse(header) : NaN;
    if (Number.isFinite(dateMs)) return Math.max(1, Math.ceil((dateMs - Date.now()) / 1000));
    return null;
  }

  async function replicateFetch(url, options) {
    try { return await fetch(url, options); }
    catch {
      throw new ReplicateError('Görsel servisine şu anda ulaşılamıyor.', {
        statusCode: 503, code: 'REPLICATE_UNAVAILABLE',
      });
    }
  }

  async function providerError(response, action) {
    let payload = {};
    try { payload = await response.json(); } catch {}
    if (response.status === 429) {
      const retryAfterSeconds = readRetryAfter(response, payload) || 30;
      nextPredictionAt = Math.max(nextPredictionAt, Date.now() + retryAfterSeconds * 1000);
      throw new ReplicateError('Görsel servisi istek sınırına ulaştı.', {
        statusCode: 429, code: 'REPLICATE_RATE_LIMITED', retryAfterSeconds,
      });
    }
    if (response.status === 401 || response.status === 403) {
      throw new ReplicateError('Görsel servisi kimlik doğrulamayı reddetti.', { statusCode: 503, code: 'REPLICATE_AUTH_FAILED' });
    }
    throw new ReplicateError(`Görsel servisi ${action} isteğini tamamlayamadı.`, {
      statusCode: response.status >= 500 ? 503 : 502,
      code: 'REPLICATE_REQUEST_FAILED',
    });
  }

  async function generateImage(prompt) {
    const token = process.env.REPLICATE_API_TOKEN;
    if (!token) throw new ReplicateError('Görsel servisi yapılandırılmamış.', {
      statusCode: 503, code: 'REPLICATE_NOT_CONFIGURED',
    });

    await waitForPredictionSlot();
    const createRes = await replicateFetch(
      'https://api.replicate.com/v1/models/black-forest-labs/flux-1.1-pro/predictions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ input: { prompt, aspect_ratio: '16:9', output_format: 'png', output_quality: 95 } }),
      }
    );
    if (!createRes.ok) await providerError(createRes, 'oluşturma');

    let result;
    try { result = await createRes.json(); }
    catch { throw new ReplicateError('Görsel servisi geçersiz yanıt döndürdü.', { code: 'REPLICATE_INVALID_RESPONSE' }); }
    if (!result?.urls?.get || !result.id) {
      throw new ReplicateError('Görsel servisi tahmin kimliği döndürmedi.', { code: 'REPLICATE_INVALID_RESPONSE' });
    }
    const start = Date.now();
    while (result.status !== 'succeeded' && result.status !== 'failed') {
      if (Date.now() - start > 90_000) throw new ReplicateError('Görsel üretimi zaman aşımına uğradı.', { statusCode: 504, code: 'REPLICATE_TIMEOUT' });
      await new Promise((r) => setTimeout(r, 1500));
      const pollRes = await replicateFetch(result.urls.get, { headers: { Authorization: `Bearer ${token}` } });
      if (!pollRes.ok) await providerError(pollRes, 'durum sorgulama');
      try { result = await pollRes.json(); }
      catch { throw new ReplicateError('Görsel servisi geçersiz durum yanıtı döndürdü.', { code: 'REPLICATE_INVALID_RESPONSE' }); }
    }
    if (result.status === 'failed') {
      throw new ReplicateError('Görsel üretimi tamamlanamadı.', { statusCode: 502, code: 'REPLICATE_PREDICTION_FAILED' });
    }
    const output = Array.isArray(result.output) ? result.output[0] : result.output;
    if (typeof output !== 'string' || !output.startsWith('https://')) {
      throw new ReplicateError('Görsel servisi geçerli bir çıktı bağlantısı döndürmedi.', { code: 'REPLICATE_INVALID_RESPONSE' });
    }
    return output;
  }

  // ============================================================
  // ÇEKİRDEK: görsel üret + arşive yaz
  // ============================================================
  async function generateAndArchive({ userId }) {
    const bin = '000000';
    const samplePrompt = buildSamplePrompt();

    // One prediction per click keeps requests within Replicate's account limit.
    const sampleUrl = await generateImage(samplePrompt);

    // 4) Sunucuya indir
    const sample = await downloadAndSave(sampleUrl, userId, 'sample');

    // 5) Arşive yaz
    const insert = await dbService.pool.query(
      `INSERT INTO card_images
        (user_id, live_card_id, bin, cardholder_name, pan_masked,
         brand, category, issuer, front_path, back_path, meta, prompts)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb)
       RETURNING id, created_at`,
      [
        userId,
        null,
        bin,
        'SAMPLE',
        null,
        'Sample',
        'Fictional sample',
        null,
        sample.diskPath,
        sample.diskPath,
        JSON.stringify(sampleMeta),
        JSON.stringify({ front: samplePrompt, back: samplePrompt }),
      ]
    );

    const row = insert.rows[0];

    return {
      id: row.id,
      created_at: row.created_at,
      bin,
      cardholder_name: 'SAMPLE',
      meta: {
        ...sampleMeta,
        level: 'Fictional sample',
      },
      images: { front: sample.publicUrl, back: sample.publicUrl },
      prompts: { front: samplePrompt, back: samplePrompt },
    };
  }

  // ============================================================
  // A synthetic image path only; never accept or load payment credentials.
  // ============================================================
  router.post('/card-image/mock', authMiddleware, async (req, res) => {
    try {
      const out = await financeService.runBilledOperation({
        userId: req.user.id,
        role: req.user.role,
        operation: 'card_image_mock',
        referenceId: String(req.requestId),
        idempotencyKey: `operation-card-image-${req.requestId}`,
        execute: () => generateAndArchive({ userId: req.user.id }),
      });
      await dbService.auditEvent(req.user.id, 'card_image.generate_sample', 'card_image', String(out.id), {
        image_id: out.id, kind: 'fictional_sample',
      }).catch(() => {});
      return res.json({ success: true, ...out });
    } catch (e) {
      const status = e.statusCode || 500;
      const retryAfterSeconds = e.retryAfterSeconds || (status === 429 ? 30 : null);
      if (retryAfterSeconds) res.set('Retry-After', String(retryAfterSeconds));
      console.warn('[CARD-IMAGE]', JSON.stringify({ code: e.code || 'CARD_IMAGE_FAILED', status }));
      return res.status(status).json({
        success: false,
        code: e.code || 'CARD_IMAGE_FAILED',
        error: e instanceof ReplicateError ? e.message : 'Örnek görsel işlenemedi.',
        retryAfterSeconds,
      });
    }
  });

  router.post(['/card-image', '/card-image/card/:id'], authMiddleware, (_req, res) =>
    res.status(410).json({
      success: false,
      code: 'CARD_DATA_NOT_SUPPORTED',
      error: 'Gerçek kart bilgileriyle görsel üretimi kapatıldı. Yalnızca SAMPLE ibareli örnek görsel üretilebilir.',
    })
  );

  // ============================================================
  // GET /card-image/archive
  // ============================================================
  router.get('/card-image/archive', authMiddleware, async (req, res) => {
    try {
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
      const isAdmin = req.user.role === 'admin';
      const scopedUserId = isAdmin && req.query.userId
        ? parseInt(req.query.userId, 10)
        : (isAdmin && req.query.all === 'true' ? null : req.user.id);

      const where = ['ci.bin = \'000000\''];
      const params = [];
      if (scopedUserId) {
        params.push(scopedUserId);
        where.push(`ci.user_id = $${params.length}`);
      }
      if (req.query.bin) {
        params.push(String(req.query.bin).replace(/\D/g, '').slice(0, 6) + '%');
        where.push(`ci.bin LIKE $${params.length}`);
      }

      params.push(limit); const limIdx = params.length;
      params.push(offset); const offIdx = params.length;

      const r = await dbService.pool.query(
        `SELECT ci.id, ci.user_id, ci.live_card_id, ci.bin, ci.meta,
                ci.front_path, ci.back_path, ci.created_at,
                u.username
           FROM card_images ci
           LEFT JOIN users u ON u.id = ci.user_id
           ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
           ORDER BY ci.created_at DESC
           LIMIT $${limIdx} OFFSET $${offIdx}`,
        params
      );

      const rows = r.rows.map((row) => ({
        id: row.id,
        user_id: row.user_id,
        username: row.username,
        live_card_id: row.live_card_id,
        bin: row.bin,
        cardholder_name: 'SAMPLE',
        pan_masked: null,
        brand: 'Sample',
        category: 'Fictional sample',
        level: 'Fictional sample',
        images: {
          front: `/card-images/${row.user_id}/${require('path').basename(row.front_path)}`,
          back:  `/card-images/${row.user_id}/${require('path').basename(row.back_path)}`,
        },
        meta: sampleMeta,
        created_at: row.created_at,
      }));

      res.json({ success: true, count: rows.length, images: rows });
    } catch (e) {
      console.error('[CARD-IMAGE-ARCHIVE]', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // ============================================================
  // DELETE /card-image/archive/:id
  // ============================================================
  router.delete('/card-image/archive/:id', authMiddleware, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const isAdmin = req.user.role === 'admin';
    try {
      const r = await dbService.pool.query(
        `SELECT * FROM card_images WHERE id = $1 ${isAdmin ? '' : 'AND user_id = $2'}`,
        isAdmin ? [id] : [id, req.user.id]
      );
      if (!r.rows.length) return res.status(404).json({ error: 'Bulunamadı' });

      const row = r.rows[0];
      deleteFile(row.front_path);
      deleteFile(row.back_path);
      await dbService.pool.query('DELETE FROM card_images WHERE id = $1', [id]);
      res.json({ success: true });
    } catch (e) {
      console.error('[CARD-IMAGE-DELETE]', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  return router;
};

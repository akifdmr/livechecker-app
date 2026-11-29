// ============================================================
// apps/api/services/ImportService.js — v2.1
//
// v2 → v2.1 değişiklikler (minimal, geri kalan AYNEN korundu):
//   ⭐ FIX: _checkOneViaProvider → verifyWithProvider çağrılarına { fallbackToAuth } geçiriliyor
//   ⭐ FIX: checkSelectedCards / checkPageCards / recheckCard / recheckCards imzalarına fallbackToAuth
//   ⭐ DIAG: smartImport'ta provider/resin batch'leri ayrı try/catch ile ENOSYS logu
//   ⭐ DIAG: logSyscallError() helper — e.syscall / e.code / e.errno basar
//
// checkStream / smartImport / importAndCheck davranışları AYNEN korundu.
// ============================================================
const { CreditService } = require('./CreditService');  // ctor'a enjekte et
const {
  luhnCheck
} = require('../utils/luhn');
const {
  isExpired
} = require('../utils/expiry');
const {
  maskPan
} = require('../utils/mask');
const CardParser = require('./CardParser');

const ERROR_REASONS = new Set([
  'network_error', 'provider_error', 'provider_timeout', 'provider_config_error',
  'hosted_token_required', 'invalid_response', 'all_providers_down',
  'internal_error', 'unknown_response',
]);

// ⭐ DIAG: ENOSYS benzeri hataları syscall bilgisiyle logla
function logSyscallError(label, e) {
  if (!e) return;
  const isEnosys = e.code === 'ENOSYS' || /function not implemented/i.test(String(e.message || ''));
  if (!isEnosys) return;
  console.error(
    `[ENOSYS-DIAG][${label}] Function not implemented\n` +
    `   code: ${e.code || 'N/A'}\n` +
    `   syscall: ${e.syscall || 'N/A'}\n` +
    `   errno: ${e.errno || 'N/A'}\n` +
    `   message: ${e.message || 'unknown'}\n` +
    `   stack: ${(e.stack || '').split('\n').slice(1, 4).join(' | ')}\n` +
    `   → Kaynak: ${label === 'resin' ? 'Selenium/spawn veya ResinService' : 'pg pool / undici / fetch'}`
  );
}

class ImportService {
  constructor(cardChecker, resinService, db) {
    this.cardChecker = cardChecker;
    this.resinService = resinService;
    this.db = db;
  }

  // ============================================================
  // KART AYIRMA (Smart import) — ORİJİNAL
  // ============================================================
  splitCards(cards, routeCvvless) {
    const cvvCards = [];
    const cvvlessCards = [];
    const invalid = [];
    const expired = [];

    for (const raw of cards) {
      const parsed = CardParser.parseFull(raw);
      if (!parsed) {
        invalid.push({
          raw,
          reason: 'format_error'
        });
        continue;
      }
      if (!luhnCheck(parsed.pan)) {
        invalid.push({
          raw,
          parsed,
          reason: 'luhn_failed'
        });
        continue;
      }
      if (isExpired(parsed.expMonth, parsed.expYear)) {
        expired.push({
          raw,
          parsed,
          reason: 'expired'
        });
        continue;
      }

      if (parsed.cvv && parsed.cvv.length >= 3) cvvCards.push({
        raw,
        parsed
      });
      else if (routeCvvless) cvvlessCards.push({
        raw,
        parsed
      });
      else cvvCards.push({
        raw,
        parsed
      });
    }
    return {
      cvvCards,
      cvvlessCards,
      invalid,
      expired
    };
  }

  // ============================================================
  // SMART IMPORT — ORİJİNAL + DIAG
  // ============================================================
  async smartImport({
    cards,
    routeCvvless,
    userId,
    res,
    fallbackToAuth = false
  }) {
    const summary = {
      total: cards.length,
      live: 0,
      dead: 0,
      invalid: 0,
      expired: 0,
      error: 0,
      viaProvider: 0,
      viaResin: 0,
      savedToLiveCards: 0,
    };

    const {
      cvvCards,
      cvvlessCards,
      invalid,
      expired
    } = this.splitCards(cards, routeCvvless);

    for (const inv of invalid) {
      summary.invalid++;
      res.write(JSON.stringify({
        type: 'result',
        status: 'INVALID',
        reason: inv.reason,
        panMasked: inv.parsed ? maskPan(inv.parsed.pan) : 'unknown',
        source: 'parser',
      }) + '\n');
    }
    for (const exp of expired) {
      summary.expired++;
      res.write(JSON.stringify({
        type: 'result',
        status: 'EXPIRED',
        reason: 'expired',
        panMasked: maskPan(exp.parsed.pan),
        source: 'parser',
      }) + '\n');
    }

    res.write(JSON.stringify({
      type: 'start',
      total: cards.length,
      cvvCards: cvvCards.length,
      cvvlessCards: cvvlessCards.length,
      timestamp: new Date().toISOString(),
    }) + '\n');

    const providerPromise = this._runProviderBatch(cvvCards, userId, res, summary, fallbackToAuth);
    const resinPromise = routeCvvless ?
      this._runResinBatch(cvvlessCards, userId, res, summary) :
      Promise.resolve();

    // ⭐ DIAG: her batch'i ayrı sarmala, syscall bilgisi ile logla
    const wrap = async (label, p) => {
      try {
        await p;
      } catch (e) {
        logSyscallError(label, e);
        throw e;
      }
    };

    try {
      await Promise.all([
        wrap('provider', providerPromise),
        wrap('resin', resinPromise),
      ]);
    } catch (e) {
      // Üst katmana da bilgi ver
      res.write(JSON.stringify({
        type: 'error',
        source: 'smartImport',
        message: e.message,
        code: e.code || null,
        syscall: e.syscall || null,
      }) + '\n');
      throw e;
    }

    return summary;
  }

  async _runProviderBatch(cards, userId, res, summary, fallbackToAuth = false) {
    for (const {
        raw,
        parsed
      } of cards) {
      try {
        // ⭐ FIX: fallbackToAuth açıkça geçiriliyor
        const enriched = await this.cardChecker.checkAndEnrich(parsed, {
          fallbackToAuth
        });
        let liveCardSaved = false;

        try {
          await this.db.saveCardCheck(userId, parsed, enriched);
          if (enriched.status === 'LIVE') {
            await this.db.saveLiveCardFull(userId, parsed, enriched, enriched.bin);
            liveCardSaved = true;
            summary.savedToLiveCards++;
          }
        } catch (dbErr) {
          logSyscallError('db.saveCardCheck', dbErr);
          console.error('[DB]', dbErr.message);
        }

        if (enriched.status === 'LIVE') summary.live++;
        else if (enriched.status === 'DEAD') summary.dead++;
        else if (enriched.status === 'ERROR') summary.error++;
        else if (enriched.status === 'UNKNOWN') summary.error++;
        summary.viaProvider++;

        res.write(JSON.stringify({
          type: 'result',
          index: summary.viaProvider,
          total: summary.total,
          source: 'provider',
          ...enriched,
          liveCardSaved,
        }) + '\n');
      } catch (e) {
        logSyscallError('provider.checkAndEnrich', e);
        summary.error++;
        res.write(JSON.stringify({
          type: 'result',
          source: 'provider',
          status: 'ERROR',
          reason: e.message,
          panMasked: maskPan(parsed.pan),
        }) + '\n');
      }
    }
  }

  async _runResinBatch(cards, userId, res, summary) {
    if (cards.length === 0) return;

    const cardStrings = cards.map((c) => c.raw);

    try {
      await this.resinService.checkCards(cardStrings, async (event) => {
        if (event.type === 'log') {
          res.write(JSON.stringify(event) + '\n');
          return;
        }

        if (event.type === 'result') {
          summary.viaResin++;

          const parsed = cards[summary.viaResin - 1]?.parsed;
          let binData = parsed ?
            {
              bin: parsed.pan.slice(0, 6),
              brand: parsed.brand || ''
            } :
            null;

          if (parsed) {
            try {
              binData = await this.cardChecker.binDb.lookupWithFallback(
                parsed.pan.slice(0, 6),
                this.cardChecker.externalApi
              ) || binData;
            } catch (binErr) {
              logSyscallError('resin.binLookup', binErr);
              console.warn('[BIN-Resin]', binErr.message);
            }

            try {
              await this.db.saveCardCheck(userId, parsed, {
                status: event.status || 'ERROR',
                reason: event.reason || '',
                providerKey: 'resin',
                bin: binData,
                checks: {},
                transaction: {},
                duration: event.duration || 0,
              });
            } catch (dbErr) {
              logSyscallError('db.saveCardCheck(resin)', dbErr);
              console.error('[DB-Resin-check]', dbErr.message);
            }
          }

          if (event.status === 'LIVE') {
            summary.live++;
            if (parsed) {
              try {
                const enriched = {
                  pan: parsed.pan,
                  panMasked: maskPan(parsed.pan),
                  exp: `${parsed.expMonth}/${parsed.expYear}`,
                  cvv: parsed.cvv,
                  brand: parsed.brand,
                  status: 'LIVE',
                  reason: event.reason,
                  provider: 'Resin',
                  providerKey: 'resin',
                  bin: binData,
                  checks: {},
                  transaction: {},
                  raw: event.raw,
                };
                await this.db.saveLiveCardFull(userId, parsed, enriched, binData);
                summary.savedToLiveCards++;
              } catch (dbErr) {
                logSyscallError('db.saveLiveCardFull(resin)', dbErr);
                console.error('[DB-Resin]', dbErr.message);
              }
            }
          } else if (event.status === 'DEAD') {
            summary.dead++;
          } else {
            summary.error++;
          }

          res.write(JSON.stringify({
            type: 'result',
            index: summary.viaResin,
            total: summary.total,
            source: 'resin',
            status: event.status,
            reason: event.reason,
            panMasked: event.panMasked,
            bin: binData,
            liveCardSaved: event.status === 'LIVE',
          }) + '\n');
        }
      });
    } catch (e) {
      logSyscallError('resin.checkCards', e);
      res.write(JSON.stringify({
        type: 'error',
        source: 'resin',
        message: e.message,
        code: e.code || null,
        syscall: e.syscall || null,
      }) + '\n');
    }
  }

  // ============================================================
  // ⭐ ORTAK ÇEKİRDEK — orijinal checkStream kodunu birebir taşır
  // ============================================================
  async _checkOneViaProvider(parsed, {
    userId,
    provider = null,
    operation = 'live_check',
    amount = 0,
    fallbackToAuth = false,
  } = {}) {
    // ---- PREAUTH ----
    if (operation === 'preauth') {
      let r;
      if (provider) {
        r = await this.cardChecker.preAuthWithProvider(parsed, amount, provider);

      } else {
        r = await this.cardChecker.preAuth(parsed, amount);
      }

      const pKey = r.providerKey || r.provider || provider || 'auto';
      const status = r.success ?
        'LIVE' :
        ['provider_error', 'provider_timeout', 'provider_config_error',
          'hosted_token_required', 'invalid_response', 'network_error'
        ]
        .includes(r.reason) ?
        'ERROR' :
        'DEAD';
      let enriched;
      if (provider) {
        // ⭐ FIX: fallbackToAuth açıkça geçiriliyor
        const verifyR = await this.cardChecker.verifyWithProvider(
          parsed, provider, null, { fallbackToAuth }
        );
        enriched = this.cardChecker.enrichResult(parsed, verifyR);
      } else {
        enriched = await this.cardChecker.checkAndEnrich(parsed, {
          fallbackToAuth
        });
      }

      // ⭐ preauth kaydını logProviderTransaction'a yaz
      try {
        await this.db.logProviderTransaction({
          userId,
          cardId: null,
          provider: pKey,
          action: 'auth',
          mode: 'live',
          amount,
          currency: 'USD',
          pan: parsed.pan,
          panMasked: enriched.panMasked,
          bin: parsed.pan.slice(0, 6),
          brand: parsed.brand || null,
          providerTxnId: r.transactionId || null,
          providerCode: r.providerCode || null,
          status: r.success ? 'approved' : (status === 'ERROR' ? 'error' : 'declined'),
          reason: enriched.reason,
          message: enriched.rawMessage || null,
          rawResponse: r.raw || null,
          durationMs: r.duration || 0,
        });

        if (r.success) {
          try {
            await this.db.pool.query(
              `UPDATE live_cards_full
                  SET total_auth = COALESCE(total_auth,0) + $2,
                      last_provider = $3,
                      last_auth_at = NOW(),
                      last_txn_at  = NOW()
                WHERE pan = $1 AND user_id = $4`,
              [parsed.pan, amount, pKey, userId]
            );
          } catch (_) {
            /* kolonlar yoksa geç */ }
        }
      } catch (dbErr) {
        logSyscallError('db.logProviderTransaction', dbErr);
        console.warn('[DB] preauth log:', dbErr.message);
      }

      // BIN metadata
      try {
        const metadata = await this.cardChecker.binDb.lookupWithFallback(
          parsed.pan.slice(0, 6), this.cardChecker.externalApi
        ) || {};
        enriched.bin = {
          bin: parsed.pan.slice(0, 6),
          brand: metadata.brand || parsed.brand || '',
          type: metadata.type || '',
          category: metadata.category || '',
          issuer: metadata.issuer || '',
          country: metadata.country || '',
          isoCode2: metadata.isoCode2 || '',
          isoCode3: metadata.isoCode3 || '',
        };
      } catch (binErr) {
        logSyscallError('bin.lookup(preauth)', binErr);
        console.warn('[CHECK] BIN metadata:', binErr.message);
        enriched.bin = {
          bin: parsed.pan.slice(0, 6),
          brand: parsed.brand || ''
        };
      }

      return enriched;
    }

    // ---- LIVE CHECK ----
    let enriched;
    if (provider) {
      // ⭐ FIX: fallbackToAuth açıkça geçiriliyor
      const r = await this.cardChecker.verifyWithProvider(
        parsed, provider, null, { fallbackToAuth }
      );
      enriched = this.cardChecker.enrichResult(parsed, r);
    } else {
      enriched = await this.cardChecker.checkAndEnrich(parsed, { fallbackToAuth });
    }

    // ⭐ checkAndEnrich zaten BIN yapıyor — forced provider için de ekle
    if (provider) {
      const bin = parsed.pan.slice(0, 6);
      try {
        const metadata = await this.cardChecker.binDb.lookupWithFallback(
          bin, this.cardChecker.externalApi
        ) || {};
        enriched.bin = {
          bin,
          brand: metadata.brand || parsed.brand || '',
          type: metadata.type || '',
          category: metadata.category || '',
          issuer: metadata.issuer || '',
          country: metadata.country || '',
          isoCode2: metadata.isoCode2 || '',
          isoCode3: metadata.isoCode3 || '',
        };
      } catch (binError) {
        logSyscallError('bin.lookup(live)', binError);
        console.warn('[CHECK] BIN metadata lookup:', binError.message);
        enriched.bin = {
          bin,
          brand: parsed.brand || ''
        };
      }
    }

    return enriched;
  }

  // ============================================================
  // CHECK STREAM — ORİJİNAL davranış, iç çağrı çekirdeğe
  // ============================================================
  async checkStream({
    cards,
    userId,
    res,
    provider = null,
    operation = 'live_check',
    amount = 0,
    fallbackToAuth = false
  }) {
    const summary = {
      total: cards.length,
      live: 0,
      dead: 0,
      invalid: 0,
      expired: 0,
      error: 0,
      savedToLiveCards: 0,
      provider: provider || 'auto',
      operation,
      amount: operation === 'preauth' ? amount : 0,
    };

    res.write(JSON.stringify({
      type: 'start',
      total: cards.length,
      provider: summary.provider,
      operation,
      amount: summary.amount,
      timestamp: new Date().toISOString(),
    }) + '\n');

    for (let i = 0; i < cards.length; i++) {
      const cardStr = String(cards[i] || '').trim();
      const index = i + 1;
      if (!cardStr) continue;

      const parsed = CardParser.parseSimple(cardStr);

      if (!parsed) {
        summary.invalid++;
        res.write(JSON.stringify({
          type: 'result',
          index,
          total: cards.length,
          status: 'INVALID',
          reason: 'format_error',
          reasonShort: 'Geçersiz format',
          reasonLong: 'Kart satırı okunamadı.',
          provider: null,
        }) + '\n');
        continue;
      }
      if (!luhnCheck(parsed.pan)) {
        summary.invalid++;
        res.write(JSON.stringify({
          type: 'result',
          index,
          total: cards.length,
          panMasked: maskPan(parsed.pan),
          status: 'INVALID',
          reason: 'luhn_failed',
          reasonShort: 'Luhn hatası',
          reasonLong: 'Kart numarası Luhn kontrolünden geçemedi.',
          provider: null,
        }) + '\n');
        continue;
      }
      if (isExpired(parsed.expMonth, parsed.expYear)) {
        summary.expired++;
        res.write(JSON.stringify({
          type: 'result',
          index,
          total: cards.length,
          panMasked: maskPan(parsed.pan),
          status: 'EXPIRED',
          reason: 'expired',
          reasonShort: 'Süresi geçmiş',
          reasonLong: 'Kartın son kullanma tarihi geçmiş.',
          provider: null,
        }) + '\n');
        continue;
      }

      try {
        const enriched = await this._checkOneViaProvider(parsed, { userId, provider, operation, amount, fallbackToAuth });
        let liveCardSaved = false;
        if (operation === 'live_check') {
          try {
            await this.db.saveCardCheck(userId, parsed, enriched);
            if (enriched.status === 'LIVE') {
              await this.db.saveLiveCardFull(userId, parsed, enriched, enriched.bin);
              liveCardSaved = true;
              summary.savedToLiveCards++;
            }
          } catch (dbErr) {
            logSyscallError('checkStream.save', dbErr);
            console.error('[DB] checkStream save:', dbErr.message);
          }
        } else if (operation === 'preauth' && enriched.status === 'LIVE') {
          liveCardSaved = true;
        }

        if (enriched.status === 'LIVE') summary.live++;
        else if (enriched.status === 'DEAD') summary.dead++;
        else if (enriched.status === 'ERROR') summary.error++;
        else summary.error++;

        res.write(JSON.stringify({
          type: 'result',
          index,
          total: cards.length,
          pan: parsed.pan,
          panMasked: enriched.panMasked,
          exp: enriched.exp,
          cvv: enriched.cvv,
          status: enriched.status,
          reason: enriched.reason || 'unknown',
          reasonShort: enriched.reasonShort || null,
          reasonLong: enriched.reasonLong || null,
          severity: enriched.severity || null,
          rawMessage: enriched.rawMessage || null,
          provider: enriched.provider || enriched.providerKey || provider || null,
          providerKey: enriched.providerKey || provider || null,
          providerCode: enriched.providerCode || null,
          authCode: enriched.authCode || null,
          transactionId: enriched.transactionId || null,
          duration: enriched.duration || 0,
          avsMessage: enriched.avsMessage || enriched.checks?.avsMessage || null,
          avsStatus: enriched.avsStatus || enriched.checks?.avsStatus || null,
          cvvMessage: enriched.cvvMessage || enriched.checks?.cvvMessage || null,
          cvvStatus: enriched.cvvStatus || enriched.checks?.cvvStatus || null,
          bin: enriched.bin || {
            bin: parsed.pan.slice(0, 6)
          },
          liveCardSaved,
        }) + '\n');
      } catch (e) {
        logSyscallError('checkStream.loop', e);
        summary.error++;
        console.error(`[CHECK-STREAM] #${index}:`, e.message);
        res.write(JSON.stringify({
          type: 'result',
          index,
          total: cards.length,
          status: 'ERROR',
          reason: 'exception',
          reasonShort: 'İşlem hatası',
          reasonLong: e.message,
          provider: provider || null,
        }) + '\n');
      }
    }

    return summary;
  }

  // ============================================================
  // ⭐ CHECK SELECTED
  // ============================================================
  async checkSelectedCards({
    cardIds = [],
    userId,
    res,
    provider = null,
    operation = 'live_check',
    amount = 0,
    table = 'live_cards_full',
    fallbackToAuth = false,   // ⭐ FIX: eklendi
  }) {
    const summary = {
      total: cardIds.length,
      live: 0,
      dead: 0,
      error: 0,
      missing: 0,
      savedToLiveCards: 0,
      provider: provider || 'auto',
      operation,
      amount: operation === 'preauth' ? amount : 0,
    };

    res.write(JSON.stringify({
      type: 'start',
      mode: 'selected',
      total: cardIds.length,
      provider: summary.provider,
      operation,
      amount: summary.amount,
      timestamp: new Date().toISOString(),
    }) + '\n');

    const rows = await this._fetchCardsByIds(userId, cardIds, table);

    let idx = 0;
    for (const id of cardIds) {
      idx++;
      const row = rows.get(id);
      if (!row) {
        summary.missing++;
        res.write(JSON.stringify({
          type: 'result',
          index: idx,
          total: cardIds.length,
          cardId: id,
          status: 'ERROR',
          reason: 'card_not_found',
          reasonShort: 'Kart bulunamadı',
          reasonLong: `ID ${id} bu kullanıcıya ait değil veya silinmiş.`,
        }) + '\n');
        continue;
      }

      const parsed = this._rowToParsed(row);
      if (!parsed) {
        summary.error++;
        res.write(JSON.stringify({
          type: 'result',
          index: idx,
          total: cardIds.length,
          cardId: id,
          status: 'INVALID',
          reason: 'format_error',
          reasonShort: 'Geçersiz format',
          reasonLong: 'DB satırı parse edilemedi.',
        }) + '\n');
        continue;
      }

      try {
        const enriched = await this._checkOneViaProvider(parsed, {
          userId,
          provider,
          operation,
          amount,
          fallbackToAuth,   // ⭐ FIX
        });
        let liveCardSaved = false;
        try {
          await this.db.saveCardCheck(userId, parsed, enriched);
          if (enriched.status === 'LIVE') {
            await this.db.saveLiveCardFull(userId, parsed, enriched, enriched.bin);
            liveCardSaved = true;
            summary.savedToLiveCards++;
          }
        } catch (dbErr) {
          logSyscallError('checkSelected.save', dbErr);
          console.error('[DB] checkSelected save:', dbErr.message);
        }

        if (enriched.status === 'LIVE') summary.live++;
        else if (enriched.status === 'DEAD') summary.dead++;
        else summary.error++;

        res.write(JSON.stringify({
          type: 'result',
          index: idx,
          total: cardIds.length,
          cardId: id,
          pan: parsed.pan,
          panMasked: enriched.panMasked,
          exp: enriched.exp,
          cvv: enriched.cvv,
          status: enriched.status,
          reason: enriched.reason || 'unknown',
          reasonShort: enriched.reasonShort || null,
          reasonLong: enriched.reasonLong || null,
          provider: enriched.provider || enriched.providerKey || provider || null,
          providerKey: enriched.providerKey || provider || null,
          providerCode: enriched.providerCode || null,
          duration: enriched.duration || 0,
          bin: enriched.bin || {
            bin: parsed.pan.slice(0, 6)
          },
          liveCardSaved,
        }) + '\n');
      } catch (e) {
        logSyscallError('checkSelected.loop', e);
        summary.error++;
        res.write(JSON.stringify({
          type: 'result',
          index: idx,
          total: cardIds.length,
          cardId: id,
          status: 'ERROR',
          reason: 'exception',
          reasonShort: 'İşlem hatası',
          reasonLong: e.message,
        }) + '\n');
      }
    }

    return summary;
  }

  // ============================================================
  // ⭐ CHECK PAGE
  // ============================================================
  async checkPageCards({
    userId,
    res,
    limit = 50,
    offset = 0,
    provider = null,
    operation = 'live_check',
    amount = 0,
    table = 'live_cards_full',
    fallbackToAuth = false,   // ⭐ FIX: eklendi
  }) {
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
    const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);

    const rows = await this._fetchCardsPage(userId, safeLimit, safeOffset, table);

    const summary = {
      total: rows.length,
      live: 0,
      dead: 0,
      error: 0,
      savedToLiveCards: 0,
      provider: provider || 'auto',
      operation,
      amount: operation === 'preauth' ? amount : 0,
      limit: safeLimit,
      offset: safeOffset,
    };

    res.write(JSON.stringify({
      type: 'start',
      mode: 'page',
      total: rows.length,
      limit: safeLimit,
      offset: safeOffset,
      provider: summary.provider,
      operation,
      amount: summary.amount,
      timestamp: new Date().toISOString(),
    }) + '\n');

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const parsed = this._rowToParsed(row);
      if (!parsed) {
        summary.error++;
        res.write(JSON.stringify({
          type: 'result',
          index: i + 1,
          total: rows.length,
          cardId: row.id,
          status: 'INVALID',
          reason: 'format_error',
        }) + '\n');
        continue;
      }

      try {
        const enriched = await this._checkOneViaProvider(parsed, {
          userId,
          provider,
          operation,
          amount,
          fallbackToAuth,   // ⭐ FIX
        });

        let liveCardSaved = false;
        try {
          await this.db.saveCardCheck(userId, parsed, enriched);
          if (enriched.status === 'LIVE') {
            await this.db.saveLiveCardFull(userId, parsed, enriched, enriched.bin);
            liveCardSaved = true;
            summary.savedToLiveCards++;
          }
        } catch (dbErr) {
          logSyscallError('checkPage.save', dbErr);
          console.error('[DB] checkPage save:', dbErr.message);
        }

        if (enriched.status === 'LIVE') summary.live++;
        else if (enriched.status === 'DEAD') summary.dead++;
        else summary.error++;

        res.write(JSON.stringify({
          type: 'result',
          index: i + 1,
          total: rows.length,
          cardId: row.id,
          panMasked: enriched.panMasked,
          exp: enriched.exp,
          cvv: enriched.cvv,
          status: enriched.status,
          reason: enriched.reason || 'unknown',
          provider: enriched.provider || enriched.providerKey || provider || null,
          providerKey: enriched.providerKey || provider || null,
          duration: enriched.duration || 0,
          bin: enriched.bin || {
            bin: parsed.pan.slice(0, 6)
          },
          liveCardSaved,
        }) + '\n');
      } catch (e) {
        logSyscallError('checkPage.loop', e);
        summary.error++;
        res.write(JSON.stringify({
          type: 'result',
          index: i + 1,
          total: rows.length,
          cardId: row.id,
          status: 'ERROR',
          reason: 'exception',
          reasonLong: e.message,
        }) + '\n');
      }
    }

    return summary;
  }

  // ============================================================
  // ⭐ RECHECK — TEK KART (cooldown YOK, sıfırdan check)
  // ============================================================
  async recheckCard({
    userId,
    res,
    cardId,
    provider = null,
    operation = 'live_check',
    amount = 0,
    table = 'live_cards_full',
    fallbackToAuth = false
  }) {
    const start = Date.now();
    res.write(JSON.stringify({
      type: 'start',
      mode: 'recheck',
      cardId,
      provider: provider || 'auto',
      operation,
      amount: operation === 'preauth' ? amount : 0,
      timestamp: new Date().toISOString(),
    }) + '\n');

    const row = await this._fetchCardById(userId, cardId, table);
    if (!row) {
      res.write(JSON.stringify({
        type: 'result',
        cardId,
        status: 'ERROR',
        reason: 'card_not_found',
        reasonShort: 'Kart bulunamadı',
        reasonLong: `ID ${cardId} bu kullanıcıya ait değil veya silinmiş.`,
      }) + '\n');
      return {
        total: 1,
        live: 0,
        dead: 0,
        error: 1,
        savedToLiveCards: 0
      };
    }

    const parsed = this._rowToParsed(row);
    if (!parsed) {
      res.write(JSON.stringify({
        type: 'result',
        cardId,
        status: 'INVALID',
        reason: 'format_error',
      }) + '\n');
      return {
        total: 1,
        live: 0,
        dead: 0,
        error: 1,
        savedToLiveCards: 0
      };
    }

    const enriched = await this._checkOneViaProvider(parsed, {
      userId,
      provider,
      operation,
      amount,
      fallbackToAuth,   // ⭐ FIX
    });

    let liveCardSaved = false;
    try {
      await this.db.saveCardCheck(userId, parsed, enriched);
      if (enriched.status === 'LIVE') {
        await this.db.saveLiveCardFull(userId, parsed, enriched, enriched.bin);
        liveCardSaved = true;
      }
    } catch (dbErr) {
      logSyscallError('recheck.save', dbErr);
      console.error('[DB] recheck save:', dbErr.message);
    }

    res.write(JSON.stringify({
      type: 'result',
      cardId,
      panMasked: enriched.panMasked,
      exp: enriched.exp,
      cvv: enriched.cvv,
      status: enriched.status,
      reason: enriched.reason || 'unknown',
      reasonShort: enriched.reasonShort || null,
      reasonLong: enriched.reasonLong || null,
      provider: enriched.provider || enriched.providerKey || provider || null,
      providerKey: enriched.providerKey || provider || null,
      providerCode: enriched.providerCode || null,
      duration: enriched.duration || (Date.now() - start),
      bin: enriched.bin || {
        bin: parsed.pan.slice(0, 6)
      },
      liveCardSaved,
      recheck: true,
    }) + '\n');

    return {
      total: 1,
      live: enriched.status === 'LIVE' ? 1 : 0,
      dead: enriched.status === 'DEAD' ? 1 : 0,
      error: enriched.status === 'ERROR' ? 1 : 0,
      savedToLiveCards: liveCardSaved ? 1 : 0,
    };
  }

  // ============================================================
  // ⭐ RECHECK MULTIPLE
  // ============================================================
  async recheckCards({
    userId,
    res,
    cardIds = [],
    provider = null,
    operation = 'live_check',
    amount = 0,
    table = 'live_cards_full',
    fallbackToAuth = false
  }) {
    const summary = {
      total: cardIds.length,
      live: 0,
      dead: 0,
      error: 0,
      missing: 0,
      savedToLiveCards: 0,
      provider: provider || 'auto',
      operation,
      amount: operation === 'preauth' ? amount : 0,
    };

    res.write(JSON.stringify({
      type: 'start',
      mode: 'recheck_bulk',
      total: cardIds.length,
      provider: summary.provider,
      operation,
      amount: summary.amount,
      timestamp: new Date().toISOString(),
    }) + '\n');

    const rows = await this._fetchCardsByIds(userId, cardIds, table);

    let idx = 0;
    for (const id of cardIds) {
      idx++;
      const row = rows.get(id);
      if (!row) {
        summary.missing++;
        res.write(JSON.stringify({
          type: 'result',
          index: idx,
          total: cardIds.length,
          cardId: id,
          status: 'ERROR',
          reason: 'card_not_found',
        }) + '\n');
        continue;
      }

      const parsed = this._rowToParsed(row);
      if (!parsed) {
        summary.error++;
        res.write(JSON.stringify({
          type: 'result',
          index: idx,
          total: cardIds.length,
          cardId: id,
          status: 'INVALID',
          reason: 'format_error',
        }) + '\n');
        continue;
      }

      try {
        const enriched = await this._checkOneViaProvider(parsed, {
          userId,
          provider,
          operation,
          amount,
          fallbackToAuth,   // ⭐ FIX
        });

        let liveCardSaved = false;
        try {
          await this.db.saveCardCheck(userId, parsed, enriched);
          if (enriched.status === 'LIVE') {
            await this.db.saveLiveCardFull(userId, parsed, enriched, enriched.bin);
            liveCardSaved = true;
            summary.savedToLiveCards++;
          }
        } catch (dbErr) {
          logSyscallError('recheckBulk.save', dbErr);
          console.error('[DB] recheckBulk save:', dbErr.message);
        }

        if (enriched.status === 'LIVE') summary.live++;
        else if (enriched.status === 'DEAD') summary.dead++;
        else summary.error++;

        res.write(JSON.stringify({
          type: 'result',
          index: idx,
          total: cardIds.length,
          cardId: id,
          panMasked: enriched.panMasked,
          status: enriched.status,
          reason: enriched.reason || 'unknown',
          provider: enriched.provider || enriched.providerKey || provider || null,
          providerKey: enriched.providerKey || provider || null,
          duration: enriched.duration || 0,
          bin: enriched.bin || {
            bin: parsed.pan.slice(0, 6)
          },
          liveCardSaved,
          recheck: true,
        }) + '\n');
      } catch (e) {
        logSyscallError('recheckBulk.loop', e);
        summary.error++;
        res.write(JSON.stringify({
          type: 'result',
          index: idx,
          total: cardIds.length,
          cardId: id,
          status: 'ERROR',
          reason: 'exception',
          reasonLong: e.message,
        }) + '\n');
      }
    }

    return summary;
  }

  // ============================================================
  // DB HELPERS
  // ============================================================
  async _fetchCardById(userId, cardId, table = 'live_cards_full') {
    const allowed = new Set(['live_cards_full']);
    const t = allowed.has(table) ? table : 'live_cards_full';
    const r = await this.db.pool.query(
      `SELECT * FROM ${t} WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [cardId, userId]
    );
    return r.rows[0] || null;
  }

  async _fetchCardsByIds(userId, cardIds, table = 'live_cards_full') {
    const allowed = new Set(['live_cards_full']);
    const t = allowed.has(table) ? table : 'live_cards_full';
    const ids = (Array.isArray(cardIds) ? cardIds : [])
      .map((v) => parseInt(v, 10))
      .filter((v) => Number.isFinite(v) && v > 0);
    const map = new Map();
    if (ids.length === 0) return map;

    const r = await this.db.pool.query(
      `SELECT * FROM ${t} WHERE user_id = $1 AND id = ANY($2::int[])`,
      [userId, ids]
    );
    for (const row of r.rows) map.set(row.id, row);
    return map;
  }

  async _fetchCardsPage(userId, limit, offset, table = 'live_cards_full') {
    const allowed = new Set(['live_cards_full']);
    const t = allowed.has(table) ? table : 'live_cards_full';
    const r = await this.db.pool.query(
      `SELECT * FROM ${t}
        WHERE user_id = $1
        ORDER BY last_checked_at DESC NULLS LAST, id DESC
        LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    return r.rows;
  }

  _rowToParsed(row) {
    if (!row) return null;
    try {
      const pan = String(row.pan || '').replace(/\D/g, '');
      if (pan.length < 12 || pan.length > 19) return null;

      let expMonth = null,
        expYear = null;
      if (row.exp) {
        const [m, y] = String(row.exp).split('/');
        expMonth = String(m || '').padStart(2, '0');
        const yStr = String(y || '');
        expYear = yStr.length === 2 ? `20${yStr}` : yStr;
      }
      if (!expMonth || !expYear) return null;

      const cvv = String(row.cvv || '').replace(/\D/g, '');
      return {
        raw: `${pan}|${expMonth}/${expYear}|${cvv}`,
        pan,
        expMonth,
        expYear,
        cvv,
        brand: row.brand || '',
        name: row.name || '',
        address: row.address || '',
        city: row.city || '',
        state: row.state || '',
        zip: row.zip || '',
        phone: row.phone || '',
        email: row.email || '',
        country: row.country || '',
      };
    } catch {
      return null;
    }
  }

  // ============================================================
  // ESKİ importAndCheck — ORİJİNAL
  // ============================================================
  async importAndCheck({
    cards,
    userId,
    res
  }) {
    const summary = {
      total: cards.length,
      live: 0,
      dead: 0,
      invalid: 0,
      expired: 0,
      error: 0,
      savedToLiveCards: 0,
    };

    res.write(JSON.stringify({
      type: 'start',
      total: cards.length,
      timestamp: new Date().toISOString(),
    }) + '\n');

    for (let i = 0; i < cards.length; i++) {
      const parsed = CardParser.parseFull(cards[i]);

      if (!parsed) {
        summary.invalid++;
        res.write(JSON.stringify({
          type: 'result',
          index: i + 1,
          total: cards.length,
          status: 'INVALID',
          reason: 'format_error',
        }) + '\n');
        continue;
      }
      if (!luhnCheck(parsed.pan)) {
        summary.invalid++;
        res.write(JSON.stringify({
          type: 'result',
          index: i + 1,
          total: cards.length,
          panMasked: maskPan(parsed.pan),
          status: 'INVALID',
          reason: 'luhn_failed',
        }) + '\n');
        continue;
      }
      if (isExpired(parsed.expMonth, parsed.expYear)) {
        summary.expired++;
        res.write(JSON.stringify({
          type: 'result',
          index: i + 1,
          total: cards.length,
          panMasked: maskPan(parsed.pan),
          status: 'EXPIRED',
          reason: 'expired',
        }) + '\n');
        continue;
      }

      try {
        const enriched = await this._checkOneViaProvider(parsed, {
          userId,
          provider: null,
          operation: 'live_check',
          amount: 0,
        });
        let liveCardSaved = false;
        try {
          await this.db.saveCardCheck(userId, parsed, enriched);
          if (enriched.status === 'LIVE') {
            await this.db.saveLiveCardFull(userId, parsed, enriched, enriched.bin);
            liveCardSaved = true;
            summary.savedToLiveCards++;
          }
        } catch (dbErr) {
          logSyscallError('importAndCheck.save', dbErr);
          console.error('[DB]', dbErr.message);
        }

        if (enriched.status === 'LIVE') summary.live++;
        else if (enriched.status === 'DEAD') summary.dead++;
        else summary.error++;

        res.write(JSON.stringify({
          type: 'result',
          index: i + 1,
          total: cards.length,
          ...enriched,
          liveCardSaved,
        }) + '\n');
      } catch (e) {
        logSyscallError('importAndCheck.loop', e);
        summary.error++;
        res.write(JSON.stringify({
          type: 'result',
          index: i + 1,
          total: cards.length,
          status: 'ERROR',
          reason: e.message,
        }) + '\n');
      }
    }

    return summary;
  }
}

module.exports = ImportService;
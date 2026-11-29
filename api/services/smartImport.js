// ImportService.smartImport başına ekle
const { CreditService } = require('./CreditService');  // ctor'a enjekte et

  async function smartImport({ cards, routeCvvless, userId, res, fallbackToAuth = false }) {
  // ... summary oluşturulduktan sonra
  const { cvvCards, cvvlessCards, invalid, expired } = this.splitCards(cards, routeCvvless);
  const billable = cvvCards.length + (routeCvvless ? cvvlessCards.length : 0);

  // ⭐ Maliyet hesabı
  let requiredCredits = 0;
  requiredCredits += cvvCards.length * ACTION_COSTS.live_check_zero;
  if (routeCvvless) requiredCredits += cvvlessCards.length * ACTION_COSTS.resin_check;
  if (fallbackToAuth) requiredCredits += cvvCards.length * ACTION_COSTS.live_check_fallback; // üst sınır

  const balance = await this.creditService.getBalance(userId);
  if (balance < requiredCredits) {
    res.write(JSON.stringify({
      type: 'error',
      code: 'INSUFFICIENT_CREDITS',
      message: `Yetersiz kredi: bu işlem için ~${requiredCredits} kredi gerekli, bakiyeniz ${balance}. Kredi yükleyin.`,
      required: requiredCredits,
      balance,
      topUpUrl: '/ledger',
    }) + '\n');
    return { ...summary, aborted: 'insufficient_credits' };
  }

  // ⭐ Rezervasyon: baştan düş (her kart için 1× live_check_zero + resin)
  const reservedZero = cvvCards.length + (routeCvvless ? cvvlessCards.length : 0);
  await this.creditService.consume(userId, 'live_check_zero', {
    quantity: cvvCards.length,
    referenceType: 'import_batch',
    note: `Smart import · ${cvvCards.length} kart (provider)`,
  });
  if (routeCvvless && cvvlessCards.length) {
    await this.creditService.consume(userId, 'resin_check', {
      quantity: cvvlessCards.length,
      referenceType: 'import_batch',
      note: `Smart import · ${cvvlessCards.length} kart (resin)`,
    });
  }

  // ... mevcut akış aynen devam eder, ama her kart için ayrıca consume YOK
}
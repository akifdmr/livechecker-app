// ============================================================
// middleware/requireAdmin.js — v2
// - authMiddleware'in çektiği role'ü kullanır (redundant DB call yok)
// - isUserAdmin fallback olarak kalır (rol tablosu ayrıysa)
// - req.isAdmin flag kullanır (role mutation yok)
// - Detaylı log
// ============================================================
const dbService = require('../services/DbService');

async function requireAdmin(req, res, next) {
  try {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Auth gerekli' });
    }

    // authMiddleware role'ü zaten DB'den taze çekti
    if (req.user.role === 'admin') {
      req.isAdmin = true;
      return next();
    }

    // Fallback: ayrı rol tablosu varsa kontrol et
    let isAdmin = false;
    if (typeof dbService.isUserAdmin === 'function') {
      try {
        isAdmin = await dbService.isUserAdmin(req.user.id);
      } catch (e) {
        console.error('[requireAdmin] isUserAdmin hatası:', e.message);
        // Fail-closed: hata varsa admin sayma
        isAdmin = false;
      }
    } else {
      // Metod yoksa sessizce geç — role kontrolü zaten yapıldı
      console.warn(
        '[requireAdmin] dbService.isUserAdmin tanımlı değil — sadece users.role kontrol edildi'
      );
    }

    if (!isAdmin) {
      console.warn('[requireAdmin] Yetkisiz erişim:', {
        userId: req.user.id,
        username: req.user.username,
        role: req.user.role,
        path: req.path,
      });
      return res.status(403).json({ error: 'Admin only' });
    }

    req.isAdmin = true;
    // İsteğe bağlı: role mutation (bazı handler'lar req.user.role === 'admin' bekliyorsa)
    // req.user.role = 'admin';

    next();
  } catch (e) {
    console.error('[requireAdmin]', e.message);
    res.status(500).json({ error: 'Server error' });
  }
}

module.exports = requireAdmin;
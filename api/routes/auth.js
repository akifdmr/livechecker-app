// ============================================================
// routes/auth.js — v2
// Düzeltmeler:
// - Login her zaman session oluşturur ve cookie set eder (mode bağımsız)
// - /auth/me DB'den taze credits okur (JWT'deki stale değer değil)
// - /signalr-token Bearer mode'da da çalışır
// - /logout ve /logout-all çerez temizliği + DB revoke birlikte
// ============================================================
const express = require('express');
const router = express.Router();
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const {
  authMiddleware,
  login,
  createSession,
  setSessionCookies,
  clearSessionCookies,
} = require('../auth');
const { findUserById, getUserPermissions } = require('../db');
const db = require('../db');

// ============================================================
// POST /auth/register — self-service; viewer role, 0 credit
// ============================================================
router.post('/register', async (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const email = String(req.body?.email || '').trim().toLowerCase() || null;
  const password = String(req.body?.password || '');
  const displayName =
    String(req.body?.displayName || '').trim().slice(0, 120) || null;

  if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
    return res.status(400).json({
      error:
        'Username 3-32 karakter olmalı; harf, rakam, nokta, tire ve alt çizgi kullanılabilir',
    });
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Email formatı geçersiz' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Şifre en az 8 karakter olmalı' });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const result = await db.pool.query(
      `INSERT INTO users (username, email, password_hash, role, is_active, credits, display_name)
       VALUES ($1, $2, $3, 'viewer', TRUE, 0, $4)
       RETURNING id, username, email, role, display_name, credits, created_at`,
      [username, email, passwordHash, displayName]
    );
    res.status(201).json({ ok: true, user: result.rows[0] });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        error:
          error.constraint === 'idx_users_username_ci'
            ? 'Bu username kullanımda'
            : 'Bu email zaten kayıtlı',
      });
    }
    console.error('[AUTH] Kayıt oluşturulamadı:', error.message);
    res.status(500).json({ error: 'Hesap oluşturulamadı' });
  }
});

// ============================================================
// POST /auth/login
// ⭐ FIX: Her zaman session oluştur + cookie set et.
//         X-Session-Mode header'ı artık opsiyonel.
// ============================================================
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username ve şifre gerekli' });
    }

    const result = await login(username, password);

    // ⭐ Session + cookie her durumda oluşturulsun
    let session = null;
    try {
      session = await createSession(result.user.id);
      setSessionCookies(
        res,
        session.token,
        null,
        session.expiresAt.getTime() - Date.now(),
        req
      );
    } catch (sessionErr) {
      // Web clients authenticate with the HttpOnly session cookie, not this JWT.
      // Returning success without a session would immediately log the user out.
      console.error('[AUTH] Session oluşturulamadı:', sessionErr.message);
      return res.status(503).json({ error: 'Oturum başlatılamadı. Lütfen tekrar deneyin.' });
    }

    // ⭐ Hem user hem token dön (frontend hangisini isterse kullanır)
    return res.json({
      user: result.user,
      token: result.token, // Bearer (extension/API için)
      sessionId: session?.id || null,
    });
  } catch (e) {
    console.error('[AUTH] Login hatası:', e.message);
    res.status(401).json({ error: e.message });
  }
});

// ============================================================
// GET /auth/me
// ⭐ FIX: credits DB'den taze okunur (JWT'deki stale değer değil)
// ============================================================
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const user = await findUserById(req.user.id);
    if (!user || !user.is_active) {
      return res.status(401).json({ error: 'Kullanıcı pasif veya bulunamadı' });
    }

    const permissions = await getUserPermissions(user.id);

    // ⭐ DB'deki güncel credits değerini kullan
    return res.json({
      user: {
        ...user,
        credits:
          typeof user.credits === 'number'
            ? user.credits
            : req.user.credits ?? 0,
        permissions,
      },
    });
  } catch (error) {
    console.error('[AUTH] /me hatası:', error.message);
    res.status(500).json({ error: 'Kullanıcı bilgisi alınamadı' });
  }
});

router.get('/action-bans', authMiddleware, async (req, res, next) => {
  try {
    const result = await db.pool.query(
      `SELECT action_key, reason, updated_at
         FROM user_action_bans WHERE user_id=$1 ORDER BY action_key`,
      [req.user.id]
    );
    res.set('Cache-Control', 'no-store');
    return res.json({ bans: result.rows });
  } catch (error) { return next(error); }
});

// ============================================================
// GET /auth/sessions
// ============================================================
router.get('/sessions', authMiddleware, async (req, res) => {
  try {
    const sessions = await db.pool.query(
      `SELECT id, created_at, last_seen_at, idle_expires_at, expires_at
         FROM user_sessions
        WHERE user_id = $1
          AND revoked_at IS NULL
          AND idle_expires_at > NOW()
          AND expires_at > NOW()
        ORDER BY last_seen_at DESC`,
      [req.user.id]
    );
    res.json({
      sessions: sessions.rows.map((item) => ({
        ...item,
        current: item.id === req.user.sessionId,
      })),
    });
  } catch (error) {
    console.error('[AUTH] /sessions hatası:', error.message);
    res.status(500).json({ error: 'Oturumlar listelenemedi' });
  }
});

// ============================================================
// DELETE /auth/sessions/:id
// ============================================================
router.delete('/sessions/:id', authMiddleware, async (req, res) => {
  try {
    const result = await db.pool.query(
      `UPDATE user_sessions
          SET revoked_at = NOW()
        WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
        RETURNING id`,
      [req.params.id, req.user.id]
    );
    if (!result.rowCount) {
      return res.status(404).json({ error: 'Oturum bulunamadı' });
    }
    if (req.params.id === req.user.sessionId) {
      clearSessionCookies(res, req);
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('[AUTH] DELETE session hatası:', error.message);
    res.status(500).json({ error: 'Oturum kapatılamadı' });
  }
});

// ============================================================
// POST /auth/logout
// ============================================================
router.post('/logout', authMiddleware, async (req, res) => {
  try {
    if (req.user.sessionId) {
      await db.pool.query(
        `UPDATE user_sessions
            SET revoked_at = NOW()
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
        [req.user.sessionId, req.user.id]
      );
    }
    clearSessionCookies(res, req);
    res.json({ ok: true });
  } catch (error) {
    console.error('[AUTH] Logout hatası:', error.message);
    // Hata olsa bile cookie'yi temizle
    clearSessionCookies(res, req);
    res.json({ ok: true });
  }
});

// ============================================================
// POST /auth/logout-all
// ============================================================
router.post('/logout-all', authMiddleware, async (req, res) => {
  try {
    await db.pool.query(
      `UPDATE user_sessions
          SET revoked_at = NOW()
        WHERE user_id = $1 AND revoked_at IS NULL`,
      [req.user.id]
    );
    clearSessionCookies(res, req);
    res.json({ ok: true });
  } catch (error) {
    console.error('[AUTH] Logout-all hatası:', error.message);
    clearSessionCookies(res, req);
    res.json({ ok: true });
  }
});

// ============================================================
// POST /auth/signalr-token
// ⭐ FIX: Bearer mode'da da çalışır (sessionId yoksa fallback)
// ============================================================
router.post('/signalr-token', authMiddleware, (req, res) => {
  if (!process.env.JWT_SECRET) {
    return res.status(500).json({ error: 'JWT_SECRET yapılandırılmamış' });
  }

  // sessionId yoksa (Bearer mode) kullanıcı ID'sini fallback olarak kullan
  const sessionId = req.user.sessionId || `bearer-${req.user.id}`;

  const token = jwt.sign(
    {
      id: req.user.id,
      username: req.user.username,
      email: req.user.email,
      role: req.user.role,
      sessionId,
    },
    process.env.JWT_SECRET,
    { expiresIn: '2m' }
  );

  res.json({ token });
});

// ============================================================
// PATCH /auth/profile
// ============================================================
router.patch('/profile', authMiddleware, async (req, res) => {
  try {
    const username =
      req.body?.username === undefined
        ? undefined
        : String(req.body.username).trim().toLowerCase();
    const email =
      req.body?.email === undefined
        ? undefined
        : String(req.body.email).trim().toLowerCase();
    const displayName =
      req.body?.displayName === undefined
        ? undefined
        : String(req.body.displayName).trim().slice(0, 120) || null;

    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');

    if (username !== undefined && !/^[a-z0-9_.-]{3,32}$/.test(username)) {
      return res.status(400).json({
        error:
          'Username 3-32 karakter olmalı; harf, rakam, nokta, tire ve alt çizgi kullanılabilir',
      });
    }
    if (email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Geçerli email gerekli' });
    }
    if (newPassword && newPassword.length < 8) {
      return res.status(400).json({ error: 'Yeni şifre en az 8 karakter olmalı' });
    }
    if (newPassword && !currentPassword) {
      return res
        .status(400)
        .json({ error: 'Şifre değiştirmek için mevcut şifre gerekli' });
    }

    const current = await db.pool.query(
      'SELECT password_hash FROM users WHERE id = $1 AND is_active = TRUE',
      [req.user.id]
    );
    if (!current.rowCount) {
      return res.status(401).json({ error: 'Hesap bulunamadı' });
    }
    if (
      newPassword &&
      !(await bcrypt.compare(currentPassword, current.rows[0].password_hash))
    ) {
      return res.status(400).json({ error: 'Mevcut şifre yanlış' });
    }

    const sets = [];
    const values = [];

    if (username !== undefined) {
      values.push(username);
      sets.push(`username = $${values.length}`);
    }
    if (email !== undefined) {
      values.push(email);
      sets.push(`email = $${values.length}`);
    }
    if (displayName !== undefined) {
      values.push(displayName);
      sets.push(`display_name = $${values.length}`);
    }
    if (newPassword) {
      values.push(await bcrypt.hash(newPassword, 12));
      sets.push(`password_hash = $${values.length}`);
    }

    if (!sets.length) {
      return res.status(400).json({ error: 'Güncellenecek alan yok' });
    }

    values.push(req.user.id);
    const result = await db.pool.query(
      `UPDATE users SET ${sets.join(', ')} WHERE id = $${values.length}
       RETURNING id, username, email, role, display_name, is_active, created_at, last_login`,
      values
    );

    // Şifre değiştiyse tüm oturumları kapat
    if (newPassword) {
      await db.pool.query(
        `UPDATE user_sessions
            SET revoked_at = NOW()
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [req.user.id]
      );
      clearSessionCookies(res, req);
    }

    const permissions = await getUserPermissions(req.user.id);
    const fresh = result.rows[0];

    res.json({
      user: {
        ...fresh,
        credits:
          typeof fresh.credits === 'number' ? fresh.credits : req.user.credits ?? 0,
        permissions,
      },
    });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        error:
          error.constraint === 'idx_users_username_ci'
            ? 'Bu username kullanımda'
            : 'Bu email zaten kayıtlı',
      });
    }
    console.error('[AUTH] Profil güncellenemedi:', error.message);
    res.status(500).json({ error: 'Profil güncellenemedi' });
  }
});

module.exports = router;

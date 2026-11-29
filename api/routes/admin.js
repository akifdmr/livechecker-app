// ============================================================
// routes/admin.js — sadece admin role'lü kullanıcılar
// ============================================================
const express      = require('express');
const bcrypt       = require('bcrypt');
const router       = express.Router();
const { authMiddleware } = require('../auth');
const requireAdmin = require('../middleware/requireAdmin');
const adminService = require('../services/AdminService');
const dbService    = require('../services/DbService');
const { CreditsSettingsService } = require('../services/CreditsSettingsService');
const { QistPaymentService } = require('../services/QistPaymentService');
const creditsService = new CreditsSettingsService(dbService.pool);
const qistPayments = new QistPaymentService(dbService.pool);

// ⭐ Tüm /admin/* rotaları için tek satırda kapı bekçisi
router.use(authMiddleware, requireAdmin);

// ============================================================
// Helper: userId query parametresini parse et
// ============================================================
function parseUserId(q) {
  if (q === undefined || q === null || q === '') return null;
  const n = parseInt(q, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const allowedRoles = new Set(['user', 'checker', 'operator', 'finance', 'viewer', 'admin']);
const roleForPermissions = (role) => role === 'user' ? 'viewer' : role;

function normalizeRoles(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) return null;
  const roles = [...new Set(value.map((role) => String(role).trim().toLowerCase()))];
  if (roles.some((role) => !allowedRoles.has(role))) return null;
  if (roles.includes('admin') && roles.length > 1) return null;
  return roles;
}

async function saveUserRoles(client, userId, roles) {
  await client.query('DELETE FROM user_roles WHERE user_id = $1', [userId]);
  for (const role of roles) {
    const result = await client.query('SELECT id FROM roles WHERE name = $1', [roleForPermissions(role)]);
    if (result.rows[0]) {
      await client.query('INSERT INTO user_roles(user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, result.rows[0].id]);
    }
  }
}

async function isLastActiveAdmin(client, userId) {
  const result = await client.query(
    `SELECT COUNT(*)::int AS count FROM users WHERE role = 'admin' AND is_active = TRUE AND id <> $1`,
    [userId]
  );
  return result.rows[0].count === 0;
}

// ============================================================
// DASHBOARD
// ============================================================
router.get('/dashboard', async (req, res, next) => {
  try {
    const stats = await adminService.getDashboardStats();
    res.json(stats);
  } catch (e) { next(e); }
});

router.post('/credits', async (req, res, next) => {
  const userId = Number(req.body?.userId);
  const amount = Number(req.body?.amount);
  const idempotencyKey = String(req.body?.idempotencyKey || '').trim();
  const note = String(req.body?.note || '').trim();
  if (!Number.isSafeInteger(userId) || userId < 1) return res.status(400).json({ error: 'Kullanıcı seçimi geçersiz' });
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) return res.status(400).json({ error: 'Kredi tutarı 0 ile 1.000.000 arasında olmalı' });
  if (!idempotencyKey || idempotencyKey.length > 120) return res.status(400).json({ error: 'İşlem anahtarı geçersiz' });
  if (note.length > 500) return res.status(400).json({ error: 'Not en fazla 500 karakter olabilir' });
  try {
    const target = await dbService.pool.query('SELECT role FROM users WHERE id=$1 AND is_active=TRUE', [userId]);
    if (!target.rowCount) return res.status(404).json({ error: 'Aktif kullanıcı bulunamadı' });
    if (target.rows[0].role === 'admin') return res.status(400).json({ error: 'Admin hesaplarına kredi yüklenemez' });
    const result = await creditsService.grant({
      userId, amount, entryType: 'admin_grant', referenceType: 'admin_grant',
      referenceId: `admin-${req.user.id}`, idempotencyKey, createdBy: req.user.id, note,
    });
    return res.json({ ok: true, ...result });
  } catch (error) { return next(error); }
});

router.get('/credits/ledger', async (req, res, next) => {
  const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
  const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
  const userId = parseUserId(req.query.userId);
  try {
    const values = [];
    const where = userId ? (values.push(userId), 'WHERE cl.user_id=$1') : '';
    values.push(limit, offset);
    const result = await dbService.pool.query(
      `SELECT cl.id, cl.user_id, u.username, cl.amount, cl.balance_after,
              cl.entry_type, cl.reference_type, cl.reference_id, cl.created_at
         FROM credit_ledger cl JOIN users u ON u.id=cl.user_id
         ${where} ORDER BY cl.created_at DESC, cl.id DESC LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return res.json({ entries: result.rows });
  } catch (error) { return next(error); }
});

router.get('/settings', async (req, res, next) => {
  try { return res.json({ settings: await creditsService.listSettings() }); }
  catch (error) { return next(error); }
});

router.put('/settings', async (req, res, next) => {
  const settings = req.body?.settings;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return res.status(400).json({ error: 'Ayar listesi geçersiz' });
  }
  try {
    for (const [key, value] of Object.entries(settings)) {
      await creditsService.setSetting({ key, value, adminUserId: req.user.id });
    }
    return res.json({ settings: await creditsService.listSettings() });
  } catch (error) { return next(error); }
});

router.get('/credit-requests', async (req, res, next) => {
  const requestedStatus = String(req.query.status || 'pending');
  if (!['pending', 'approved', 'rejected', 'all'].includes(requestedStatus)) {
    return res.status(400).json({ error: 'Talep durumu geçersiz' });
  }
  try {
    const params = [];
    const where = requestedStatus === 'all' ? '' : 'WHERE cr.status=$1';
    if (requestedStatus !== 'all') params.push(requestedStatus);
    const result = await dbService.pool.query(
      `SELECT cr.id, cr.user_id, u.username, cr.requested_amount, cr.message,
              cr.status, cr.approved_amount, cr.admin_note, cr.created_at, cr.resolved_at,
              EXISTS(SELECT 1 FROM credit_payment_sessions all_sessions WHERE all_sessions.credit_request_id=cr.id) AS has_payment_session,
              cps.status AS payment_status, cps.currency
         FROM credit_requests cr
         JOIN users u ON u.id=cr.user_id
         LEFT JOIN LATERAL (
           SELECT status, currency FROM credit_payment_sessions
           WHERE credit_request_id=cr.id ORDER BY attempt DESC LIMIT 1
         ) cps ON TRUE
         ${where}
        ORDER BY cr.created_at DESC, cr.id DESC LIMIT 500`,
      params
    );
    res.json({ requests: result.rows });
  } catch (e) { next(e); }
});

router.patch('/credit-requests/:id', async (req, res, next) => {
  const id = Number.parseInt(req.params.id, 10);
  const amount = Number(req.body?.requestedAmount);
  const message = String(req.body?.message || '').trim().slice(0, 500) || null;
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Talep numarası geçersiz' });
  if (!Number.isFinite(amount) || amount < 1 || amount > 100000) return res.status(400).json({ error: 'Talep tutarı 1 ile 100,000 USD arasında olmalı' });
  try {
    const result = await dbService.pool.query(
      `UPDATE credit_requests cr SET requested_amount=$2, message=$3, updated_at=NOW()
        WHERE cr.id=$1 AND cr.status='pending'
          AND NOT EXISTS (SELECT 1 FROM credit_payment_sessions cps WHERE cps.credit_request_id=cr.id)
       RETURNING cr.id, cr.requested_amount, cr.message, cr.status`,
      [id, Math.round(amount * 100) / 100, message]
    );
    if (!result.rowCount) {
      const exists = await dbService.pool.query('SELECT status FROM credit_requests WHERE id=$1', [id]);
      if (!exists.rowCount) return res.status(404).json({ error: 'Kredi talebi bulunamadı' });
      return res.status(409).json({ error: 'Yalnızca ödeme oturumu açılmamış bekleyen talepler düzenlenebilir' });
    }
    await dbService.pool.query(
      `INSERT INTO audit_events(user_id, action, resource_type, resource_id, metadata)
       VALUES($1,'credit_request.update','credit_request',$2,$3::jsonb)`,
      [req.user.id, String(id), JSON.stringify({ requestedAmount: result.rows[0].requested_amount })]
    );
    return res.json({ request: result.rows[0] });
  } catch (error) { return next(error); }
});

router.post('/credit-requests/:id/resolve', async (req, res, next) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Talep numarası geçersiz' });
  if (!['approve', 'reject'].includes(req.body?.decision)) return res.status(400).json({ error: 'Karar approve veya reject olmalı' });
  if (req.body.decision === 'approve') {
    const approvedAmount = Number(req.body?.approvedAmount);
    const adminNote = String(req.body?.adminNote || '').trim().slice(0, 500) || 'Yönetici tarafından onaylandı';
    if (!Number.isFinite(approvedAmount) || approvedAmount <= 0 || approvedAmount > 1000000) return res.status(400).json({ error: 'Onay tutarı 0 ile 1,000,000 arasında olmalı' });
    const client = await dbService.pool.connect();
    try {
      await client.query('BEGIN');
      const requestResult = await client.query('SELECT id,user_id,requested_amount,status FROM credit_requests WHERE id=$1 FOR UPDATE', [id]);
      const request = requestResult.rows[0];
      if (!request) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Kredi talebi bulunamadı' }); }
      if (request.status !== 'pending') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Talep zaten sonuçlandırılmış' }); }
      const sessionResult = await client.query('SELECT status FROM credit_payment_sessions WHERE credit_request_id=$1 ORDER BY attempt DESC LIMIT 1 FOR UPDATE', [id]);
      if (sessionResult.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Ödeme oturumu açılmış talepler yalnızca sağlayıcı ödemeyi doğruladığında otomatik onaylanır' });
      }
      const userResult = await client.query('SELECT credits,role,is_active FROM users WHERE id=$1 FOR UPDATE', [request.user_id]);
      if (!userResult.rowCount || !userResult.rows[0].is_active || userResult.rows[0].role === 'admin') {
        await client.query('ROLLBACK'); return res.status(409).json({ error: 'Kullanıcı hesabı kredi onayına uygun değil' });
      }
      const currentBalance = Number(userResult.rows[0].credits || 0);
      const amount = Math.round(approvedAmount * 100) / 100;
      const nextBalance = Math.round((currentBalance + amount) * 100) / 100;
      await client.query('UPDATE users SET credits=$1 WHERE id=$2', [nextBalance, request.user_id]);
      await client.query(
        `INSERT INTO credit_ledger(user_id,amount,balance_after,entry_type,reference_type,reference_id,idempotency_key,created_by,note)
         VALUES($1,$2,$3,'admin_grant','credit_request',$4,$5,$6,$7)`,
        [request.user_id, amount, nextBalance, String(id), `credit-request-admin-${id}`, req.user.id, adminNote]
      );
      await client.query(
        `UPDATE credit_requests SET status='approved', approved_amount=$2, admin_note=$3,
                resolved_by=$4, resolved_at=NOW(), updated_at=NOW() WHERE id=$1`,
        [id, amount, adminNote, req.user.id]
      );
      await client.query(
        `INSERT INTO audit_events(user_id,action,resource_type,resource_id,metadata)
         VALUES($1,'credit_request.approve','credit_request',$2,$3::jsonb)`,
        [req.user.id, String(id), JSON.stringify({ userId: request.user_id, amount, balance: nextBalance })]
      );
      await client.query('COMMIT');
      return res.json({ request: { id, status: 'approved', approved_amount: amount }, balance: nextBalance });
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      return next(error);
    } finally { client.release(); }
  }
  try {
    const result = await dbService.pool.query(
      `SELECT cr.id, cr.status, cps.provider_session_id, cps.status AS payment_status
         FROM credit_requests cr
         LEFT JOIN LATERAL (
           SELECT provider_session_id, status FROM credit_payment_sessions
           WHERE credit_request_id=cr.id ORDER BY attempt DESC LIMIT 1
         ) cps ON TRUE
        WHERE cr.id=$1`,
      [id]
    );
    const request = result.rows[0];
    if (!request) return res.status(404).json({ error: 'Kredi talebi bulunamadı' });
    if (request.status !== 'pending') return res.status(409).json({ error: 'Talep zaten sonuçlandırılmış' });
    if (request.provider_session_id && !['expired', 'failed'].includes(request.payment_status)) {
      const verified = await qistPayments.verifySession(request.provider_session_id);
      if (verified.status === 'paid') {
        await qistPayments.applyPaidSession(request.provider_session_id, verified);
        return res.status(409).json({ error: 'Ödeme doğrulandı; bakiye otomatik yüklendi' });
      }
      if (verified.status === 'pending') return res.status(409).json({ error: 'Ödeme bağlantısı hâlâ açık; talep reddedilemez' });
      if (['expired', 'failed'].includes(verified.status)) {
        await dbService.pool.query(
          `UPDATE credit_payment_sessions SET status=$2, updated_at=NOW() WHERE provider_session_id=$1`,
          [request.provider_session_id, verified.status]
        );
      }
    }
    const updated = await dbService.pool.query(
      `UPDATE credit_requests SET status='rejected', resolved_by=$2,
              resolved_at=NOW(), admin_note='Yönetici tarafından reddedildi'
        WHERE id=$1 AND status='pending' RETURNING id, status, resolved_at`,
      [id, req.user.id]
    );
    if (!updated.rowCount) return res.status(409).json({ error: 'Talep başka bir işlem tarafından sonuçlandırıldı' });
    res.json({ request: updated.rows[0] });
  } catch (e) { next(e); }
});

// ============================================================
// USERS
// ============================================================
router.get('/users', async (req, res, next) => {
  try {
    const users = await adminService.listUsers(req.query);
    const total = await adminService.countUsers(req.query);
    res.json({ users, total });
  } catch (e) { next(e); }
});

router.get('/users/:id/action-bans', async (req, res, next) => {
  const userId = Number.parseInt(req.params.id, 10);
  if (!Number.isSafeInteger(userId) || userId < 1) return res.status(400).json({ error: 'Kullanıcı numarası geçersiz' });
  try {
    const [user, actions] = await Promise.all([
      dbService.pool.query('SELECT id,role FROM users WHERE id=$1', [userId]),
      dbService.pool.query(
        `SELECT p.permission_key AS action_key,p.label,ub.reason,ub.action_key IS NOT NULL AS banned
           FROM permissions p LEFT JOIN user_action_bans ub ON ub.action_key=p.permission_key AND ub.user_id=$1
          ORDER BY p.permission_key`, [userId]
      ),
    ]);
    if (!user.rowCount) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
    return res.json({ actions: actions.rows, manageable: user.rows[0].role !== 'admin' });
  } catch (error) { return next(error); }
});

router.put('/users/:id/action-bans', async (req, res, next) => {
  const userId = Number.parseInt(req.params.id, 10);
  const actionKeys = req.body?.actionKeys;
  const reason = String(req.body?.reason || '').trim().slice(0, 500) || null;
  if (!Number.isSafeInteger(userId) || userId < 1) return res.status(400).json({ error: 'Kullanıcı numarası geçersiz' });
  if (!Array.isArray(actionKeys) || actionKeys.length > 100 || actionKeys.some((key) => typeof key !== 'string')) return res.status(400).json({ error: 'Aksiyon listesi geçersiz' });
  const client = await dbService.pool.connect();
  try {
    await client.query('BEGIN');
    const user = await client.query('SELECT id,role FROM users WHERE id=$1 FOR UPDATE', [userId]);
    if (!user.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Kullanıcı bulunamadı' }); }
    if (user.rows[0].role === 'admin') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Admin hesaplarına işlem bazlı ban uygulanmaz' }); }
    const keys = [...new Set(actionKeys)];
    const found = keys.length ? await client.query('SELECT permission_key FROM permissions WHERE permission_key=ANY($1::text[])', [keys]) : { rows: [] };
    if (found.rows.length !== keys.length) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Listede bilinmeyen aksiyon var' }); }
    await client.query('DELETE FROM user_action_bans WHERE user_id=$1', [userId]);
    for (const key of keys) {
      await client.query(
        `INSERT INTO user_action_bans(user_id,action_key,reason,banned_by,updated_at)
         VALUES($1,$2,$3,$4,NOW())`, [userId,key,reason,req.user.id]
      );
    }
    await client.query(
      `INSERT INTO audit_events(user_id,action,resource_type,resource_id,metadata)
       VALUES($1,'user.action_bans.update','user',$2,$3::jsonb)`,
      [req.user.id,String(userId),JSON.stringify({ actionKeys: keys, reason })]
    );
    await client.query('COMMIT');
    return res.json({ actionKeys: keys, reason });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    return next(error);
  } finally { client.release(); }
});

router.get('/rbac/roles', async (req, res, next) => {
  try {
    const [rolesResult, permissionsResult] = await Promise.all([
      dbService.pool.query(
        `SELECT r.id, r.name, r.description,
                COALESCE(json_agg(json_build_object('key', p.permission_key, 'label', p.label))
                  FILTER (WHERE p.id IS NOT NULL), '[]'::json) AS permissions
           FROM roles r
           LEFT JOIN role_permissions rp ON rp.role_id = r.id
           LEFT JOIN permissions p ON p.id = rp.permission_id
          GROUP BY r.id ORDER BY r.name`
      ),
      dbService.pool.query('SELECT permission_key AS key, label FROM permissions ORDER BY permission_key'),
    ]);
    res.json({ roles: rolesResult.rows, permissions: permissionsResult.rows });
  } catch (e) { next(e); }
});

router.put('/rbac/roles/:id', async (req, res, next) => {
  const id = parseInt(req.params.id, 10);
  const permissionKeys = req.body?.permissions;
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Geçersiz rol id' });
  if (!Array.isArray(permissionKeys) || permissionKeys.some((key) => typeof key !== 'string')) {
    return res.status(400).json({ error: 'Yetki listesi geçersiz' });
  }
  const client = await dbService.pool.connect();
  try {
    await client.query('BEGIN');
    const roleResult = await client.query('SELECT id, name FROM roles WHERE id = $1 FOR UPDATE', [id]);
    if (!roleResult.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Rol bulunamadı' });
    }
    if (roleResult.rows[0].name === 'admin') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Admin rolünün tüm yetkileri korunur' });
    }
    const uniqueKeys = [...new Set(permissionKeys)];
    const matching = await client.query('SELECT id, permission_key FROM permissions WHERE permission_key = ANY($1::text[])', [uniqueKeys]);
    if (matching.rowCount !== uniqueKeys.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Bilinmeyen yetki anahtarı var' });
    }
    await client.query('DELETE FROM role_permissions WHERE role_id = $1', [id]);
    for (const permission of matching.rows) {
      await client.query('INSERT INTO role_permissions(role_id, permission_id) VALUES($1, $2)', [id, permission.id]);
    }
    await client.query('COMMIT');
    res.json({ ok: true, permissions: uniqueKeys });
  } catch (e) {
    await client.query('ROLLBACK');
    return next(e);
  } finally {
    client.release();
  }
});

router.post('/users', async (req, res, next) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const role = String(req.body?.role || 'viewer').trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
    return res.status(400).json({ error: 'Username 3-32 karakter olmalı; harf, rakam, nokta, tire ve alt çizgi kullanılabilir' });
  }
  if (password.length < 8) return res.status(400).json({ error: 'Şifre en az 8 karakter olmalı' });
  if (!allowedRoles.has(role)) return res.status(400).json({ error: 'Geçersiz kullanıcı rolü' });

  const client = await dbService.pool.connect();
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    await client.query('BEGIN');
    const result = await client.query(
      `INSERT INTO users(username, password_hash, role, is_active, credits)
       VALUES($1, $2, $3, TRUE, 0)
       RETURNING id, username, email, role, credits, is_active, created_at, last_login, last_seen_at`,
      [username, passwordHash, role]
    );
    await saveUserRoles(client, result.rows[0].id, [role]);
    await client.query('COMMIT');
    return res.status(201).json({ user: result.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return res.status(409).json({ error: 'Bu username kullanımda' });
    return next(error);
  } finally {
    client.release();
  }
});

router.patch('/users/:id', async (req, res, next) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Geçersiz id' });
  const body = req.body || {};
  const fields = Object.keys(body);
  if (!fields.length || fields.some((key) => !['username', 'role', 'is_active', 'password'].includes(key))) {
    return res.status(400).json({ error: 'Güncellenecek alanlar geçersiz' });
  }
  if (body.username !== undefined && !/^[a-z0-9_.-]{3,32}$/i.test(String(body.username).trim())) {
    return res.status(400).json({ error: 'Username 3-32 karakter olmalı' });
  }
  if (body.password !== undefined && String(body.password).length < 8) return res.status(400).json({ error: 'Şifre en az 8 karakter olmalı' });
  if (body.is_active !== undefined && typeof body.is_active !== 'boolean') return res.status(400).json({ error: 'is_active boolean olmalı' });
  if (body.role !== undefined && !allowedRoles.has(String(body.role).trim().toLowerCase())) return res.status(400).json({ error: 'Geçersiz kullanıcı rolü' });
  const role = body.role === undefined ? undefined : String(body.role).trim().toLowerCase();
  if (id === Number(req.user.id) && (role !== undefined && role !== 'admin' || body.is_active === false)) {
    return res.status(400).json({ error: 'Kendi admin hesabınızı düşüremez veya engelleyemezsiniz' });
  }

  const client = await dbService.pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT id, role, is_active FROM users WHERE id = $1 FOR UPDATE', [id]);
    if (!current.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
    }
    const removesAdmin = current.rows[0].role === 'admin' && current.rows[0].is_active && (role !== undefined && role !== 'admin' || body.is_active === false);
    if (removesAdmin && await isLastActiveAdmin(client, id)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Sistemde en az bir aktif admin kalmalı' });
    }

    const values = [];
    const assignments = [];
    if (body.username !== undefined) { values.push(String(body.username).trim().toLowerCase()); assignments.push(`username = $${values.length}`); }
    if (role !== undefined) { values.push(role); assignments.push(`role = $${values.length}`); }
    if (body.is_active !== undefined) { values.push(body.is_active); assignments.push(`is_active = $${values.length}`); }
    if (body.password !== undefined) { values.push(await bcrypt.hash(String(body.password), 12)); assignments.push(`password_hash = $${values.length}`); }
    values.push(id);
    const result = await client.query(
      `UPDATE users SET ${assignments.join(', ')} WHERE id = $${values.length}
       RETURNING id, username, email, role, credits, is_active, created_at, last_login, last_seen_at`, values
    );
    if (role !== undefined) await saveUserRoles(client, id, [role]);
    await client.query('COMMIT');
    return res.json({ user: result.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return res.status(409).json({ error: 'Bu username kullanımda' });
    return next(error);
  } finally {
    client.release();
  }
});

router.put('/users/:id/roles', async (req, res, next) => {
  const id = parseInt(req.params.id, 10);
  const roles = normalizeRoles(req.body?.roles);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Geçersiz id' });
  if (!roles) return res.status(400).json({ error: 'Roller geçersiz veya birlikte atanamaz' });
  if (id === Number(req.user.id) && !roles.includes('admin')) return res.status(400).json({ error: 'Kendi admin rolünüzü kaldıramazsınız' });

  const client = await dbService.pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT id, role, is_active FROM users WHERE id = $1 FOR UPDATE', [id]);
    if (!current.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
    }
    if (current.rows[0].role === 'admin' && current.rows[0].is_active && !roles.includes('admin') && await isLastActiveAdmin(client, id)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Sistemde en az bir aktif admin kalmalı' });
    }
    await client.query('UPDATE users SET role = $1 WHERE id = $2', [roles[0], id]);
    await saveUserRoles(client, id, roles);
    await client.query('COMMIT');
    return res.json({ ok: true, roles });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

router.delete('/users/:id', async (req, res, next) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Geçersiz id' });
  if (id === Number(req.user.id)) return res.status(400).json({ error: 'Kendi admin hesabınızı silemezsiniz' });
  const client = await dbService.pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT id, role, is_active FROM users WHERE id = $1 FOR UPDATE', [id]);
    if (!current.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
    }
    if (current.rows[0].role === 'admin' && current.rows[0].is_active && await isLastActiveAdmin(client, id)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Sistemde en az bir aktif admin kalmalı' });
    }
    await client.query('DELETE FROM users WHERE id = $1', [id]);
    await client.query('COMMIT');
    return res.json({ ok: true });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

router.get('/users/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return res.status(400).json({ error: 'Geçersiz id' });

    const [user, liveCards, txns] = await Promise.all([
      adminService.getUser(id),
      adminService.listLiveCards({ userId: id, limit: 50 }),
      adminService.listMerchantTransactions({ userId: id, limit: 50 }),
    ]);
    if (!user) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
    res.json({ user, liveCards, transactions: txns });
  } catch (e) { next(e); }
});

// ============================================================
// LIVE CARDS
// ============================================================
router.get('/live-cards', async (req, res, next) => {
  try {
    const userId = parseUserId(req.query.userId);
    const cards = await adminService.listLiveCards({ ...req.query, userId });
    const total = await adminService.countLiveCards({ userId });
    res.json({ cards, total });
  } catch (e) { next(e); }
});

// ============================================================
// ENROLLMENTS
// ============================================================
router.get('/enrollments', async (req, res, next) => {
  try {
    const userId = parseUserId(req.query.userId);
    const rows = await adminService.listEnrollments({ ...req.query, userId });
    res.json({ enrollments: rows });
  } catch (e) { next(e); }
});

// ============================================================
// MERCHANT TRANSACTIONS
// ============================================================
router.get('/merchant-transactions', async (req, res, next) => {
  try {
    const userId = parseUserId(req.query.userId);
    const rows = await adminService.listMerchantTransactions({ ...req.query, userId });
    res.json({ transactions: rows });
  } catch (e) { next(e); }
});

// ============================================================
// PROVIDER TRANSACTIONS — DbService zaten userId=null destekliyor
// ============================================================
router.get('/provider-transactions', async (req, res, next) => {
  try {
    const rows = await dbService.listProviderTransactions({
      userId:      parseUserId(req.query.userId),
      provider:    req.query.provider || null,
      action:      req.query.action   || null,
      status:      req.query.status   || null,
      dateFrom:    req.query.dateFrom || null,
      dateTo:      req.query.dateTo   || null,
      limit:       req.query.limit,
      offset:      req.query.offset,
    });
    res.json({ transactions: rows });
  } catch (e) { next(e); }
});

router.get('/provider-summary', async (req, res, next) => {
  try {
    const rows = await dbService.getProviderSummary({
      userId:   parseUserId(req.query.userId),
      provider: req.query.provider || null,
      dateFrom: req.query.dateFrom || null,
      dateTo:   req.query.dateTo   || null,
    });
    res.json({ summary: rows });
  } catch (e) { next(e); }
});

// ============================================================
// BIN HISTORY / FAVORITES / SUBSCRIPTIONS
// ============================================================
router.get('/bin-history', async (req, res, next) => {
  try {
    const rows = await adminService.listBinHistory({
      userId: parseUserId(req.query.userId),
      limit:  req.query.limit,
      offset: req.query.offset,
    });
    res.json({ history: rows });
  } catch (e) { next(e); }
});

router.get('/favorites', async (req, res, next) => {
  try {
    const rows = await adminService.listFavorites({
      userId: parseUserId(req.query.userId),
      limit:  req.query.limit,
      offset: req.query.offset,
    });
    res.json({ favorites: rows });
  } catch (e) { next(e); }
});

router.get('/subscription-cards', async (req, res, next) => {
  try {
    const rows = await adminService.listSubscriptionCards({
      userId: parseUserId(req.query.userId),
      limit:  req.query.limit,
      offset: req.query.offset,
    });
    res.json({ cards: rows });
  } catch (e) { next(e); }
});

router.get('/subscription-prechecks', async (req, res, next) => {
  try {
    const rows = await adminService.listSubscriptionPrechecks({
      userId: parseUserId(req.query.userId),
      limit:  req.query.limit,
      offset: req.query.offset,
    });
    res.json({ prechecks: rows });
  } catch (e) { next(e); }
});

// ============================================================
// AUDIT LOG — admin erişimlerini kaydetmek istersen
// ============================================================
router.post('/audit-view', async (req, res, next) => {
  try {
    const { targetUserId, resource, resourceId } = req.body || {};
    await dbService.auditEvent(
      req.user.id,
      'admin.view',
      resource || null,
      resourceId || null,
      { targetUserId: targetUserId || null, ip: req.ip }
    );
    res.json({ ok: true });
  } catch (e) { next(e); }
});

module.exports = router;

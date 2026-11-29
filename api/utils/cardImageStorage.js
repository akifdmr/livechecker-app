// ============================================================
// utils/cardImageStorage.js
// Üretilen görselleri diske kaydeder, public URL döner.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', 'public', 'card-images');

function ensureDir(userId) {
  const dir = path.join(ROOT, String(userId));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function downloadAndSave(url, userId, side) {
  let res;
  try { res = await fetch(url); }
  catch {
    throw Object.assign(new Error('Görsel sağlayıcısından dosya alınamadı'), {
      statusCode: 502, code: 'IMAGE_DOWNLOAD_FAILED',
    });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Görsel sağlayıcısı HTTP ${res.status} döndürdü`), {
      statusCode: 502, code: 'IMAGE_DOWNLOAD_FAILED',
    });
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < pngSignature.length || !buf.subarray(0, pngSignature.length).equals(pngSignature)) {
    throw Object.assign(new Error('Görsel sağlayıcısı geçerli PNG dosyası döndürmedi'), {
      statusCode: 502, code: 'IMAGE_OUTPUT_INVALID',
    });
  }

  const uuid = crypto.randomBytes(8).toString('hex');
  const filename = `${uuid}-${side}.png`;
  const dir = ensureDir(userId);
  const filePath = path.join(dir, filename);
  fs.writeFileSync(filePath, buf);

  // Express static: app.use('/card-images', express.static('public/card-images'))
  return {
    diskPath: filePath,
    publicUrl: `/card-images/${userId}/${filename}`,
  };
}

function deleteFile(diskPath) {
  try {
    if (fs.existsSync(diskPath)) fs.unlinkSync(diskPath);
  } catch (e) {
    console.warn('[CARD-IMAGE-STORE] delete:', e.message);
  }
}

module.exports = { downloadAndSave, deleteFile };

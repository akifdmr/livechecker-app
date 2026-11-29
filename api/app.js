// ============================================================
// LIVE CHECK BACKEND v3.5 — ReCheck force desteği + servis enjeksiyonu
// + Single-service deploy (Render/Railway/Fly) — Express serves FE+BE
// ============================================================

// ⭐ CRASH GUARD — en üstte
process.on('unhandledRejection', (reason, promise) => {
  console.error('[UNHANDLED REJECTION]', reason);
  if (reason && reason.stack) console.error(reason.stack);
});
process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT EXCEPTION]', err);
  if (err && err.stack) console.error(err.stack);
});

require('dotenv').config();
const express = require('express');
const { randomUUID } = require('node:crypto');
const cors = require('cors');
const path = require('path');
const http = require('node:http');
const fs = require('node:fs');
const config = require('./config');
const { verifyToken, authMiddleware, getSessionIdentity, cookieValue, SESSION_COOKIE } = require('./auth');

// ── Core ──
const BinDatabase = require('./core/BinDatabase');
const LoadBalancer = require('./core/LoadBalancer');
const ProviderFactory = require('./core/ProviderFactory');
const { ProviderRegistry } = require('./services/providerRegistry');
const ProxyManager = require('./core/ProxyManager');

// ── Services ──
const RoutingService = require('./services/RoutingService');
const CardChecker = require('./services/CardChecker');
const ResinService = require('./services/ResinService');
const ImportService = require('./services/ImportService');
const DbService = require('./services/DbService');
const IntelService = require('./services/IntelService');
const CorrelationService = require('./services/CorrelationService');
const PaymentService = require('./services/PaymentService');
const ProcessorRoutingService = require('./services/ProcessorRoutingService');
const { migrate } = require('./services/MigrationService');

// ── Routes ──
const authRoutes = require('./routes/auth');
const cardsRoutes = require('./routes/cards');
const checkRoutes = require('./routes/check');
const importRoutes = require('./routes/import');
const processorDumpRoutes = require('./routes/processor-dumps');
const binRoutes = require('./routes/bin');
const subscriptionsRoutes = require('./routes/subscriptions');
const favoritesRoutes = require('./routes/favorites');
const adminRoutes = require('./routes/admin');
const bankAccountsRoutes = require('./routes/bank-accounts');
const processorsRoutes = require('./routes/processors');
const loadCardsRoutes = require('./routes/load-cards');
const loadsRoutes = require('./routes/loads');
const collectionsRoutes = require('./routes/collections');
const statsRoutes = require('./routes/stats');
const intelRoutes = require('./routes/intel');
const graphRoutes = require('./routes/graph');
const paymentRoutes = require('./routes/payments');
const chargeRoutes = require('./routes/charge');
const processorRoutingRoutes = require('./routes/processor-routing');
const posRoutes = require('./routes/pos');
const ledgerRoutes = require('./routes/ledger');
const provisionsRoutes = require('./routes/provisions');
const messagesRoutes = require('./routes/messages');
const qistPaymentRoutes = require('./routes/qistPayments');
const cardImageRoutes = require('./routes/cardImage');
const chargeProviderRoutes = require('./providers/chargeProviders');

// ============================================================
// ORTAM
// ============================================================
const APP_ENV = config.APP_ENV || 'development';
const IS_DEV = config.IS_DEV === true;
const SERVE_WEB = config.SERVE_WEB === true;

// ============================================================
// APP
// ============================================================
const app = express();
let viteServer = null;

const webDistPath = path.join(__dirname, '..', 'web', 'dist');
const webIndexFile = path.join(webDistPath, 'index.html');
const hasWebBuild = fs.existsSync(webIndexFile);

const cardImagesPath = path.join(__dirname, 'public', 'card-images');
if (!fs.existsSync(cardImagesPath)) {
  fs.mkdirSync(cardImagesPath, { recursive: true });
}

// ============================================================
// OPENAPI DOCS
// ============================================================
const openApiPath = path.join(__dirname, 'docs', 'openapi.json');
app.get('/api-docs/openapi.json', (req, res) => res.sendFile(openApiPath));
app.get('/api-docs', (req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>LiveChecker API Docs</title><link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css"></head>
<body><div id="swagger-ui"></div><script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
<script>window.onload=()=>SwaggerUIBundle({url:'/api-docs/openapi.json',dom_id:'#swagger-ui',deepLinking:true});</script></body></html>`);
});

// ============================================================
// MIDDLEWARE SIRASI
// ============================================================
const allowedFrontendOrigins = new Set(
  String(process.env.FRONTEND_ORIGINS || process.env.FRONTEND_ORIGIN || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);
app.use(cors({
  origin: (origin, cb) => cb(null, !origin || allowedFrontendOrigins.has(origin)),
  credentials: true,
}));
app.use(express.json({
  limit: '10mb',
  verify: (req, _res, buffer) => {
    if (String(req.originalUrl || req.url).split('?')[0] === '/webhooks/qist') {
      req.rawBody = Buffer.from(buffer);
    }
  },
}));

app.use((req, res, next) => {
  const skipLog =
    req.path === '/health' ||
    req.path.startsWith('/api-docs') ||
    req.path.startsWith('/assets/') ||
    req.path.startsWith('/card-images/');

  req.requestId = randomUUID();
  const startedAt = Date.now();
  res.setHeader('X-Request-ID', req.requestId);

  if (!skipLog) {
    res.on('finish', () => {
      console.info('[HTTP]', JSON.stringify({
        method: req.method,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
      }));
    });
  }
  next();
});

app.get('/card-images/:userId/:filename', authMiddleware, async (req, res) => {
  const userId = Number(req.params.userId);
  const filename = String(req.params.filename || '');
  if (!Number.isSafeInteger(userId) || userId < 1 || !/^[a-f0-9]{16}-(front|back|sample)\.png$/i.test(filename)) {
    return res.status(404).json({ error: 'Görsel bulunamadı' });
  }
  if (req.user.role !== 'admin' && Number(req.user.id) !== userId) {
    return res.status(403).json({ error: 'Bu görsele erişim yetkiniz yok' });
  }
  const filePath = path.join(cardImagesPath, String(userId), filename);
  try {
    const owned = await DbService.pool.query(
      `SELECT 1 FROM card_images
        WHERE user_id=$1 AND bin='000000' AND (front_path=$2 OR back_path=$2)
        LIMIT 1`,
      [userId, filePath]
    );
    if (!owned.rowCount) return res.status(404).json({ error: 'Görsel bulunamadı' });
    return res.sendFile(filePath, { maxAge: '1h', etag: true }, (error) => {
      if (error && !res.headersSent) res.status(error.statusCode || 404).json({ error: 'Görsel bulunamadı' });
    });
  } catch {
    return res.status(503).json({ error: 'Görsel arşivine şu anda erişilemiyor' });
  }
});
app.use('/card-images', (_req, res) => res.status(404).json({ error: 'Görsel bulunamadı' }));

app.use((req, _res, next) => {
  if (
    req.url === '/api' ||
    req.url.startsWith('/api/') ||
    req.url.startsWith('/api?')
  ) {
    req._wasApiPrefixed = true;
    req.url = req.url.slice(4) || '/';
  }
  next();
});

// ============================================================
// CHECKER ROLÜ KISITLAMASI
// ============================================================
app.use(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  let user = token ? verifyToken(token) : null;
  if (!user && cookieValue(req, SESSION_COOKIE)) {
    try { user = await getSessionIdentity(cookieValue(req, SESSION_COOKIE)); }
    catch (error) { console.error('[AUTH] Checker session role lookup failed:', error.message); }
  }

  if (user?.role !== 'checker') return next();
  if (!req._wasApiPrefixed) return next();

  const allowed =
    (req.method === 'POST' && req.path === '/bin-check') ||
    (req.method === 'GET' &&
      (req.path === '/bin-history' ||
        req.path === '/bin-favorites' ||
        req.path === '/subscription-cards' ||
        req.path === '/subscription-prechecks' ||
        /^\/bin\/\d{6}$/.test(req.path) ||
        req.path === '/auth/me')) ||
    (req.method === 'POST' && /^\/subscription-cards\/\d+\/preflight$/.test(req.path));

  if (!allowed) {
    return res.status(403).json({
      error:
        'Bu kullanıcı yalnızca BIN metadata sorgusu, abonelik kartı yerel ön kontrolü ve kendi kontrol geçmişine erişebilir.',
    });
  }
  next();
});

// ============================================================
// DEPENDENCY INIT
// ============================================================

const proxyManager = new ProxyManager();
const proxyStats = proxyManager.stats();
console.log(`[INIT] ${proxyStats.total} proxy yüklendi (${proxyStats.alive} aktif)`);

const routingService = new RoutingService();

const binDb = new BinDatabase(config.BIN_CSV_PATH);
binDb.load();

const { providers, healths } = ProviderFactory.createAll(config.PROVIDERS, {
  isDev: IS_DEV,
});
const paymentProviders = { ...providers };
if (config.GLOBALPAYMENT_GENIUS?.enabled) {
  const { provider } = ProviderFactory.create(
    'globalpayments-genius',
    config.GLOBALPAYMENT_GENIUS
  );
  paymentProviders['globalpayments-genius'] = provider;
  console.log('[PAYMENT_PROVIDER] Global Payments Genius registered for tokenized POS actions.');
}
if (config.POYNT_TERMINAL?.enabled) {
  const PoyntTerminalProvider = require('./providers/PoyntTerminalProvider');
  paymentProviders['poynt-terminal'] = new PoyntTerminalProvider('poynt-terminal', config.POYNT_TERMINAL);
  console.log('[PAYMENT_PROVIDER] GoDaddy Poynt Payment Bridge registered for terminal POS actions.');
}
const providerRegistry = new ProviderRegistry(paymentProviders);
console.log(`\n[BOOT] Ortam: ${APP_ENV} ${IS_DEV ? '(DEV)' : '(PROD)'}`);
console.log(`[BOOT] Yüklenen provider'lar (${Object.keys(providers).length}):`);
Object.entries(providers).forEach(([key, p]) => {
  const h = healths[key];
  console.log(
    `   - ${key} (${p.config?.type || '?'}) — ${p.name}` +
      (h ? ` [weight: ${h.weight ?? '?'}]` : '')
  );
});
console.log('');

const loadBalancer = new LoadBalancer(healths);
const intelService = new IntelService(proxyManager);
const correlationService = new CorrelationService(intelService, proxyManager);

const cardChecker = new CardChecker(
  providers,
  healths,
  loadBalancer,
  binDb,
  config.EXTERNAL_BIN_API,
  proxyManager
);

const resinService = new ResinService(
  path.join(__dirname, 'selenium-check.py'),
  proxyManager
);

const importService = new ImportService(cardChecker, resinService, DbService);

const paymentService = new PaymentService(paymentProviders, DbService);
const processorRoutingService = new ProcessorRoutingService();

// ============================================================
// ⭐ SERVICE LOCATOR — Route'ların `req.app.locals` üzerinden
//    servislere erişmesini sağlar. Recheck force desteği için kritik.
// ============================================================
app.locals.services = {
  providers,
  paymentProviders,
  providerRegistry,
  healths,
  loadBalancer,
  binDb,
  cardChecker,
  paymentService,
  resinService,
  importService,
  dbService: DbService,
  proxyManager,
  routingService,
  intelService,
  correlationService,
  processorRoutingService,
  isDev: IS_DEV,
  appEnv: APP_ENV,
};

// Her servisi tek tek de set et (bazı route'lar direkt erişebilsin)
app.locals.providers = providers;
app.locals.paymentProviders = paymentProviders;
app.locals.providerRegistry = providerRegistry;
app.locals.healths = healths;
app.locals.loadBalancer = loadBalancer;
app.locals.binDb = binDb;
app.locals.cardChecker = cardChecker;
app.locals.paymentService = paymentService;
app.locals.resinService = resinService;
app.locals.importService = importService;   // ⭐ KRİTİK
app.locals.dbService = DbService;
app.locals.proxyManager = proxyManager;
app.locals.routingService = routingService;
app.locals.intelService = intelService;
app.locals.correlationService = correlationService;
app.locals.processorRoutingService = processorRoutingService;

// ============================================================
// DEPS BUNDLE
// ============================================================
const deps = {
  providers,
  paymentProviders,
  providerRegistry,
  healths,
  loadBalancer,
  binDb,
  cardChecker,
  paymentService,
  resinService,
  importService,
  dbService: DbService,
  proxyManager,
  routingService,
  intelService,
  correlationService,
  processorRoutingService,
  isDev: IS_DEV,
  appEnv: APP_ENV,
  authenticate: authMiddleware,
};

// ============================================================
// ROUTES
// ============================================================
function mount(path, mod, name) {
  if (typeof mod !== 'function') {
    throw new Error(`[ROUTES] "${name}" fonksiyon değil (typeof=${typeof mod})`);
  }
  const isRouter = !!(mod.stack && mod.handle);
  const mw = isRouter ? mod : (mod.length > 0 ? mod(deps) : mod());
  if (typeof mw !== 'function') {
    throw new Error(`[ROUTES] "${name}" router döndürmedi (typeof=${typeof mw})`);
  }
  app.use(path, mw);
  console.log(`[ROUTES] ✅ ${name.padEnd(20)} → ${path} (${isRouter ? 'router' : 'factory'})`);
}

mount('/auth', authRoutes,             'auth');
mount('/',     cardsRoutes,            'cards');
mount('/',     checkRoutes,            'check');
mount('/',     paymentRoutes,          'payments');
mount('/',     importRoutes,           'import');
mount('/',     processorDumpRoutes,    'processorDump');
mount('/',     binRoutes,              'bin');
mount('/',     subscriptionsRoutes,    'subscriptions');
mount('/',     favoritesRoutes,        'favorites');
mount('/admin', adminRoutes,           'admin');
mount('/',     bankAccountsRoutes,     'bankAccounts');
mount('/',     processorsRoutes,       'processors');
mount('/',     loadCardsRoutes,        'loadCards');
mount('/',     loadsRoutes,            'loads');
mount('/',     collectionsRoutes,      'collections');
mount('/',     statsRoutes,            'stats');
mount('/',     intelRoutes,            'intel');
mount('/',     graphRoutes,            'graph');
mount('/',     chargeRoutes,           'charge');
mount('/',     processorRoutingRoutes, 'processorRouting');
mount('/',     posRoutes,              'pos');
mount('/',     ledgerRoutes,           'ledger');
mount('/',     provisionsRoutes,       'provisions');
mount('/',     messagesRoutes,         'messages');
mount('/',     qistPaymentRoutes,     'qistPayments');
mount('/',     cardImageRoutes,        'cardImage');
mount('/',     chargeProviderRoutes,   'chargeProviders');

// ============================================================
// HEALTH
// ============================================================
app.get('/health', async (req, res) => {
  let database = { available: true };
  try {
    await DbService.pool.query('SELECT 1');
  } catch (error) {
    database = { available: false, code: error.code || 'DB_UNAVAILABLE' };
  }

  const providerList = Object.entries(providers).map(([key, p]) => {
    const h = healths[key];
    return {
      key,
      type: p.config?.type || 'unknown',
      name: p.name,
      merchantId: p.config?.merchantId || null,
      available: typeof h?.isAvailable === 'function' ? h.isAvailable() : true,
      weight: h?.weight ?? 0,
      capabilities: {
        verify: typeof p.verify === 'function',
        preAuth: typeof p.preAuth === 'function' || typeof p.preauth === 'function',
        capture: typeof p.capture === 'function',
        refund: typeof p.refund === 'function',
        complete: typeof p.complete === 'function',
        void: typeof p.voidTransaction === 'function',
        sale: typeof p.sale === 'function',
      },
    };
  });

  const ready = database.available;
  res.status(ready ? 200 : 503).json({
    ok: ready,
    ready,
    database,
    env: APP_ENV,
    isDev: IS_DEV,
    uptime: process.uptime(),
    providers: providerList,
    providerCount: providerList.length,
    binCount: binDb.bins.size,
    proxies: proxyManager.stats(),
    webBuild: hasWebBuild ? 'available' : 'missing',
    cardImageGen: {
      replicateConfigured: !!process.env.REPLICATE_API_TOKEN,
      storagePath: cardImagesPath,
    },
  });
});

// ============================================================
// STATIC FRONTEND
// ============================================================
if (hasWebBuild) {
  console.log(`[WEB] Static frontend serving from: ${webDistPath}`);

  app.use(
    express.static(webDistPath, {
      index: false,
      maxAge: '1h',
      etag: true,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        }
      },
    })
  );

  app.get('*', (req, res, next) => {
    if (
      req._wasApiPrefixed ||
      req.path === '/health' ||
      req.path.startsWith('/api-docs') ||
      req.path.startsWith('/card-images/')
    ) {
      return next();
    }
    if (req.method !== 'GET') return next();

    res.sendFile(webIndexFile, (err) => {
      if (err) next(err);
    });
  });
} else {
  console.log(
    `[WEB] No frontend build at ${webDistPath} — running in API-only mode`
  );
}

// ============================================================
// VITE DEV MIDDLEWARE
// ============================================================
async function attachWebDevMiddleware(server) {
  if (!IS_DEV || !SERVE_WEB) return;
  const { createServer } = await import('vite');
  viteServer = await createServer({
    configFile: path.resolve(__dirname, '../web/vite.config.ts'),
    appType: 'spa',
    server: {
      host: '0.0.0.0',
      middlewareMode: true,
      hmr: { server },
    },
  });
  app.use(viteServer.middlewares);
  console.log('[WEB] Vite dev middleware mounted.');
}

// ============================================================
// 404
// ============================================================
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'POST') return next();
  res.status(404).json({
    error: 'Not found',
    path: req.originalUrl,
    wasApi: !!req._wasApiPrefixed,
  });
});

// ============================================================
// GLOBAL ERROR HANDLER
// ============================================================
app.use((err, req, res, next) => {
  console.error(
    '[SERVER ERROR]',
    JSON.stringify({
      requestId: req.requestId || null,
      method: req.method,
      path: req.path,
      code: err.code || null,
      status: err.status || err.statusCode || null,
    })
  );
  console.error(err.stack || err);

  if (res.headersSent) return next(err);

  const dependencyUnavailable = [
    'ENOTFOUND',
    'EHOSTUNREACH',
    'ETIMEDOUT',
    'ECONNREFUSED',
  ].includes(err.code);

  res
    .status(dependencyUnavailable ? 503 : err.status || err.statusCode || 500)
    .json({
      success: false,
      code: dependencyUnavailable
        ? 'DEPENDENCY_UNAVAILABLE'
        : err.code || null,
      error: dependencyUnavailable
        ? 'Bağımlı servise erişilemiyor. Ödeme durumunu kontrol etmeden tekrar göndermeyin.'
        : err.message || 'Internal server error',
      requestId: req.requestId || null,
    });
});

// ============================================================
// BAŞLAT
// ============================================================
async function startServer() {
  try {
    await migrate(DbService.pool);
    console.log('[DB] Migration kontrolü tamamlandı.');
  } catch (err) {
    console.error('[BOOT] Database initialization failed:', err.message);
    console.error(
      '[BOOT] Check DATABASE_URL/PGUSER/PGPASSWORD or run: docker compose up -d postgres'
    );
    process.exit(1);
  }

  const server = http.createServer(app);

  try {
    await attachWebDevMiddleware(server);
  } catch (err) {
    console.error('[WEB] Vite could not start:', err.message);
    process.exit(1);
  }

  server.on('close', () => viteServer?.close());
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `[BOOT] Port ${config.PORT} is already in use. Stop its owner or set PORT in .env.`
      );
    } else {
      console.error('[BOOT] HTTP server error:', err.message);
    }
    process.exit(1);
  });

  server.listen(Number(config.PORT), '0.0.0.0', () => {
    const providerList = Object.entries(providers).map(
      ([key, p]) => `${key} (${p.config?.type || '?'})`
    );
    const ps = proxyManager.stats();

    console.log(`\n========================================`);
    console.log(`  LIVE CHECK BACKEND v3.5`);
    console.log(`  Ortam: ${APP_ENV} ${IS_DEV ? '🔧 (DEV)' : '🚀 (PROD)'}`);
    console.log(`  Port: ${config.PORT}`);
    console.log(`  BIN kayıtları: ${binDb.bins.size}`);
    console.log(`  Proxy: ${ps.total} adet (${ps.alive} aktif)`);
    console.log(`  Web build: ${hasWebBuild ? '✅ served' : '❌ API-only'}`);
    console.log(`  Card images: ${cardImagesPath}`);
    console.log(`  Replicate: ${process.env.REPLICATE_API_TOKEN ? '✅ configured' : '⚠️  MISSING TOKEN'}`);
    console.log(`  Aktif Provider'lar (${providerList.length}):`);
    providerList.forEach((p) => console.log(`    - ${p}`));
    console.log(`  Service Locator: app.locals.* (importService, cardChecker, ...)`);  // ⭐ YENİ
    console.log(`  Endpoint'ler:`);
    console.log(`    POST /check       → LiveCheck`);
    console.log(`    POST /live-cards/:id/recheck (force=true → cooldown yok)`);  // ⭐ YENİ
    console.log(`    POST /live-cards/check/selected (NDJSON)`);  // ⭐ YENİ
    console.log(`    POST /live-cards/check/page (NDJSON)`);  // ⭐ YENİ
    console.log(`    POST /live-cards/recheck (toplu, NDJSON)`);  // ⭐ YENİ
    console.log(`    POST /preauth     → Provizyon al`);
    console.log(`    POST /capture     → Provizyonu paraya çevir`);
    console.log(`    POST /refund      → İade`);
    console.log(`    GET  /providers   → Provider listesi`);
    console.log(`    POST /card-image  → PAN'dan kart görseli`);
    console.log(`    GET  /card-image/archive  → Görsel arşivi`);
    console.log(`  DB: Aiven (dataservice-cardmanager)`);
    console.log(`========================================\n`);

    if (typeof loadBalancer.recalculateWeights === 'function') {
      loadBalancer.recalculateWeights();
    }
  });
}

startServer();

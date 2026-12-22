/**
 * Kotogram — server.js
 * Express + Socket.io. Безопасность: helmet, CORS-whitelist, express-rate-limit (несколько уровней),
 * защита от flood в сокетах, multer с жёстким лимитом 50 МБ и валидацией MIME.
 * Сигнализация WebRTC для P2P аудио/видео звонков.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');

const DB = require('./database');
/* Рентген целостности — вспомогательный инструмент админки. Если по какой-то
   причине его файла рядом не оказалось (например, урезали сборку), мессенджер
   обязан работать дальше: без него пропадают только две страницы диагностики. */
let XRAY = null;
try {
  XRAY = require('./xray');
} catch (e) {
  console.warn('[kotogram] модуль проверки целостности недоступен:', e.message);
}

const PORT = Number(process.env.KOTOGRAM_PORT || process.env.PORT || 47821); // Render: PORT=10000, локально/Electron: KOTOGRAM_PORT
const HOST = process.env.KOTOGRAM_HOST || '0.0.0.0';
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;             // без Premium — 50 МБ
const PREMIUM_UPLOAD_BYTES = 1024 * 1024 * 1024;       // Kotogram Premium — 1 ГБ

/* Лимит загрузки для пользователя: подписчики Premium могут до 1 ГБ. */
function uploadLimitFor(user) {
  return user && DB.premiumActive(user) ? PREMIUM_UPLOAD_BYTES : MAX_UPLOAD_BYTES;
}
const UPLOAD_DIR = process.env.KOTOGRAM_UPLOAD_DIR || path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function lanAddresses() {
  const out = [];
  const nets = require('os').networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const ni of nets[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

/* ------------------------------------------------------------------ */
/*  БЕЗОПАСНОСТЬ                                                       */
/* ------------------------------------------------------------------ */
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],   // CSS встроен инлайн в index.html
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:', 'data:'],
      connectSrc: ["'self'", 'ws:', 'wss:'],
      objectSrc: ["'none'"],
      frameAncestors: ["'self'", 'https://*.e2b.app']   // окно Electron + live preview
    }
  },
  frameguard: false,                                     // CSP frame-ancestors вместо X-Frame-Options
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  referrerPolicy: { policy: 'no-referrer' },
  hsts: false
}));

app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true);                    // Electron file://
    let host; try { host = new URL(origin).hostname; } catch { return cb(null, false); }
    const allowList = (process.env.KOTOGRAM_ALLOWED_ORIGINS || '')
      .split(',').map(s => s.trim()).filter(Boolean);
    const ok = /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(host)
      || /\.e2b\.app$/.test(host)
      || allowList.includes(origin) || allowList.includes(host)
      || process.env.KOTOGRAM_PUBLIC === '1';                // режим хостинга
    cb(null, ok);
  },
  credentials: true
}));

app.use(compression());
app.use(express.json({ limit: '16mb' }));
/* Тело больше лимита — говорим об этом человеческим языком */
app.use((err, _req, res, next) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({
      ok: false, error: 'PAYLOAD_TOO_LARGE',
      message: 'Файл слишком большой. Максимум 10 МБ.'
    });
  }
  next(err);
});
app.use(express.urlencoded({ extended: true, limit: '16mb' }));

/* Многоуровневый rate limit — защита от DDoS/brute force */
const ipKey = (req) => req.ip || req.socket.remoteAddress || 'unknown';

const globalLimiter = rateLimit({
  windowMs: 60_000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false,
  keyGenerator: ipKey,
  message: { error: 'RATE_LIMITED', message: 'Слишком много запросов. Повторите позже.' }
});
const searchLimiter = rateLimit({
  windowMs: 60_000, limit: 60, keyGenerator: ipKey,
  message: { error: 'RATE_LIMITED', message: 'Слишком частый поиск.' }
});
const writeLimiter = rateLimit({
  windowMs: 60_000, limit: 120, keyGenerator: ipKey,
  message: { error: 'RATE_LIMITED', message: 'Слишком много операций записи.' }
});
/* Проверки полей формы идут на каждый ввод — лимит мягкий, только против флуда */
const checkLimiter = rateLimit({
  windowMs: 60_000, limit: 300, keyGenerator: ipKey,
  message: { ok: false, error: 'RATE_LIMITED', message: 'Слишком часто. Подождите минуту.' }
});

/* Регистрация: защита от массового создания аккаунтов, но не от опечаток */
const registerLimiter = rateLimit({
  windowMs: 60 * 60_000, limit: 40, keyGenerator: ipKey,
  skip: (_req, res) => res.statusCode >= 400 && res.statusCode < 500 && res.statusCode !== 429,
  message: { ok: false, error: 'RATE_LIMITED', message: 'Слишком много регистраций. Попробуйте позже.' }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60_000, limit: 20, keyGenerator: ipKey, skipSuccessfulRequests: true,
  message: { ok: false, error: 'RATE_LIMITED', message: 'Слишком много попыток входа. Подождите 15 минут.' }
});
/* Админка: отдельный жёсткий лимит. Даже с валидной сессией нельзя
   молотить по этим маршрутам — это и антиперебор, и защита от нагрузки. */
const adminLimiter = rateLimit({
  windowMs: 60_000, limit: 240, keyGenerator: ipKey,
  message: { ok: false, error: 'RATE_LIMITED', message: 'Слишком много запросов к панели.' }
});
const uploadLimiter = rateLimit({
  windowMs: 10 * 60_000, limit: 40, keyGenerator: ipKey,
  message: { error: 'RATE_LIMITED', message: 'Превышен лимит загрузок.' }
});
app.use(globalLimiter);

/* Защита от «медленных» соединений (slowloris) */
const server = http.createServer(app);
server.headersTimeout = 20_000;
server.requestTimeout = 300_000;      // до 5 минут на запрос — большим файлам не обрываться
server.keepAliveTimeout = 15_000;
server.maxHeadersCount = 100;

/* ------------------------------------------------------------------ */
/*  MULTER — загрузка медиа, лимит 50 МБ                               */
/* ------------------------------------------------------------------ */
const ALLOWED_MIME = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml',
  'video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska', 'video/x-msvideo',
  'audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav',
  'audio/mp4', 'audio/aac', 'audio/flac', 'audio/x-flac', 'audio/opus', 'audio/vnd.wav',
  'application/pdf', 'application/zip', 'application/x-zip-compressed',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain', 'application/octet-stream'
]);

/* Имя файла из multipart-формы приходит побайтово и по умолчанию читается
   как latin1. Русское «Дом Алиса.mp3» из-за этого превращалось в
   «ÐÐ¾Ð¼ ÐÐ»Ð¸ÑÐ°.mp3». Возвращаем байты обратно в UTF-8.
   Если файл действительно был назван латиницей, перекодировка ничего не
   меняет, поэтому проверяем результат и при сомнении оставляем исходное. */
function fixName(raw) {
  const name = String(raw || '').trim();
  if (!name) return 'file';
  /* Признак поломки: символы из диапазона, куда попадает UTF-8, прочитанный
     как latin1 (Ã, Ð, Ñ, â и спутники). Чистая латиница сюда не попадает. */
  if (!/[\u00C0-\u00FF]/.test(name)) return name;
  try {
    const fixed = Buffer.from(name, 'latin1').toString('utf8');
    /* Удачная перекодировка не оставляет символа замены */
    if (fixed && !fixed.includes('\uFFFD')) return fixed;
  } catch (_) { /* оставляем как есть */ }
  return name;
}

/* Расширение файла — источник правды о типе, когда браузер прислал
   application/octet-stream (частый случай для mp3, flac, mkv). */
const EXT_MIME = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
  '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac',
  '.weba': 'audio/webm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.m4v': 'video/mp4',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.gif': 'image/gif', '.webp': 'image/webp'
};

/** Вид сообщения по типу файла: картинка, видео, аудио или обычный файл.
    Одна логика на сервере и в клиенте — иначе mp3 у одного показывался
    плеером, а у другого серой карточкой. */
function kindOfMime(mime, ext) {
  const m = String(mime || '').toLowerCase();
  const e = String(ext || '').toLowerCase();
  if (m.startsWith('image/') && m !== 'image/svg+xml') return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  const byExt = EXT_MIME[e] || '';
  if (byExt.startsWith('image/')) return 'image';
  if (byExt.startsWith('video/')) return 'video';
  if (byExt.startsWith('audio/')) return 'audio';
  return 'file';
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    /* На диск кладём латинизированное имя — настоящее хранится в базе */
    let safe = path.basename(fixName(file.originalname)).replace(/[^\w.\-]+/g, '_').slice(-80);
    if (!/[\w]/.test(safe)) safe = 'file';
    /* Аудио в контейнере webm/ogg переименовываем, иначе статика отдаёт video/* и <audio> ломается */
    if (file.mimetype.startsWith('audio/')) {
      if (/\.webm$/i.test(safe)) safe = safe.replace(/\.webm$/i, '.weba');
      if (/\.ogg$/i.test(safe))  safe = safe.replace(/\.ogg$/i, '.oga');
    }
    cb(null, `${Date.now()}_${crypto.randomBytes(6).toString('hex')}_${safe}`);
  }
});

const upload = multer({
  storage,
  limits: {
    /* Мультер держит верхнюю границу (1 ГБ). Точный лимит на пользователя
       (50 МБ / 1 ГБ) проверяем ниже, уже по готовому файлу. */
    fileSize: PREMIUM_UPLOAD_BYTES,
    files: 1,
    fields: 12,
    fieldNameSize: 100,
    fieldSize: 64 * 1024,
    parts: 15
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      return cb(Object.assign(new Error('UNSUPPORTED_MEDIA_TYPE'), { status: 415 }));
    }
    cb(null, true);
  }
});

/* Тип по расширению для статики. С nosniff браузер верит только заголовку,
   поэтому без этой таблицы mp3 и mkv не проигрывались бы вовсе. */
const AUDIO_EXT = { '.weba': 'audio/webm', '.oga': 'audio/ogg', '.m4a': 'audio/mp4',
                    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.opus': 'audio/ogg',
                    '.flac': 'audio/flac', '.aac': 'audio/aac', '.ogg': 'audio/ogg',
                    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
                    '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.m4v': 'video/mp4' };

app.use('/uploads', express.static(UPLOAD_DIR, {
  maxAge: '7d', index: false, dotfiles: 'deny', acceptRanges: true,
  setHeaders: (res, filePath) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const t = AUDIO_EXT[path.extname(filePath).toLowerCase()];
    if (t) res.setHeader('Content-Type', t);       // корректный тип для <audio>/<video>
  }
}));
/* Картинки кейсов и подарков лежат вне renderer — раздаём их отдельно.
   Только чтение, кеш на сутки: файлы неизменяемые. */
app.use('/assets', express.static(path.join(__dirname, 'assets'), {
  maxAge: '1d', index: false, dotfiles: 'ignore'
}));
app.use(express.static(path.join(__dirname, 'renderer'), { index: 'index.html' }));

/* ------------------------------------------------------------------ */
/*  АУТ. КОНТЕКСТ (регистрация/логин вне объёма — юзер уже авторизован) */
/* ------------------------------------------------------------------ */
/* ---------------- Сессии: живут в файле, переживают перезапуск ----------------
   Раньше карта была только в памяти: закрыл приложение — все токены пропали,
   и при следующем запуске снова показывался экран входа.                      */
const SESSIONS = new Map();                       // token -> { userId, createdAt }
const SESSION_TTL = 30 * 24 * 3600 * 1000;        // 30 дней
const SESSION_DIR = process.env.KOTOGRAM_DATA_DIR || path.join(__dirname, 'data');
const SESSION_FILE = path.join(SESSION_DIR, 'sessions.json');

function loadSessions() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    const now = Date.now();
    let alive = 0;
    for (const [token, s] of raw) {
      if (!s || now - s.createdAt > SESSION_TTL) continue;   // просроченные отбрасываем
      /* Сеансы, созданные до появления списка устройств, sid не имеют.
         Без него сеанс нельзя ни показать в списке, ни завершить, поэтому
         достраиваем недостающие поля прямо при загрузке. */
      if (!s.sid) s.sid = crypto.randomBytes(9).toString('hex');
      if (!s.lastSeen) s.lastSeen = s.createdAt;
      if (!s.device) s.device = { name: 'Устройство', platform: 'unknown', arch: '', app: 'Kotogram Desktop', version: '' };
      if (typeof s.ip !== 'string') s.ip = '';
      SESSIONS.set(token, s);
      alive++;
    }
    if (alive) console.log(`[kotogram] восстановлено сессий: ${alive}`);
  } catch (e) {
    console.warn('[kotogram] файл сессий повреждён, начинаем с чистого:', e.message);
    try { fs.unlinkSync(SESSION_FILE); } catch (_) {}
  }
}

let sessionSaveTimer = null;
function saveSessions() {
  /* Пишем не чаще раза в секунду и атомарно, чтобы файл не бился при выходе */
  clearTimeout(sessionSaveTimer);
  sessionSaveTimer = setTimeout(() => {
    try {
      if (!fs.existsSync(SESSION_DIR)) fs.mkdirSync(SESSION_DIR, { recursive: true });
      const tmp = SESSION_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify([...SESSIONS]), 'utf8');
      fs.renameSync(tmp, SESSION_FILE);
    } catch (e) { console.warn('[kotogram] не удалось сохранить сессии:', e.message); }
  }, 1000);
  sessionSaveTimer.unref?.();
}

/* Разбор сведений об устройстве, присланных клиентом при входе.
   Доверять им нельзя — это обычное тело запроса, поэтому всё режем по длине
   и приводим к строке: иначе в список сеансов уедет что угодно. */
function cleanDevice(raw) {
  const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001F<>]/g, '').trim().slice(0, n);
  const d = raw && typeof raw === 'object' ? raw : {};
  const platform = str(d.platform, 16).toLowerCase();
  return {
    name: str(d.name, 48) || 'Устройство',
    platform: ['win32', 'darwin', 'linux'].includes(platform) ? platform : 'unknown',
    arch: str(d.arch, 12),
    app: str(d.app, 32) || 'Kotogram Desktop',
    version: str(d.version, 16)
  };
}

/* Адрес клиента в человеческом виде. Города не показываем: базы geoip в
   приложении нет, а выдумывать город по IP — врать пользователю. */
function clientAddr(req) {
  let ip = String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  if (ip === '::1') ip = '127.0.0.1';
  return ip.slice(0, 45);
}

function issueToken(userId, req, device) {
  const token = crypto.randomBytes(32).toString('hex');
  /* sid — публичный идентификатор сеанса. Наружу отдаём только его:
     сам токен из списка утёк бы прямо в руки угонщику сессии. */
  const sid = crypto.randomBytes(9).toString('hex');
  const now = Date.now();
  SESSIONS.set(token, {
    userId, createdAt: now, sid, lastSeen: now,
    ip: req ? clientAddr(req) : '',
    device: cleanDevice(device)
  });
  saveSessions();
  return token;
}

function userFromToken(token) {
  const s = SESSIONS.get(token);
  if (!s) return null;
  if (Date.now() - s.createdAt > SESSION_TTL) { SESSIONS.delete(token); saveSessions(); return null; }
  /* Отметка последней активности. Пишем не чаще раза в минуту: иначе
     каждый запрос дёргал бы сохранение файла сессий. */
  const now = Date.now();
  if (!s.lastSeen || now - s.lastSeen > 60000) { s.lastSeen = now; saveSessions(); }
  const user = DB.getUser(s.userId);
  /* Пользователя удалили — чистим осиротевшую сессию */
  if (!user) { SESSIONS.delete(token); saveSessions(); return null; }
  /* Забаненный не проходит ни на один маршрут, даже со старым токеном */
  if (DB.isBanned(user.id)) { SESSIONS.delete(token); saveSessions(); return null; }
  return user;
}

/** Разорвать живые сокеты конкретного сеанса: устройство сразу видит выход. */
function kickSocketsByToken(token) {
  if (!token) return 0;
  let n = 0;
  for (const s of io.sockets.sockets.values()) {
    if (s.data?.token !== token) continue;
    try { s.emit('session:revoked', {}); } catch (_) {}
    try { s.disconnect(true); } catch (_) {}
    n++;
  }
  return n;
}

/** Погасить все сессии пользователя — например, при бане. */
function dropUserSessions(userId) {
  let n = 0;
  for (const [token, s] of SESSIONS) if (s.userId === userId) { SESSIONS.delete(token); n++; }
  if (n) saveSessions();
  return n;
}

loadSessions();

function auth(req, res, next) {
  const token = req.header('X-Session') || '';
  const user = userFromToken(token);
  if (!user) return res.status(401).json({ ok: false, error: 'UNAUTHORIZED', message: 'Требуется вход.' });
  req.user = user;
  next();
}
/* Публичная ссылка канала: k.me/имя, приватная: k.me/+код */
const LINK_HOST = process.env.KOTOGRAM_LINK_HOST || 'k.me';
const inviteLink = (chat, code) =>
  chat?.username ? `https://${LINK_HOST}/${chat.username}` : `https://${LINK_HOST}/+${code}`;

const ok = (res, data) => res.json({ ok: true, ...data });
const fail = (res, e) => res.status(e.status || 500)
  .json({
    ok: false, error: e.code || 'INTERNAL', message: e.message || 'Ошибка сервера',
    ...(e.retryAfter ? { retryAfter: e.retryAfter } : {})
  });

/* ------------------------------------------------------------------ */
/*  REST API                                                           */
/* ------------------------------------------------------------------ */
let ACTUAL_PORT = PORT;
app.get('/api/health', (_req, res) => ok(res, {
  uptime: Math.round(process.uptime()), port: ACTUAL_PORT,
  lan: lanAddresses(), hasUsers: DB.hasUsers(),
  maxUpload: MAX_UPLOAD_BYTES, premiumUpload: PREMIUM_UPLOAD_BYTES,
  groupLimit: DB.GROUP_MEMBER_LIMIT
}));

/* ==================================================================== */
/*  АДМИНКА                                                             */
/*  Все проверки — на сервере. Клиент может сколько угодно рисовать у    */
/*  себя красную кнопку: без роли владельца каждый маршрут вернёт 404.   */
/* ==================================================================== */

/* Отдаём 404, а не 403: посторонний не должен даже узнать, что панель есть. */
function adminOnly(req, res, next) {
  if (!DB.isAdmin(req.user)) {
    logAdminAttempt(req);
    return res.status(404).json({ ok: false, error: 'NOT_FOUND', message: 'Не найдено.' });
  }
  next();
}

/* Чужие попытки достучаться до панели видны владельцу в журнале */
const ADMIN_ATTEMPTS = [];
function logAdminAttempt(req) {
  ADMIN_ATTEMPTS.unshift({
    at: Math.floor(Date.now() / 1000),
    user: req.user ? `${req.user.display_name} (@${req.user.username})` : 'аноним',
    userId: req.user?.id || null,
    ip: ipKey(req), path: req.originalUrl, method: req.method
  });
  ADMIN_ATTEMPTS.length = Math.min(ADMIN_ATTEMPTS.length, 100);
  console.warn(`[admin] отказано: ${req.method} ${req.originalUrl} — ${ipKey(req)}`);
}

const adminGuard = [auth, adminLimiter, adminOnly];

/* ---------------- Статистика ---------------- */
/* Вторая статистика: экономика котокоинов */
app.get('/api/admin/economy', adminGuard, (req, res) => {
  try { ok(res, { economy: DB.coinEconomy(), serverTime: Math.floor(Date.now() / 1000) }); }
  catch (e) { fail(res, e); }
});

app.get('/api/admin/stats', adminGuard, (req, res) => {
  try {
    const stats = DB.adminStats();
    ok(res, {
      stats,
      uptime: Math.round(process.uptime()),
      memory: Math.round(process.memoryUsage().heapUsed / 1048576),
      attempts: ADMIN_ATTEMPTS.slice(0, 20),
      serverTime: Math.floor(Date.now() / 1000)
    });
  } catch (e) { fail(res, e); }
});

/* Рентген целостности: проверяем, не подменён ли код мессенджера */
app.get('/api/admin/xray', adminGuard, (req, res) => {
  if (!XRAY) return fail(res, new DB.DbError('XRAY_UNAVAILABLE', 'Проверка целостности недоступна в этой сборке.', 503));
  try { ok(res, { xray: XRAY.scan() }); }
  catch (e) { fail(res, e); }
});

/* Переснять эталон — после честного обновления кода */
app.post('/api/admin/xray/baseline', adminGuard, (req, res) => {
  if (!XRAY) return fail(res, new DB.DbError('XRAY_UNAVAILABLE', 'Проверка целостности недоступна в этой сборке.', 503));
  try {
    const lock = XRAY.createBaseline();
    ok(res, { baselineAt: lock.createdAt, files: Object.keys(lock.files).length });
  } catch (e) { fail(res, e); }
});

/* ---------------- Логи ---------------- */
app.get('/api/admin/logs', adminGuard, (req, res) => {
  try {
    const kind = ['post', 'group', 'message'].includes(req.query.kind) ? req.query.kind : null;
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
    ok(res, DB.listAudit({ kind, query: req.query.q || '', limit }));
  } catch (e) { fail(res, e); }
});

/* ---------------- Инструменты: пользователи ---------------- */
app.get('/api/admin/users', adminGuard, (req, res) => {
  try { ok(res, { users: DB.adminListUsers(req.query.q || '') }); }
  catch (e) { fail(res, e); }
});

app.get('/api/admin/users/:id', adminGuard, (req, res) => {
  try { ok(res, { user: DB.adminUserCard(req.params.id) }); }
  catch (e) { fail(res, e); }
});

app.post('/api/admin/users/:id/ban', adminGuard, (req, res) => {
  try {
    const { amount, unit, reason } = req.body || {};
    const r = DB.banUser(req.user.id, req.params.id, { amount, unit, reason });
    /* Забаненного выкидывает из приложения немедленно, без перезапуска */
    dropUserSessions(req.params.id);
    io.to(`u:${req.params.id}`).emit('account:banned', {
      until: r.until, forever: r.forever, reason: r.reason
    });
    setTimeout(() => {
      for (const sock of io.sockets.sockets.values()) {
        if (sock.data?.user?.id === req.params.id) sock.disconnect(true);
      }
    }, 400);
    io.emit('user:updated', { userId: req.params.id });
    ok(res, { ban: r, user: DB.adminUserCard(req.params.id) });
  } catch (e) { fail(res, e); }
});

app.post('/api/admin/users/:id/unban', adminGuard, (req, res) => {
  try {
    DB.unbanUser(req.params.id, req.user.id);
    io.emit('user:updated', { userId: req.params.id });
    ok(res, { user: DB.adminUserCard(req.params.id) });
  } catch (e) { fail(res, e); }
});

app.post('/api/admin/users/:id/timeout', adminGuard, (req, res) => {
  try {
    const { amount, unit } = req.body || {};
    const r = DB.timeoutUser(req.user.id, req.params.id, { amount, unit });
    io.to(`u:${req.params.id}`).emit('account:silenced', { until: r.until, seconds: r.seconds });
    ok(res, { timeout: r, user: DB.adminUserCard(req.params.id) });
  } catch (e) { fail(res, e); }
});

app.post('/api/admin/users/:id/untimeout', adminGuard, (req, res) => {
  try {
    DB.clearUserTimeout(req.user.id, req.params.id);
    io.to(`u:${req.params.id}`).emit('account:silenced', { until: 0, seconds: 0 });
    ok(res, { user: DB.adminUserCard(req.params.id) });
  } catch (e) { fail(res, e); }
});

/* Kotogram Premium: владелец выдаёт или снимает подписку у пользователя. */
app.post('/api/admin/users/:id/premium', adminGuard, (req, res) => {
  try {
    const on = req.body?.premium !== false;
    const u = DB.setPremium(req.params.id, on);
    io.to(`u:${req.params.id}`).emit('premium:changed', {
      id: req.params.id, premium: DB.premiumActive(u), until: u.premium_until || 0,
      name_color: u.premium_name_color === 1
    });
    ok(res, { user: DB.adminUserCard(req.params.id) });
  } catch (e) { fail(res, e); }
});

/* Скидка на подписку Premium: владелец читает и задаёт (1..100%). */
app.get('/api/admin/discount', adminGuard, (req, res) => {
  try { ok(res, { discount: DB.getDiscount() }); }
  catch (e) { fail(res, e); }
});

app.post('/api/admin/discount', adminGuard, (req, res) => {
  try {
    const d = DB.setDiscount({ enabled: req.body?.enabled, percent: req.body?.percent });
    ok(res, { discount: d });
  } catch (e) { fail(res, e); }
});

/* ---------------- Аукцион (выставление подарка владельцем) ---------------- */
app.get('/api/admin/auction', adminGuard, (req, res) => {
  try {
    ok(res, {
      gifts: DB.giftCatalog(),
      lot: DB.auctionLotView(),
      limits: {
        priceMin: DB.AUCTION_PRICE_MIN,
        priceMax: DB.AUCTION_PRICE_MAX,
        stockMax: DB.AUCTION_STOCK_MAX,
        duration: 300                       // 5 минут — фиксировано
      }
    });
  } catch (e) { fail(res, e); }
});

app.post('/api/admin/auction/set', adminGuard, (req, res) => {
  try {
    const lot = DB.adminSetAuctionLot({
      giftId: req.body?.giftId,
      stock: req.body?.stock,
      price: req.body?.price
    });
    ok(res, { lot });
  } catch (e) { fail(res, e); }
});

/* ---------------- Создание подарка (владелец) ---------------- */
app.get('/api/admin/gifts', adminGuard, (req, res) => {
  try { ok(res, { gifts: DB.listCustomGifts() }); }
  catch (e) { fail(res, e); }
});

app.post('/api/admin/gifts', adminGuard, (req, res) => {
  try {
    const gift = DB.createCustomGift({
      name: req.body?.name,
      name_en: req.body?.name_en,
      sell: req.body?.sell,
      image: req.body?.image,
      animated: req.body?.animated === true || req.body?.kind === 'video'
    });
    ok(res, { gift });
  } catch (e) { fail(res, e); }
});

app.delete('/api/admin/gifts/:id', adminGuard, (req, res) => {
  try {
    const out = DB.deleteCustomGift(req.params.id);
    /* Уведомим тех, у кого забрали подарок: инвентарь и баланс обновились */
    for (const uid of (out.affected || [])) {
      try {
        io.to(`u:${uid}`).emit('gifts:changed', {});
        io.to(`u:${uid}`).emit('coins:changed', { coins: DB.getUser(uid)?.coins });
      } catch (_) {}
    }
    ok(res, out);
  } catch (e) { fail(res, e); }
});

/* ---------------- Галочка (бета) ---------------- */
app.get('/api/admin/verify/targets', adminGuard, (req, res) => {
  try {
    ok(res, {
      users: DB.adminListUsers(req.query.q || '', 200),
      chats: DB.adminListChats(req.query.q || '', 200)
    });
  } catch (e) { fail(res, e); }
});

app.post('/api/admin/verify/:id', adminGuard, (req, res) => {
  try {
    const on = req.body?.verified !== false;
    const r = DB.setVerified(req.user.id, req.params.id, on);
    /* kind нужен клиенту: у канала галочку рисуют другие экраны, чем у человека.
       Событие широковещательное — значок обязан появиться у всех сразу. */
    io.emit('verify:changed', { id: r.id, kind: r.kind, verified: r.verified });
    io.emit('user:updated', { userId: req.params.id, verified: r.verified, kind: r.kind });
    ok(res, r);
  } catch (e) { fail(res, e); }
});

/* ---------------- Регистрация и вход ---------------- */
app.get('/api/auth/state', (_req, res) => ok(res, { hasUsers: DB.hasUsers() }));

app.post('/api/auth/register', registerLimiter, (req, res) => {
  try {
    const { email, password, passwordRepeat, displayName, username, avatar, ownerKey, device } = req.body || {};
    const user = DB.register({ email, password, passwordRepeat, displayName, username, avatar, ownerKey });
    ok(res, { user: DB.publicUser(user), token: issueToken(user.id, req, device) });
  } catch (e) { fail(res, e); }
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  try {
    const { username, login, password, device } = req.body || {};
    const user = DB.authenticate(login || username, password);
    ok(res, { user: DB.publicUser(user), token: issueToken(user.id, req, device) });
  } catch (e) {
    /* Бан — не «неверный пароль»: человек должен узнать срок и причину */
    if (e.code === 'ACCOUNT_BANNED' && e.ban) {
      return res.status(403).json({
        ok: false, error: 'ACCOUNT_BANNED', message: e.message, ban: e.ban
      });
    }
    fail(res, e);
  }
});

app.post('/api/auth/logout', auth, (req, res) => {
  SESSIONS.delete(req.header('X-Session'));
  saveSessions();
  ok(res, {});
});

/* ---------------- Активные сеансы ---------------- */

/* Наружу отдаём sid, но никогда сам токен. Текущий сеанс помечаем current,
   чтобы клиент показал его отдельно и не дал закрыть себя случайно. */
function sessionView(token, s, myToken) {
  const d = s.device || {};
  return {
    sid: s.sid,
    current: token === myToken,
    name: d.name || 'Устройство',
    platform: d.platform || 'unknown',
    app: d.app || 'Kotogram Desktop',
    version: d.version || '',
    arch: d.arch || '',
    ip: s.ip || '',
    createdAt: Math.floor((s.createdAt || 0) / 1000),
    lastSeen: Math.floor((s.lastSeen || s.createdAt || 0) / 1000)
  };
}

app.get('/api/auth/sessions', auth, (req, res) => {
  const myToken = req.header('X-Session') || '';
  const list = [];
  for (const [token, s] of SESSIONS) {
    if (s.userId !== req.user.id) continue;
    list.push(sessionView(token, s, myToken));
  }
  /* Свежие сверху; текущий сеанс клиент показывает отдельным блоком */
  list.sort((a, b) => b.lastSeen - a.lastSeen);
  ok(res, { sessions: list });
});

/* Завершить один чужой сеанс. Свой закрыть этим маршрутом нельзя —
   для выхода есть /api/auth/logout, иначе кнопка «крестик» молча
   выкидывала бы человека из его же приложения. */
app.post('/api/auth/sessions/:sid/revoke', auth, writeLimiter, (req, res) => {
  const myToken = req.header('X-Session') || '';
  const sid = String(req.params.sid || '');
  for (const [token, s] of SESSIONS) {
    if (s.userId !== req.user.id || s.sid !== sid) continue;
    if (token === myToken) {
      return res.status(400).json({
        ok: false, error: 'SESSION_CURRENT', message: 'Это текущий сеанс.'
      });
    }
    SESSIONS.delete(token);
    saveSessions();
    /* Выгоняем устройство немедленно: без этого оно осталось бы
       на связи по уже открытому сокету до перезапуска приложения. */
    kickSocketsByToken(token);
    return ok(res, { sid, revoked: 1 });
  }
  return res.status(404).json({ ok: false, error: 'SESSION_NOT_FOUND', message: 'Сеанс не найден.' });
});

/* Завершить все сеансы, кроме текущего */
app.post('/api/auth/sessions/revoke-others', auth, writeLimiter, (req, res) => {
  const myToken = req.header('X-Session') || '';
  const doomed = [];
  for (const [token, s] of SESSIONS) {
    if (s.userId === req.user.id && token !== myToken) doomed.push(token);
  }
  for (const token of doomed) { SESSIONS.delete(token); kickSocketsByToken(token); }
  if (doomed.length) saveSessions();
  ok(res, { revoked: doomed.length });
});

/* Переименование своего устройства */
app.post('/api/auth/sessions/rename', auth, writeLimiter, (req, res) => {
  const myToken = req.header('X-Session') || '';
  const s = SESSIONS.get(myToken);
  if (!s) return res.status(404).json({ ok: false, error: 'SESSION_NOT_FOUND', message: 'Сеанс не найден.' });
  const name = String(req.body?.name || '').replace(/[\u0000-\u001F<>]/g, '').trim().slice(0, 48);
  if (name.length < 1) {
    return res.status(400).json({ ok: false, error: 'NAME_INVALID', message: 'Введите название устройства.' });
  }
  s.device = { ...(s.device || {}), name };
  saveSessions();
  ok(res, { name });
});

app.get('/api/auth/check-username', checkLimiter, (req, res) => {
  const u = String(req.query.u || '').replace(/^@/, '');
  const valid = /^[A-Za-z][A-Za-z0-9_]{2,31}$/.test(u);
  /* Служебные имена выглядят как обычные занятые: подсказки о ролях не даём */
  const free = valid && !DB.isUsernameTaken(u) && !DB.isReservedUsername(u);
  ok(res, { username: u, valid, available: free });
});

app.get('/api/auth/check-email', checkLimiter, (req, res) => {
  const e = String(req.query.e || '').trim();
  const valid = DB.EMAIL_RE.test(e);
  ok(res, {
    email: e, valid,
    available: valid && !DB.isEmailTaken(e),
    reason: !e ? 'empty' : !valid ? 'format' : DB.isEmailTaken(e) ? 'taken' : 'ok'
  });
});

app.post('/api/me/email', auth, writeLimiter, (req, res) => {
  try { ok(res, { user: DB.publicUser(DB.changeEmail(req.user.id, req.body.email)) }); }
  catch (e) { fail(res, e); }
});

/* Состояние пароля: маска, дата смены и остаток кулдауна */
app.get('/api/me/password', auth, (req, res) => {
  try { ok(res, DB.passwordInfo(req.user.id)); } catch (e) { fail(res, e); }
});

app.post('/api/me/password', auth, writeLimiter, (req, res) => {
  try {
    const { oldPassword, newPassword, repeatPassword } = req.body || {};
    DB.changePassword(req.user.id, oldPassword, newPassword, repeatPassword);
    ok(res, DB.passwordInfo(req.user.id));
  } catch (e) { fail(res, e); }
});

app.post('/api/me/avatar', auth, writeLimiter, (req, res) => {
  try {
    const avatar = req.body.avatar || null;
    const frame = req.body.avatar_frame || null;
    ok(res, { user: DB.publicUser(DB.setAvatar(req.user.id, avatar, frame)) });
  }
  catch (e) { fail(res, e); }
});

/* Kotogram Premium: состояние подписки и витрина тарифов. */
app.get('/api/premium', auth, (req, res) => {
  try { ok(res, { state: DB.premiumState(req.user.id) }); }
  catch (e) { fail(res, e); }
});

/* Оформление подписки: оплата котокоинами со счёта аккаунта. */
app.post('/api/premium/subscribe', auth, writeLimiter, (req, res) => {
  try {
    const out = DB.subscribePremium(req.user.id, String(req.body?.plan || ''));
    io.to(`u:${req.user.id}`).emit('coins:changed', { coins: out.coins });
    io.to(`u:${req.user.id}`).emit('premium:changed', {
      id: req.user.id, premium: out.state.active, until: out.state.until,
      name_color: out.state.name_color
    });
    ok(res, out);
  } catch (e) { fail(res, e); }
});

/* Переключатель «переливание имени» (Premium-подписчик). */
app.post('/api/me/premium/name-color', auth, writeLimiter, (req, res) => {
  try {
    const on = req.body?.on !== false;
    const u = DB.setPremiumNameColor(req.user.id, on);
    io.to(`u:${req.user.id}`).emit('premium:changed', {
      id: req.user.id, premium: DB.premiumActive(u), until: u.premium_until || 0,
      name_color: u.premium_name_color === 1
    });
    ok(res, { user: DB.publicUser(u) });
  } catch (e) { fail(res, e); }
});

app.get('/api/me', auth, (req, res) => ok(res, { user: DB.publicUser(req.user) }));

app.patch('/api/me', auth, writeLimiter, (req, res) => {
  try {
    const body = { ...(req.body || {}) };
    delete body.username;   // защита от смены юзернейма в обход
    ok(res, { user: DB.publicUser(DB.updateUser(req.user.id, body)) });
  }
  catch (e) { fail(res, e); }
});

/* --- Удаление аккаунта --- */
/* Шаг необратимый, поэтому просим текущий пароль: одного нажатия в
   интерфейсе мало, окно могли открыть на чужом незаблокированном компьютере. */
app.post('/api/me/delete', auth, writeLimiter, (req, res) => {
  try {
    const { password } = req.body || {};
    const me0 = DB.getUser(req.user.id);
    if (!password || !me0?.pw_hash
        || !DB.verifyPassword(password, me0.pw_salt, me0.pw_hash)) {
      return res.status(403).json({
        ok: false, error: 'PASSWORD_WRONG', message: 'Неверный пароль.'
      });
    }
    const me = req.user.id;
    const info = DB.deleteAccount(me);

    /* Всех, кто его видел, просим обновить списки: он должен исчезнуть
       из контактов, участников, подписчиков и чёрных списков сразу. */
    for (const uid of info.notify) {
      io.to(`u:${uid}`).emit('user:deleted', { userId: me, username: info.username });
      io.to(`u:${uid}`).emit('chats:refresh', {});
    }
    for (const c of info.removedChats) io.to(`c:${c.id}`).emit('chat:deleted', { chatId: c.id });

    /* Гасим все его сессии и разрываем сокеты — вернуться уже некуда */
    DB.persistNow?.();
    dropUserSessions(me);
    for (const sock of io.sockets.sockets.values()) {
      if (sock.data?.user?.id !== me) continue;
      try { sock.emit('account:deleted', {}); } catch (_) {}
      try { sock.disconnect(true); } catch (_) {}
    }
    ok(res, { deleted: true, username: info.username });
  } catch (e) { fail(res, e); }
});

/* Юзернейм выдаётся один раз при регистрации и больше не меняется */
app.post('/api/me/username', auth, (_req, res) => {
  res.status(403).json({
    ok: false, error: 'USERNAME_LOCKED',
    message: 'Юзернейм менять нельзя — он закреплён за аккаунтом навсегда.'
  });
});

app.get('/api/username/available', auth, searchLimiter, (req, res) => {
  const u = String(req.query.u || '').replace(/^@/, '');
  ok(res, { username: u, available: !DB.isUsernameTaken(u) });
});

/* --- Глобальный поиск: @username, каналы и публичные группы по названию --- */
app.get('/api/search', auth, searchLimiter, (req, res) => {
  try { ok(res, DB.globalSearch(req.query.q, req.user.id, 25)); }
  catch (e) { fail(res, e); }
});

app.get('/api/chats', auth, (req, res) => ok(res, { chats: DB.listChats(req.user.id) }));

app.get('/api/chats/:id/messages', auth, (req, res) => {
  if (!DB.isMember(req.params.id, req.user.id)) {
    return res.status(403).json({
      ok: false, error: 'FORBIDDEN', message: 'Вы не участник этого чата.'
    });
  }
  DB.markRead(req.params.id, req.user.id);
  ok(res, {
    messages: DB.listMessages(req.params.id, {
      limit: Number(req.query.limit) || 60, viewerId: req.user.id
    })
  });
});

app.post('/api/chats/private', auth, writeLimiter, (req, res) => {
  try {
    const peer = req.body.userId ? DB.getUser(req.body.userId) : DB.getUserByUsername(req.body.username);
    if (!peer) throw new DB.DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
    if (DB.isBlockedEither(req.user.id, peer.id)) {
      throw new DB.DbError('BLOCKED', 'Переписка с этим пользователем недоступна.', 403);
    }
    /* Забаненному писать нельзя */
    if (DB.isBanned(peer.id)) {
      throw new DB.DbError('USER_BANNED', 'Этот аккаунт заблокирован.', 403);
    }
    ok(res, { chatId: DB.getOrCreatePrivateChat(req.user.id, peer.id) });
  } catch (e) { fail(res, e); }
});

/* --- Создание группы: жёсткий лимит 50 участников --- */
app.post('/api/groups', auth, writeLimiter, (req, res) => {
  try {
    const { title, about, memberIds = [], isPublic = false, username = null, avatar = null } = req.body || {};
    if (Array.isArray(memberIds) && memberIds.length + 1 > DB.groupLimitForUser(req.user.id)) {
      return res.status(409).json({
        ok: false, error: 'GROUP_MEMBER_LIMIT_REACHED',
        message: `Максимум ${DB.groupLimitForUser(req.user.id)} участников в группе.`
      });
    }
    const chat = DB.createGroup({ ownerId: req.user.id, title, about, memberIds, isPublic, username, avatar });
    io.to(`u:${req.user.id}`).emit('chats:refresh');
    /* Приглашённые сразу видят новую группу */
    (Array.isArray(memberIds) ? memberIds : []).forEach(uidv => io.to(`u:${uidv}`).emit('chats:refresh'));
    ok(res, { chat });
  } catch (e) { fail(res, e); }
});

app.post('/api/channels', auth, writeLimiter, (req, res) => {
  try {
    const { title, about, username = null, isPublic = true, avatar = null } = req.body || {};
    const chat = DB.createChannel({ ownerId: req.user.id, title, about, username, isPublic, avatar });
    io.to(`u:${req.user.id}`).emit('chats:refresh');
    ok(res, { chat });
  } catch (e) { fail(res, e); }
});

app.post('/api/chats/:id/join', auth, writeLimiter, (req, res) => {
  try {
    DB.addMember(req.params.id, req.user.id);
    ok(res, { chatId: req.params.id, members: DB.memberCount(req.params.id) });
  } catch (e) { fail(res, e); }
});

/* ------------------------------------------------------------------ */
/*  УЧАСТНИКИ ГРУППЫ: СПИСОК, РОЛИ, ИСКЛЮЧЕНИЕ, ТАЙМ-АУТЫ             */
/* ------------------------------------------------------------------ */

/* Служебное сообщение о действии модерации: тело — JSON, как у звонков,
   клиент сам соберёт из него человеческую фразу на своём языке. */
function postModerationEvent(chatId, payload) {
  let msg = null;
  try {
    msg = DB.insertMessage({
      chatId, senderId: payload.by, kind: 'system', body: JSON.stringify(payload)
    });
  } catch (_) { return null; }
  emitToChat(chatId, 'message:new', msg);
  emitToChat(chatId, 'chats:refresh');
  return msg;
}

app.get('/api/chats/:id/members', auth, (req, res) => {
  try {
    const chat = DB.getChat(req.params.id);
    if (!chat) return fail(res, new DB.DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404));
    if (!DB.isMember(chat.id, req.user.id)) {
      return fail(res, new DB.DbError('FORBIDDEN', 'Нет доступа.', 403));
    }
    /* Список участников — только у групп. В канале подписчик не видит людей. */
    if (chat.type === 'channel') {
      return fail(res, new DB.DbError('MEMBERS_HIDDEN', 'Список подписчиков канала недоступен.', 403));
    }
    ok(res, {
      members: DB.listMembers(chat.id),
      myRole: DB.getRole(chat.id, req.user.id),
      ownerId: chat.owner_id,
      limit: DB.memberLimitFor(chat),
      timeouts: DB.TIMEOUT_OPTIONS
    });
  } catch (e) { fail(res, e); }
});

/* Выдать или снять права администратора: только владелец */
app.post('/api/chats/:id/members/:userId/role', auth, writeLimiter, (req, res) => {
  try {
    const chatId = req.params.id, targetId = req.params.userId;
    const { role } = req.body || {};
    const out = DB.setMemberRole(chatId, req.user.id, targetId, role);
    const actor = DB.getUser(req.user.id), target = DB.getUser(targetId);
    postModerationEvent(chatId, {
      event: role === 'admin' ? 'promote' : 'demote',
      by: req.user.id, byName: actor?.display_name || '',
      user: targetId, userName: target?.display_name || ''
    });
    for (const uidv of DB.memberIdsOf(chatId)) io.to(`u:${uidv}`).emit('chats:refresh');
    io.to(`c:${chatId}`).emit('members:changed', { chatId });
    ok(res, out);
  } catch (e) { fail(res, e); }
});

/* Исключить из группы: только владелец */
app.post('/api/chats/:id/members/:userId/kick', auth, writeLimiter, (req, res) => {
  try {
    const chatId = req.params.id, targetId = req.params.userId;
    const target = DB.getUser(targetId), actor = DB.getUser(req.user.id);
    DB.kickMember(chatId, req.user.id, targetId);
    postModerationEvent(chatId, {
      event: 'kick', by: req.user.id, byName: actor?.display_name || '',
      user: targetId, userName: target?.display_name || ''
    });
    /* Исключённый должен сразу потерять чат из списка */
    io.to(`u:${targetId}`).emit('chat:deleted', { chatId });
    io.to(`u:${targetId}`).emit('chats:refresh');
    for (const uidv of DB.memberIdsOf(chatId)) io.to(`u:${uidv}`).emit('chats:refresh');
    io.to(`c:${chatId}`).emit('members:changed', { chatId });
    ok(res, { ok: true });
  } catch (e) { fail(res, e); }
});

/* Тайм-аут: владелец и администратор */
app.post('/api/chats/:id/members/:userId/mute', auth, writeLimiter, (req, res) => {
  try {
    const chatId = req.params.id, targetId = req.params.userId;
    const { seconds } = req.body || {};
    const out = DB.muteMember(chatId, req.user.id, targetId, seconds);
    const actor = DB.getUser(req.user.id), target = DB.getUser(targetId);
    postModerationEvent(chatId, {
      event: 'mute', by: req.user.id, byName: actor?.display_name || '',
      user: targetId, userName: target?.display_name || '',
      seconds: out.seconds, until: out.muted_until
    });
    io.to(`c:${chatId}`).emit('members:changed', { chatId });
    io.to(`u:${targetId}`).emit('chats:refresh');
    ok(res, out);
  } catch (e) { fail(res, e); }
});

/* Снять тайм-аут досрочно */
app.post('/api/chats/:id/members/:userId/unmute', auth, writeLimiter, (req, res) => {
  try {
    const chatId = req.params.id, targetId = req.params.userId;
    DB.unmuteMember(chatId, req.user.id, targetId);
    const actor = DB.getUser(req.user.id), target = DB.getUser(targetId);
    postModerationEvent(chatId, {
      event: 'unmute', by: req.user.id, byName: actor?.display_name || '',
      user: targetId, userName: target?.display_name || ''
    });
    io.to(`c:${chatId}`).emit('members:changed', { chatId });
    io.to(`u:${targetId}`).emit('chats:refresh');
    ok(res, { ok: true });
  } catch (e) { fail(res, e); }
});

/* --- Настройки канала и группы: только владелец --- */
app.patch('/api/chats/:id', auth, writeLimiter, (req, res) => {
  try {
    const chat = DB.updateChat(req.params.id, req.user.id, req.body || {});
    /* Шлём каждому участнику лично: комната `c:` собирает только тех,
       у кого чат сейчас открыт, остальные бы не увидели новое имя и иконку. */
    for (const uidv of DB.memberIdsOf(chat.id)) {
      io.to(`u:${uidv}`).emit('chat:updated', { chat });
      io.to(`u:${uidv}`).emit('chats:refresh');
    }
    ok(res, { chat });
  } catch (e) { fail(res, e); }
});

/* Доступные варианты оформления */
app.get('/api/styles', auth, (_req, res) => ok(res, { styles: DB.CHANNEL_STYLES }));

/* --- Ссылка-приглашение --- */
app.get('/api/chats/:id/invite', auth, (req, res) => {
  try {
    const chat = DB.getChat(req.params.id);
    if (!chat) throw new DB.DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
    if (!DB.isMember(chat.id, req.user.id)) throw new DB.DbError('FORBIDDEN', 'Нет доступа.', 403);
    /* Публичной ссылкой может делиться любой участник, кодом приватного — только владелец */
    if (chat.is_public && chat.username) return ok(res, { code: null, link: inviteLink(chat, null) });
    const code = DB.inviteCodeOf(chat.id, req.user.id);
    ok(res, { code, link: inviteLink(chat, code) });
  } catch (e) { fail(res, e); }
});

app.post('/api/chats/:id/invite/reset', auth, writeLimiter, (req, res) => {
  try {
    const code = DB.resetInvite(req.params.id, req.user.id);
    const chat = DB.getChat(req.params.id);
    ok(res, { code, link: inviteLink(chat, code) });
  } catch (e) { fail(res, e); }
});

/* Открытие ссылки: и @username, и код приглашения */
app.get('/api/resolve', auth, searchLimiter, (req, res) => {
  const raw = String(req.query.q || '').trim();
  const code = raw.replace(/^.*\/\+/, '').replace(/^\+/, '');
  const uname = raw.replace(/^.*\//, '').replace(/^@/, '');

  let chat = raw.includes('+') ? DB.chatByInvite(code) : null;
  if (!chat && uname) {
    const byName = DB.globalSearch(uname, req.user.id);
    chat = byName.chats.find(c => (c.username || '').toLowerCase() === uname.toLowerCase()) || null;
    if (!chat) {
      const u = DB.getUserByUsername(uname);
      if (u) return ok(res, { kind: 'user', user: DB.publicUser(u) });
    }
  }
  if (!chat) return fail(res, new DB.DbError('NOT_FOUND', 'Ссылка не найдена или устарела.', 404));
  ok(res, { kind: 'chat', chat, joined: DB.isMember(chat.id, req.user.id) });
});

/* Удаление канала или группы — чат исчезает у всех участников сразу */
app.delete('/api/chats/:id', auth, writeLimiter, (req, res) => {
  try {
    const info = DB.deleteChat(req.params.id, req.user.id);
    for (const uidv of info.members) {
      io.to(`u:${uidv}`).emit('chat:deleted', { id: info.id, type: info.type });
      io.to(`u:${uidv}`).emit('chats:refresh');
    }
    io.to(`c:${info.id}`).emit('chat:deleted', { id: info.id, type: info.type });
    ok(res, { id: info.id });
  } catch (e) { fail(res, e); }
});

/* --- Реакции --- */
app.post('/api/messages/:id/react', auth, writeLimiter, (req, res) => {
  try {
    const msg = DB.getMessage(req.params.id);
    if (!msg) throw new DB.DbError('MESSAGE_NOT_FOUND', 'Сообщение не найдено.', 404);
    if (!DB.isMember(msg.chat_id, req.user.id)) {
      throw new DB.DbError('FORBIDDEN', 'Вы не участник этого чата.', 403);
    }
    const list = DB.toggleReaction(req.params.id, req.user.id, String(req.body?.emoji || ''));
    io.to(`c:${msg.chat_id}`).emit('message:reactions', { id: msg.id, reactions: list });
    ok(res, { reactions: list });
  } catch (e) { fail(res, e); }
});

/* --- Закреплённые сообщения --- */
/* Закреп общий для чата: событие уходит всем участникам, включая тех, кто
   сейчас не открыл этот чат, — иначе панель закрепа у них отстанет. */
app.get('/api/chats/:id/pinned', auth, (req, res) => {
  try { ok(res, DB.listPinned(req.params.id, req.user.id)); }
  catch (e) { fail(res, e); }
});

app.post('/api/messages/:id/pin', auth, writeLimiter, (req, res) => {
  try {
    if (DB.silencedLeft(req.user.id)) {
      return res.status(403).json({ ok: false, error: 'SILENCED', message: 'Вам временно запрещены действия.' });
    }
    const out = DB.pinMessage(req.params.id, req.user.id);
    emitToChat(out.chatId, 'message:pinned', {
      chatId: out.chatId, msgId: out.msgId, unpinned: out.unpinned,
      single: out.single, count: out.count, by: req.user.id
    });
    emitToChat(out.chatId, 'chats:refresh');
    ok(res, out);
  } catch (e) { fail(res, e); }
});

app.post('/api/messages/:id/unpin', auth, writeLimiter, (req, res) => {
  try {
    const out = DB.unpinMessage(req.params.id, req.user.id);
    emitToChat(out.chatId, 'message:unpinned', {
      chatId: out.chatId, msgIds: [out.msgId], count: out.count, by: req.user.id
    });
    emitToChat(out.chatId, 'chats:refresh');
    ok(res, out);
  } catch (e) { fail(res, e); }
});

app.post('/api/chats/:id/unpin-all', auth, writeLimiter, (req, res) => {
  try {
    const out = DB.unpinAll(req.params.id, req.user.id);
    emitToChat(out.chatId, 'message:unpinned', {
      chatId: out.chatId, msgIds: out.unpinned, count: 0, by: req.user.id
    });
    emitToChat(out.chatId, 'chats:refresh');
    ok(res, out);
  } catch (e) { fail(res, e); }
});

/* --- Котокоин-реакция на пост канала --- */
/* Подписчик отправляет автору поста от 1 до 10 000 Kotocoin СО СЧЁТА
   АККАУНТА. Деньги идут на счёт канала, забрать их может только владелец
   через «Монетизацию». */
app.post('/api/messages/:id/coin-react', auth, writeLimiter, (req, res) => {
  try {
    if (DB.silencedLeft(req.user.id)) {
      return res.status(403).json({ ok: false, error: 'SILENCED', message: 'Вам временно запрещены действия.' });
    }
    const out = DB.sendCoinReaction(req.params.id, req.user.id, req.body?.amount);
    /* Пост обновляется у всех, кто открыл канал */
    io.to(`c:${out.chatId}`).emit('message:coins', {
      id: out.msgId, chatId: out.chatId, summary: { total: out.summary.total, count: out.summary.count }
    });
    /* Счёт отправителя изменился — обновим во всех его окнах */
    io.to(`u:${req.user.id}`).emit('coins:changed', { coins: out.coins });
    /* Опыт рейтинга за поддержку поста */
    if (out.rating) io.to(`u:${req.user.id}`).emit('rating:changed', out.rating);
    /* Владелец канала видит поступление сразу */
    if (out.owner_id) {
      io.to(`u:${out.owner_id}`).emit('channel:income', {
        chatId: out.chatId, msgId: out.msgId, amount: out.amount,
        channel: out.channel_title, from: out.from
      });
    }
    ok(res, out);
  } catch (e) { fail(res, e); }
});

/* Просмотры могли пробить веху рейтинга у владельца канала — освежаем
   его значок во всех открытых окнах. Состояние отдаём как есть: лишний
   вызов дешевле, чем протаскивать признак начисления через всю цепочку. */
function pushViewsRating(chatId) {
  try {
    const chat = DB.getChat(chatId);
    if (!chat || chat.type !== 'channel' || !chat.owner_id) return;
    const state = DB.ratingStateOf(chat.owner_id);
    if (state) io.to(`u:${chat.owner_id}`).emit('rating:changed', state);
  } catch (_) { /* значок обновится при следующей загрузке профиля */ }
}

/* --- Рейтинг --- */
/* Свой рейтинг с историей начислений и правилами. Значок чужого человека
   приходит вместе с его профилем, отдельный запрос для этого не нужен. */
app.get('/api/rating', auth, (req, res) => {
  try { ok(res, { rating: DB.ratingOf(req.user.id) }); }
  catch (e) { fail(res, e); }
});

/* Рейтинг другого пользователя — чтобы окно показывало ЕГО уровень, а не свой */
app.get('/api/users/:id/rating', auth, (req, res) => {
  try { ok(res, { rating: DB.ratingOf(req.params.id) }); }
  catch (e) { fail(res, e); }
});

/* --- Монетизация канала: только владелец --- */
app.get('/api/channels/:id/stats', auth, (req, res) => {
  try { ok(res, { stats: DB.channelStats(req.params.id, req.user.id, req.query?.days) }); }
  catch (e) { fail(res, e); }
});

app.post('/api/channels/:id/withdraw', auth, writeLimiter, (req, res) => {
  try {
    const out = DB.channelWithdraw(req.params.id, req.user.id, req.body?.amount);
    io.to(`u:${req.user.id}`).emit('coins:changed', { coins: out.coins });
    ok(res, out);
  } catch (e) { fail(res, e); }
});

/* --- Просмотры: один пользователь = один просмотр за 24 часа --- */
app.post('/api/chats/:id/views', auth, (req, res) => {
  try {
    if (!DB.isMember(req.params.id, req.user.id)) {
      throw new DB.DbError('FORBIDDEN', 'Вы не участник этого чата.', 403);
    }
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 200) : [];
    const updated = DB.registerViews(req.params.id, req.user.id, ids);
    if (updated.length) {
      io.to(`c:${req.params.id}`).emit('message:views', { updated });
      pushViewsRating(req.params.id);
    }
    ok(res, { updated });
  } catch (e) { fail(res, e); }
});

app.post('/api/chats/:id/leave', auth, writeLimiter, (req, res) => {
  try {
    const chat = DB.getChat(req.params.id);
    if (!chat) throw new DB.DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
    /* Владелец не может выйти из своего же канала — только удалить его */
    if (chat.owner_id === req.user.id && ['channel', 'group'].includes(chat.type)) {
      throw new DB.DbError('OWNER_CANNOT_LEAVE',
        chat.type === 'channel'
          ? 'Вы владелец канала. Его можно только удалить.'
          : 'Вы владелец группы. Её можно только удалить.', 409);
    }
    DB.removeMember(chat.id, req.user.id);
    io.to(`u:${req.user.id}`).emit('chats:refresh');
    for (const uidv of DB.memberIdsOf(chat.id)) io.to(`u:${uidv}`).emit('chats:refresh');
    ok(res, {});
  } catch (e) { fail(res, e); }
});

/* --- Опросы --- */
app.post('/api/chats/:id/polls', auth, writeLimiter, (req, res) => {
  try {
    const chat = DB.getChat(req.params.id);
    if (!chat || !['group', 'channel'].includes(chat.type)) {
      throw new DB.DbError('POLL_NOT_ALLOWED', 'Опросы доступны только в группах и каналах.', 409);
    }
    if (!DB.isMember(chat.id, req.user.id)) throw new DB.DbError('FORBIDDEN', 'Нет доступа.', 403);
    /* В канале опрос создаёт только владелец или администратор */
    if (chat.type === 'channel' && !['owner', 'admin'].includes(DB.getRole(chat.id, req.user.id))) {
      throw new DB.DbError('POLL_FORBIDDEN', 'Создавать опросы в канале могут только администраторы.', 403);
    }
    const msg = DB.createPoll({ ...req.body, chatId: chat.id, senderId: req.user.id });
    emitToChat(chat.id, 'message:new', msg);
    ok(res, { message: msg });
  } catch (e) { fail(res, e); }
});

app.post('/api/polls/:id/vote', auth, writeLimiter, (req, res) => {
  try {
    const poll = DB.votePoll({ pollId: req.params.id, optionId: req.body.optionId, userId: req.user.id });
    io.to(`c:${poll.chat_id}`).emit('poll:update', poll);
    ok(res, { poll });
  } catch (e) { fail(res, e); }
});

/* --- Розыгрыши канала --- */

/* Текущее состояние: активный розыгрыш, срочная плата за второй, лимиты */
app.get('/api/chats/:id/giveaway', auth, (req, res) => {
  try {
    const chat = DB.getChat(req.params.id);
    if (!chat || chat.type !== 'channel') {
      return fail(res, new DB.DbError('CHAT_NOT_FOUND', 'Канал не найден.', 404));
    }
    const active = DB.activeGiveaway(chat.id);
    ok(res, {
      active: active ? DB.giveawayView(active.id, req.user.id) : null,
      rush_cost: DB.GIVEAWAY_RUSH_COST,
      limits: {
        gift: [DB.GIVEAWAY_GIFT_MIN, DB.GIVEAWAY_GIFT_MAX],
        coins: [DB.GIVEAWAY_COINS_MIN, DB.GIVEAWAY_COINS_MAX],
        winners: [DB.GIVEAWAY_WINNERS_MIN, DB.GIVEAWAY_WINNERS_MAX],
        subscribe_max: DB.GIVEAWAY_SUBSCRIBE_MAX
      }
    });
  } catch (e) { fail(res, e); }
});

app.post('/api/chats/:id/giveaways', auth, writeLimiter, (req, res) => {
  try {
    const chat = DB.getChat(req.params.id);
    if (!chat || chat.type !== 'channel') {
      return fail(res, new DB.DbError('CHAT_NOT_FOUND', 'Канал не найден.', 404));
    }
    if (String(chat.owner_id) !== String(req.user.id)) {
      return fail(res, new DB.DbError('FORBIDDEN', 'Розыгрыш может создать только владелец канала.', 403));
    }
    /* Второй розыгрыш, пока идёт первый: платим 100 Kotocoin за срочность */
    const rush = req.body?.rush === true;
    let allowActive = false;
    if (DB.activeGiveaway(chat.id) && rush) {
      const owner = DB.getUser(req.user.id);
      if ((Number(owner.coins) || 0) < DB.GIVEAWAY_RUSH_COST) {
        return fail(res, new DB.DbError('NOT_ENOUGH_COINS', `Для срочного запуска нужно ${DB.GIVEAWAY_RUSH_COST} Kotocoin.`, 409));
      }
      owner.coins = (Number(owner.coins) || 0) - DB.GIVEAWAY_RUSH_COST;
      DB.saveNow();
      allowActive = true;
    }
    const out = DB.createGiveaway({ ...req.body, ownerId: req.user.id, chatId: chat.id, allowActive });
    emitToChat(chat.id, 'message:new', { ...out.message, giveaway: out.giveaway });
    emitToChat(chat.id, 'chats:refresh');
    ok(res, { giveaway: out.giveaway, message: out.message });
  } catch (e) { fail(res, e); }
});

app.post('/api/giveaways/:id/enter', auth, writeLimiter, (req, res) => {
  try {
    const g = DB.enterGiveaway(req.user.id, req.params.id);
    emitToChat(g.chat_id, 'giveaway:update', { giveaway: g });
    ok(res, { giveaway: g });
  } catch (e) { fail(res, e); }
});

app.get('/api/giveaways/:id', auth, (req, res) => {
  try {
    ok(res, { giveaway: DB.giveawayView(req.params.id, req.user.id) });
  } catch (e) { fail(res, e); }
});

/* --- Загрузка медиа (<= 50 МБ) --- */
app.post('/api/upload', auth, uploadLimiter, (req, res) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const map = {
        LIMIT_FILE_SIZE: { s: 413, m: 'Файл превышает лимит 1 ГБ.' },
        UNSUPPORTED_MEDIA_TYPE: { s: 415, m: 'Неподдерживаемый тип файла.' },
        LIMIT_FILE_COUNT: { s: 400, m: 'Можно загрузить только один файл за раз.' }
      };
      const info = map[err.code || err.message] || { s: 400, m: 'Ошибка загрузки.' };
      return res.status(info.s).json({ ok: false, error: err.code || err.message, message: info.m });
    }
    if (!req.file) return res.status(400).json({ ok: false, error: 'NO_FILE', message: 'Файл не передан.' });
    /* Точный лимит по подписке: без Premium — 50 МБ, с Premium — 1 ГБ.
       Файл уже записан на диск, поэтому при превышении удаляем его. */
    const limit = uploadLimitFor(req.user);
    if (req.file.size > limit) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
      return res.status(413).json({
        ok: false, error: 'LIMIT_FILE_SIZE',
        message: DB.premiumActive(req.user)
          ? 'Файл превышает лимит 1 ГБ.'
          : 'Файл превышает лимит 50 МБ. С Kotogram Premium можно загружать до 1 ГБ.'
      });
    }
    /* Имя отдаём человеческое, а тип уточняем по расширению: браузеры
       нередко присылают octet-stream, из-за чего mp3 уезжал в «файл». */
    const name = fixName(req.file.originalname);
    const ext = path.extname(name).toLowerCase();
    let mime = req.file.mimetype;
    if ((!mime || mime === 'application/octet-stream') && EXT_MIME[ext]) mime = EXT_MIME[ext];
    ok(res, {
      url: `/uploads/${req.file.filename}`,
      name,
      size: req.file.size,
      mime,
      kind: kindOfMime(mime, ext)
    });
  });
});

/* ------------------------------------------------------------------ */
/*  БЫСТРАЯ ЗАГРУЗКА (Premium): параллельная загрузка чанками          */
/*  Большой файл режется на куски по 4 МБ и летит несколькими          */
/*  запросами одновременно — так 100 МБ и больше уходят разом, а не    */
/*  одним длинным запросом, который «застревает» на килобайтах.        */
/* ------------------------------------------------------------------ */
const CHUNK_SIZE = 4 * 1024 * 1024;          // 4 МБ на кусок
const CHUNK_SESSION_TTL = 15 * 60 * 1000;    // 15 минут на всю загрузку
const CHUNK_DIR = path.join(UPLOAD_DIR, '.chunks');
if (!fs.existsSync(CHUNK_DIR)) fs.mkdirSync(CHUNK_DIR, { recursive: true });

/* Незавершённые загрузки: id -> { userId, name, mime, totalChunks, got:Set, size, createdAt } */
const chunkSessions = new Map();

/* Мультер для одного куска: лимит ровно на один чанк */
const chunkStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, CHUNK_DIR),
  filename: (_req, _file, cb) => cb(null, `${Date.now()}_${crypto.randomBytes(6).toString('hex')}.part`)
});
const chunkUpload = multer({
  storage: chunkStorage,
  limits: { fileSize: CHUNK_SIZE + 1024, files: 1, fields: 8 }
});

/* Создать сессию быстрой загрузки. Возвращает id и параметры чанков. */
app.post('/api/upload/init', auth, uploadLimiter, (req, res) => {
  try {
    /* Быстрая загрузка — привилегия Premium */
    if (!DB.premiumActive(req.user)) {
      return res.status(403).json({
        ok: false, error: 'PREMIUM_ONLY', message: 'Быстрая загрузка доступна с Kotogram Premium.' });
    }
    const name = fixName(req.body?.name);
    const size = Math.max(0, Math.floor(Number(req.body?.size) || 0));
    const mime = String(req.body?.mime || '').toLowerCase();
    if (!name || size <= 0) {
      return res.status(400).json({ ok: false, error: 'BAD_UPLOAD', message: 'Неверные данные файла.' });
    }
    const limit = uploadLimitFor(req.user);
    if (size > limit) {
      return res.status(413).json({ ok: false, error: 'LIMIT_FILE_SIZE', message: 'Файл превышает лимит 1 ГБ.' });
    }
    if (mime && !ALLOWED_MIME.has(mime)) {
      return res.status(415).json({ ok: false, error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Неподдерживаемый тип файла.' });
    }
    const totalChunks = Math.max(1, Math.ceil(size / CHUNK_SIZE));
    const id = crypto.randomBytes(12).toString('hex');
    chunkSessions.set(id, {
      id, userId: req.user.id, name, mime, size, totalChunks,
      got: new Set(), createdAt: Date.now()
    });
    ok(res, { uploadId: id, chunkSize: CHUNK_SIZE, totalChunks });
  } catch (e) { fail(res, e); }
});

/* Принять один кусок. */
app.post('/api/upload/chunk', auth, (req, res) => {
  chunkUpload.single('chunk')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ ok: false, error: 'CHUNK_ERR', message: 'Не удалось принять часть файла.' });
    }
    const uploadId = String(req.body?.uploadId || '');
    const index = Math.floor(Number(req.body?.index));
    const session = chunkSessions.get(uploadId);
    if (!session || session.userId !== req.user.id) {
      try { if (req.file) fs.unlinkSync(req.file.path); } catch (_) {}
      return res.status(404).json({ ok: false, error: 'UPLOAD_NOT_FOUND', message: 'Сессия загрузки не найдена.' });
    }
    if (!Number.isInteger(index) || index < 0 || index >= session.totalChunks) {
      try { if (req.file) fs.unlinkSync(req.file.path); } catch (_) {}
      return res.status(400).json({ ok: false, error: 'CHUNK_INDEX', message: 'Неверный номер части.' });
    }
    /* Кусок переезжает на своё место: `${uploadId}.${index}` */
    const slot = path.join(CHUNK_DIR, `${uploadId}.${index}`);
    try { fs.renameSync(req.file.path, slot); } catch (_) {
      try { if (req.file) fs.unlinkSync(req.file.path); } catch (_) {}
      return res.status(500).json({ ok: false, error: 'CHUNK_ERR', message: 'Не удалось сохранить часть.' });
    }
    session.got.add(index);
    ok(res, { received: session.got.size, total: session.totalChunks });
  });
});

/* Собрать все куски в итоговый файл. */
app.post('/api/upload/finalize', auth, writeLimiter, (req, res) => {
  try {
    const uploadId = String(req.body?.uploadId || '');
    const session = chunkSessions.get(uploadId);
    if (!session || session.userId !== req.user.id) {
      return res.status(404).json({ ok: false, error: 'UPLOAD_NOT_FOUND', message: 'Сессия загрузки не найдена.' });
    }
    /* Все ли части на месте */
    for (let i = 0; i < session.totalChunks; i++) {
      if (!session.got.has(i)) {
        return res.status(400).json({ ok: false, error: 'CHUNKS_MISSING', message: 'Часть файла не была загружена.' });
      }
    }

    /* Имя на диске: латинизированное, настоящее — в ответе */
    const safe = path.basename(session.name).replace(/[^\w.\-]+/g, '_').slice(-80);
    const finalName = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}_${safe || 'file'}`;
    const dest = path.join(UPLOAD_DIR, finalName);

    /* Сливаем куски по порядку потоком */
    const out = fs.createWriteStream(dest);
    for (let i = 0; i < session.totalChunks; i++) {
      const slot = path.join(CHUNK_DIR, `${uploadId}.${i}`);
      const data = fs.readFileSync(slot);
      out.write(data);
      fs.unlinkSync(slot);
    }
    out.end();

    const ext = path.extname(session.name).toLowerCase();
    let mime = session.mime;
    if ((!mime || mime === 'application/octet-stream') && EXT_MIME[ext]) mime = EXT_MIME[ext];

    chunkSessions.delete(uploadId);
    ok(res, {
      url: `/uploads/${finalName}`,
      name: session.name,
      size: session.size,
      mime,
      kind: kindOfMime(mime, ext)
    });
  } catch (e) { fail(res, e); }
});

/* Уборка брошенных сессий: не даём копиться битым кускам на диске */
setInterval(() => {
  const cutoff = Date.now() - CHUNK_SESSION_TTL;
  for (const [id, s] of chunkSessions) {
    if (s.createdAt > cutoff) continue;
    chunkSessions.delete(id);
    try {
      const files = fs.readdirSync(CHUNK_DIR);
      for (const f of files) if (f.startsWith(id + '.')) fs.unlinkSync(path.join(CHUNK_DIR, f));
    } catch (_) {}
  }
}, 60 * 1000).unref?.();

/* --- Ключи E2E --- */
app.get('/api/users/:id/key', auth, (req, res) => {
  const u = DB.getUser(req.params.id);
  if (!u) return res.status(404).json({ ok: false, error: 'USER_NOT_FOUND', message: 'Пользователь не найден.' });
  ok(res, { userId: u.id, publicKey: u.public_key });
});

/* --- Контакты --- */
app.get('/api/users', auth, (req, res) => ok(res, { users: DB.listUsers(req.user.id) }));

/* --- Уведомления --- */
app.post('/api/chats/:id/mute', auth, writeLimiter, (req, res) => {
  try { ok(res, DB.setMuted(req.params.id, req.user.id, !!req.body.muted)); }
  catch (e) { fail(res, e); }
});

/* --- Звонки --- */
app.get('/api/calls', auth, (req, res) => ok(res, { calls: DB.listCalls(req.user.id) }));

/* --- Контакты --- */
app.get('/api/contacts', auth, (req, res) => ok(res, { users: DB.listContacts(req.user.id) }));

/* --- Дни рождения --- */
/* Именинники только среди контактов — чужих поздравлять нельзя */
app.get('/api/birthdays', auth, (req, res) => ok(res, { users: DB.birthdaysToday(req.user.id) }));

/* Поздравление: одно на человека в год, отправляется от имени пользователя */
app.post('/api/birthdays/:id/greet', auth, writeLimiter, (req, res) => {
  try {
    const peerId = String(req.params.id || '');
    const peer = DB.getUser(peerId);
    if (!peer) throw new DB.DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
    if (peerId === req.user.id) throw new DB.DbError('SELF_GREET', 'Себя поздравлять не нужно.', 400);
    if (!DB.isContact(req.user.id, peerId)) {
      throw new DB.DbError('NOT_CONTACT', 'Поздравить можно только человека из контактов.', 403);
    }
    if (!DB.isBirthdayToday(peer.birthday)) {
      throw new DB.DbError('NOT_BIRTHDAY', 'Сегодня у этого человека не день рождения.', 409);
    }
    if (DB.isBlockedEither(req.user.id, peerId)) {
      throw new DB.DbError('BLOCKED', 'Переписка недоступна.', 403);
    }

    const chatId = DB.getOrCreatePrivateChat(req.user.id, peerId);
    const already = DB.wasGreeted(req.user.id, peerId);
    if (already) return ok(res, { chatId, sent: false, alreadyGreeted: true });

    DB.markGreeted(req.user.id, peerId);
    /* Текст открытый: поздравление шифровать незачем, оно и так публичное по смыслу */
    const msg = DB.insertMessage({
      chatId, senderId: req.user.id, kind: 'text', body: 'С днём рождения! 🎉'
    });
    emitToChat(chatId, 'message:new', msg);
    for (const uidv of DB.memberIdsOf(chatId)) io.to(`u:${uidv}`).emit('chats:refresh');
    ok(res, { chatId, sent: true, message: msg });
  } catch (e) { fail(res, e); }
});

app.post('/api/contacts', auth, writeLimiter, (req, res) => {
  try {
    DB.addContact(req.user.id, String(req.body?.userId || ''));
    ok(res, { users: DB.listContacts(req.user.id) });
  } catch (e) { fail(res, e); }
});

app.delete('/api/contacts/:id', auth, writeLimiter, (req, res) => {
  try {
    DB.removeContact(req.user.id, req.params.id);
    ok(res, { users: DB.listContacts(req.user.id) });
  } catch (e) { fail(res, e); }
});

/* --- Просмотр чужого профиля (только чтение) --- */
app.get('/api/users/:id/profile', auth, (req, res) => {
  try { ok(res, { profile: DB.userProfile(req.user.id, req.params.id) }); }
  catch (e) { fail(res, e); }
});

/* --- Запросы контактов (когда включено «только контакты») --- */
app.get('/api/contact-requests', auth, (req, res) => {
  ok(res, { requests: DB.listContactRequests(req.user.id) });
});

app.post('/api/contact-requests/:id/accept', auth, writeLimiter, (req, res) => {
  try {
    const r = DB.acceptContactRequest(req.user.id, req.params.id);
    /* Тому, чей запрос приняли, обновляем контакты */
    try { io.to(`u:${r.from}`).emit('contacts:changed', {}); } catch (_) {}
    ok(res, { requests: DB.listContactRequests(req.user.id) });
  } catch (e) { fail(res, e); }
});

app.post('/api/contact-requests/:id/decline', auth, writeLimiter, (req, res) => {
  try {
    DB.declineContactRequest(req.user.id, req.params.id);
    ok(res, { requests: DB.listContactRequests(req.user.id) });
  } catch (e) { fail(res, e); }
});

/* --- Блокировки --- */
app.get('/api/blocked', auth, (req, res) => ok(res, { users: DB.listBlocked(req.user.id) }));

app.post('/api/users/:id/block', auth, writeLimiter, (req, res) => {
  try {
    const on = req.body?.blocked !== false;
    on ? DB.blockUser(req.user.id, req.params.id) : DB.unblockUser(req.user.id, req.params.id);
    ok(res, { blocked: on });
  } catch (e) { fail(res, e); }
});

/* Остановить бота: он исчезает из списка чатов, перестаёт отвечать.
   Чтобы снова общаться — найти его через поиск. */
app.post('/api/bots/:id/stop', auth, writeLimiter, (req, res) => {
  try {
    const bot = DB.getUser(req.params.id);
    if (!bot || bot.is_bot !== 1) {
      return fail(res, new DB.DbError('NOT_A_BOT', 'Это не бот.', 400));
    }
    let chatId = null;
    for (const c of DB.listChats(req.user.id)) {
      if (c.type === 'private' && c.peer_id === bot.id) { chatId = c.id; break; }
    }
    if (chatId) {
      DB.removeMember(chatId, req.user.id);
      io.to(`u:${req.user.id}`).emit('chat:deleted', { chatId, type: 'private' });
      io.to(`u:${req.user.id}`).emit('chats:refresh');
    }
    ok(res, { stopped: true, chatId });
  } catch (e) { fail(res, e); }
});

/* ==================================================================== */
/*  KOTOCLICKER: ЛОГИКА БОТА                                            */
/*  Бот отвечает на сервере, а не в браузере: иначе его реплики можно   */
/*  было бы подделать, а баланс — нарисовать.                           */
/* ==================================================================== */

/** Аватар бота: лежит рядом с приложением, читается один раз при старте. */
function botAvatarDataUrl() {
  try {
    const f = path.join(__dirname, 'assets', 'kotoclicker-avatar.txt');
    if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  } catch (_) {}
  return null;
}

const BOT = DB.ensureBot(botAvatarDataUrl());
console.log(`[bot] KotoCLICKER готов: @${BOT.username}`);

/* ------------------------------------------------------------------ */
/*  KOTO ASSISTANT — бот-нейросеть                                     */
/* ------------------------------------------------------------------ */
const assistant = require('./assistant');

/** Аватар нейросети: ромб цвета галактики + мордашка кота с ушками и блёстками. */
function assistantAvatarDataUrl() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
    <defs>
      <linearGradient id="gal" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#2E0A4E"/><stop offset="30%" stop-color="#7B3FE4"/>
        <stop offset="60%" stop-color="#B14DFF"/><stop offset="100%" stop-color="#12042B"/>
      </linearGradient>
      <radialGradient id="glow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity=".9"/><stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <polygon points="60,6 114,60 60,114 6,60" fill="url(#gal)" stroke="#C9A6FF" stroke-width="3"/>
    <!-- ушки -->
    <polygon points="34,44 42,14 56,38" fill="url(#gal)" stroke="#C9A6FF" stroke-width="2"/>
    <polygon points="86,44 78,14 64,38" fill="url(#gal)" stroke="#C9A6FF" stroke-width="2"/>
    <!-- мордашка -->
    <circle cx="45" cy="62" r="6" fill="#0A1B33"/>
    <circle cx="75" cy="62" r="6" fill="#0A1B33"/>
    <circle cx="47" cy="60" r="2.2" fill="#fff"/>
    <circle cx="77" cy="60" r="2.2" fill="#fff"/>
    <path d="M57 72 L60 76 L63 72 Z" fill="#FF9EC7"/>
    <path d="M60 76 q0 6 -6 6 M60 76 q0 6 6 6" stroke="#C9A6FF" stroke-width="2.5" fill="none" stroke-linecap="round"/>
    <!-- усики -->
    <path d="M36 70 L22 66 M36 76 L22 78 M84 70 L98 66 M84 76 L98 78" stroke="#C9A6FF" stroke-width="2" stroke-linecap="round"/>
    <!-- блёстки -->
    <g fill="#fff">
      <path d="M14 20 l1.6 4 4 1.6 -4 1.6 -1.6 4 -1.6 -4 -4 -1.6 4 -1.6 Z"/>
      <path d="M104 30 l1.4 3.4 3.4 1.4 -3.4 1.4 -1.4 3.4 -1.4 -3.4 -3.4 -1.4 3.4 -1.4 Z"/>
      <path d="M22 96 l1.3 3.2 3.2 1.3 -3.2 1.3 -1.3 3.2 -1.3 -3.2 -3.2 -1.3 3.2 -1.3 Z"/>
      <path d="M96 96 l1.3 3.2 3.2 1.3 -3.2 1.3 -1.3 3.2 -1.3 -3.2 -3.2 -1.3 3.2 -1.3 Z"/>
    </g>
  </svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

const ASSISTANT = DB.ensureAssistantBot(assistantAvatarDataUrl());
console.log(`[bot] Koto Assistant готов: @${ASSISTANT.username}`);

/** Отправка сообщения от имени нейросети. */
function assistantSay(chatId, body, extra = {}) {
  const msg = DB.insertMessage({
    chatId, senderId: ASSISTANT.id, kind: extra.kind || 'text', body,
    mediaUrl: extra.mediaUrl || null, mediaName: extra.mediaName || null,
    mediaSize: extra.mediaSize || null, mime: extra.mime || null
  });
  emitToChat(chatId, 'message:new', msg);
  emitToChat(chatId, 'chats:refresh');
  return msg;
}

/** Ответ нейросети. Показывает «печатает…», думает, потом отвечает. */
function assistantHandle(chatId, userId, textRaw) {
  const text = String(textRaw || '').trim();
  if (!text) return;
  /* Статус «печатает» */
  io.to(`u:${userId}`).emit('typing', { chatId, name: ASSISTANT.display_name, state: true });

  /* Небольшая «задержка мышления» + страховка от зависания (> 5 минут). */
  const guard = setTimeout(() => {
    io.to(`u:${userId}`).emit('typing', { chatId, name: ASSISTANT.display_name, state: false });
    assistantSay(chatId, 'Извините, я слишком долго думал над ответом. Попробуйте задать вопрос ещё раз или переформулируйте его.');
  }, 5 * 60 * 1000);

  const delay = Math.min(1800, 600 + Math.floor(Math.random() * 900));
  setTimeout(() => {
    clearTimeout(guard);
    io.to(`u:${userId}`).emit('typing', { chatId, name: ASSISTANT.display_name, state: false });
    try {
      const res = assistant.answer(text);
      if (res.file) {
        /* Код: отдаём файлом */
        const size = Buffer.byteLength(res.file.content, 'utf8');
        assistantSay(chatId, res.text, {
          kind: 'file',
          mediaUrl: 'data:' + res.file.mime + ';base64,' + Buffer.from(res.file.content, 'utf8').toString('base64'),
          mediaName: res.file.name,
          mediaSize: size,
          mime: res.file.mime
        });
      } else {
        assistantSay(chatId, res.text);
      }
    } catch (e) {
      assistantSay(chatId, 'Произошла ошибка при обработке запроса. Попробуйте ещё раз.');
    }
  }, delay);
}

/** Отправка сообщения от имени бота в чат с человеком. */
function botSay(chatId, body, extra = {}) {
  const msg = DB.insertMessage({
    chatId, senderId: BOT.id, kind: extra.kind || 'text', body,
    /* Кнопки бота — часть сообщения: клиент рисует их по этому полю */
    botButtons: extra.buttons || null
  });
  emitToChat(chatId, 'message:new', msg);
  emitToChat(chatId, 'chats:refresh');
  return msg;
}

const BOT_GREET_BUTTONS = [{ id: 'play', text: 'Играть в кликер', style: 'primary' }];

/** Ответ бота на входящее сообщение человека. */
function botHandle(chatId, userId, textRaw) {
  const text = String(textRaw || '').trim().toLowerCase();
  const u = DB.getUser(userId);
  const name = u?.display_name || 'друг';

  if (text === '/start' || text === 'старт') {
    const g = DB.gameProfile(userId);
    if (!g.started) { g.started = 1; DB.saveNow(); }
    botSay(chatId,
      `Привет, ${name}! Я KotoCLICKER.\n\n`
      + 'Давай сыграем в кликер коинов: жми на золотую котомонету и зарабатывай Kotocoin. '
      + 'Один клик — один коин, потом клик можно прокачать.\n\n'
      + 'Готов? Нажимай кнопку ниже.',
      { buttons: BOT_GREET_BUTTONS });
    return true;
  }

  if (text === '/balance' || text === 'баланс') {
    const st = DB.gameState(userId);
    const acc = DB.coinAccount(userId);
    botSay(chatId,
      `Игровой баланс: ${st.balance} Kotocoin\n`
      + `На счёте аккаунта: ${acc.coins} Kotocoin\n`
      + `Всего заработано: ${st.earned}`,
      { buttons: BOT_GREET_BUTTONS });
    return true;
  }

  if (text === '/help' || text === 'помощь') {
    botSay(chatId,
      'Что я умею:\n'
      + '/start — начать игру\n'
      + '/balance — показать баланс\n'
      + 'Кнопка «Играть в кликер» открывает саму игру: там клик по монете, '
      + 'улучшения и вывод коинов на счёт аккаунта.',
      { buttons: BOT_GREET_BUTTONS });
    return true;
  }

  botSay(chatId,
    'Я понимаю команды /start, /balance и /help. '
    + 'А лучше просто открой кликер и заработай пару монет.',
    { buttons: BOT_GREET_BUTTONS });
  return true;
}

/* ---- API игры. Каждый маршрут требует авторизации. ---- */
const gameLimiter = rateLimit({
  windowMs: 60 * 1000, max: 120,
  standardHeaders: true, legacyHeaders: false,
  message: { ok: false, error: 'TOO_MANY', message: 'Слишком часто. Подождите минуту.' }
});

app.get('/api/game/state', auth, (req, res) => {
  try { ok(res, { state: DB.gameState(req.user.id), bot: { id: BOT.id, username: BOT.username } }); }
  catch (e) { fail(res, e); }
});

app.post('/api/game/click', auth, gameLimiter, (req, res) => {
  try {
    /* Тайм-аут от владельца запрещает и зарабатывать */
    if (DB.silencedLeft(req.user.id)) {
      return res.status(403).json({ ok: false, error: 'SILENCED', message: 'Вам временно запрещены действия.' });
    }
    ok(res, DB.gameClick(req.user.id));
  } catch (e) { fail(res, e); }
});

app.post('/api/game/upgrade', auth, gameLimiter, (req, res) => {
  try { ok(res, DB.gameUpgrade(req.user.id, String(req.body?.kind || ''))); }
  catch (e) { fail(res, e); }
});

app.post('/api/game/withdraw', auth, gameLimiter, (req, res) => {
  try {
    const out = DB.gameWithdraw(req.user.id, req.body?.amount);
    /* Счёт изменился — обновим его во всех открытых окнах этого человека */
    io.to(`u:${req.user.id}`).emit('coins:changed', { coins: out.coins });
    ok(res, out);
  } catch (e) { fail(res, e); }
});

app.get('/api/game/coins', auth, (req, res) => {
  try { ok(res, DB.coinAccount(req.user.id)); }
  catch (e) { fail(res, e); }
});

/* Починка автокликера: 5000 котокоинов игровой валютой */
app.post('/api/game/auto-repair', auth, gameLimiter, (req, res) => {
  try { ok(res, DB.gameRepairAuto(req.user.id)); }
  catch (e) { fail(res, e); }
});

/* ---- Категория ограниченных подарков ---- */
app.get('/api/game/limited', auth, (req, res) => {
  try { ok(res, { shop: DB.limitedShopState(req.user.id) }); }
  catch (e) { fail(res, e); }
});

app.post('/api/game/limited/pass', auth, gameLimiter, (req, res) => {
  try {
    const out = DB.unlockLimitedPass(req.user.id);
    io.to(`u:${req.user.id}`).emit('coins:changed', { coins: out.coins });
    ok(res, out);
  } catch (e) { fail(res, e); }
});

app.post('/api/game/limited/buy', auth, gameLimiter, (req, res) => {
  try { ok(res, DB.buyLimitedGift(req.user.id)); }
  catch (e) { fail(res, e); }
});

/* ---- Кейсы и подарки ---- */
app.get('/api/game/cases', auth, (req, res) => {
  try { ok(res, { cases: DB.caseList() }); }
  catch (e) { fail(res, e); }
});

app.post('/api/game/case/open', auth, gameLimiter, (req, res) => {
  try {
    if (DB.silencedLeft(req.user.id)) {
      return res.status(403).json({ ok: false, error: 'SILENCED', message: 'Вам временно запрещены действия.' });
    }
    ok(res, DB.openCase(req.user.id, String(req.body?.caseId || '')));
  } catch (e) { fail(res, e); }
});

app.get('/api/game/gifts', auth, (req, res) => {
  try { ok(res, DB.listGifts(req.user.id)); }
  catch (e) { fail(res, e); }
});

/* Чужие подарки: показываем по кнопке в профиле. Только просмотр. */
app.get('/api/users/:id/gifts', auth, (req, res) => {
  try {
    if (DB.isBanned(req.params.id)) return ok(res, { total: 0, list: [] });
    const data = DB.listGifts(req.params.id);
    const self = String(req.params.id) === String(req.user.id);
    /* Чужому не показываем, из какого кейса упало и когда — только состав.
       Стоимость подарков — сведения личные: сколько за них дадут, человек
       смотрит лишь у себя. Поэтому чужому режем и общую сумму, и цены
       по каждой строке — не только в разметке, но и в самих данных. */
    if (self) return ok(res, { total: data.total, value: data.value, list: data.list });
    ok(res, {
      total: data.total,
      list: data.list.map(({ items, sell, price, ...row }) => row)
    });
  } catch (e) { fail(res, e); }
});

/* Витрина подарков: что можно купить и подарить */
app.get('/api/gifts/catalog', auth, (req, res) => {
  try { ok(res, { gifts: DB.giftCatalog(), noteMax: DB.GIFT_NOTE_MAX }); }
  catch (e) { fail(res, e); }
});

/* Кому дарить: контакты плюс поиск строго по юзернейму */
app.get('/api/gifts/recipients', auth, searchLimiter, (req, res) => {
  try {
    const q = String(req.query.q || '').trim().replace(/^@/, '').toLowerCase();
    const contacts = DB.listContacts(req.user.id)
      .filter(u => !q || u.username.toLowerCase().includes(q) || u.display_name.toLowerCase().includes(q))
      .map(u => ({
        id: u.id, username: u.username, display_name: u.display_name,
        avatar: u.avatar, avatar_color: u.avatar_color, contact: true
      }));

    /* Не из контактов ищем ТОЛЬКО по юзернейму — так просили. */
    let found = [];
    if (q.length >= 2) {
      const known = new Set(contacts.map(u => u.id));
      found = DB.globalSearch(q, req.user.id, 20).users
        .filter(u => !known.has(u.id) && !u.is_bot && u.username.toLowerCase().includes(q))
        .map(u => ({
          id: u.id, username: u.username, display_name: u.display_name,
          avatar: u.avatar, avatar_color: u.avatar_color, contact: false
        }));
    }
    ok(res, { contacts, found });
  } catch (e) { fail(res, e); }
});

/* Купить подарок и вручить: себе или другому */
app.post('/api/gifts/send', auth, gameLimiter, (req, res) => {
  try {
    const { userId, giftId, note } = req.body || {};
    const me = DB.getUser(req.user.id);
    if (me?.silenced_until && me.silenced_until > Math.floor(Date.now() / 1000)) {
      return res.status(403).json({ ok: false, error: 'SILENCED', message: 'Действие недоступно во время тайм-аута.' });
    }
    const out = DB.sendGift(req.user.id, String(userId || ''), String(giftId || ''), note, req.body?.count);

    /* Получателю — живое уведомление, запись в личный чат и обновление
       профиля. Себе не шлём: человек и так видит результат в окне. */
    if (!out.self) {
      io.to(`u:${out.to.id}`).emit('gift:received', {
        gift: out.gift, from: out.from, note: out.note, count: out.count,
        at: Math.floor(Date.now() / 1000)
      });
      /* Системная запись в переписке: подарок должен оставлять след,
         а не только всплывать уведомлением. Тело — служебный JSON,
         как у звонков и модерации: клиент соберёт фразу на своём языке.
         Сбой на этом шаге не отменяет уже вручённый подарок. */
      try {
        const chatId = DB.getOrCreatePrivateChat(req.user.id, out.to.id);
        const msg = DB.insertMessage({
          chatId, senderId: req.user.id, kind: 'system',
          body: JSON.stringify({
            event: 'gift', by: out.from.id, byName: out.from.display_name,
            byUsername: out.from.username, giftId: out.gift.gift,
            giftName: out.gift.name, note: out.note, count: out.count
          })
        });
        emitToChat(chatId, 'message:new', msg);
        emitToChat(chatId, 'chats:refresh');
      } catch (_) { /* подарок уже вручён — переписку не считаем критичной */ }
    }
    io.to(`u:${req.user.id}`).emit('gifts:changed', {});
    /* Опыт рейтинга за подарок от 100 котокоинов */
    if (out.rating) io.to(`u:${req.user.id}`).emit('rating:changed', out.rating);
    ok(res, out);
  } catch (e) { fail(res, e); }
});

app.post('/api/game/gifts/sell', auth, gameLimiter, (req, res) => {
  try {
    const { itemId, giftId, all } = req.body || {};
    const out = all && giftId
      ? DB.sellGiftsOfKind(req.user.id, String(giftId))
      : DB.sellGift(req.user.id, String(itemId || ''));
    /* Счёт аккаунта изменился — сразу обновляем его во всех окнах */
    if (typeof out.coins === 'number') {
      io.to(`u:${req.user.id}`).emit('coins:changed', { coins: out.coins });
    }
    ok(res, out);
  } catch (e) { fail(res, e); }
});

/** Открыть чат с ботом (кнопка СТАРТ и переход из поиска). */
app.post('/api/game/open', auth, writeLimiter, (req, res) => {
  try { ok(res, { chatId: DB.getOrCreatePrivateChat(req.user.id, BOT.id), botId: BOT.id }); }
  catch (e) { fail(res, e); }
});

app.use('/api', (_req, res) => res.status(404).json({
  ok: false, error: 'NOT_FOUND', message: 'Метод не найден.'
}));
app.use((err, _req, res, _next) => {
  console.error('[kotogram] error:', err.message);
  /* Текст обязателен: клиент показывает его человеку, а без него
     любая заминка выглядела как безликая «Ошибка запроса». */
  res.status(err.status || 500).json({
    ok: false, error: err.code || 'INTERNAL',
    message: err.expose && err.message ? err.message : 'Не удалось выполнить запрос. Попробуйте ещё раз.'
  });
});

/* ------------------------------------------------------------------ */
/*  SOCKET.IO — realtime + WebRTC сигнализация                         */
/* ------------------------------------------------------------------ */
const io = new Server(server, {
  cors: { origin: true, credentials: true },
  maxHttpBufferSize: 2 * 1024 * 1024,     // сокет не для файлов: файлы через /api/upload
  pingTimeout: 25_000,
  connectTimeout: 10_000
});

/* ------------------------------------------------------------------ */
/*  СОСТОЯНИЕ ГРУППОВЫХ ЗВОНКОВ                                        */
/*  chatId -> { peers: Map<userId, peer>, startedAt, emptyTimer }      */
/* ------------------------------------------------------------------ */
const GROUP_CALLS = new Map();
/* Если минуту никто не подключился (или все вышли) — звонок закрывается */
const GROUP_CALL_EMPTY_MS = Number(process.env.GROUP_CALL_EMPTY_MS || 60_000);

function clearEmptyTimer(room) {
  if (room?.emptyTimer) { clearTimeout(room.emptyTimer); room.emptyTimer = null; }
}

function startEmptyTimer(chatId) {
  const room = GROUP_CALLS.get(chatId);
  if (!room) return;
  clearEmptyTimer(room);
  room.emptyTimer = setTimeout(() => {
    const r = GROUP_CALLS.get(chatId);
    if (!r || r.peers.size > 0) return;
    finishGroupCall(chatId, 'timeout');
  }, GROUP_CALL_EMPTY_MS);
}

/* Завершение: считаем длительность и пишем в чат итоговое сообщение */
function finishGroupCall(chatId, reason = 'ended') {
  const room = GROUP_CALLS.get(chatId);
  if (!room) return;
  clearEmptyTimer(room);
  GROUP_CALLS.delete(chatId);

  const duration = Math.max(0, Math.round((Date.now() - room.startedAt) / 1000));
  const body = JSON.stringify({
    event: 'finished', by: room.startedBy, name: room.startedByName,
    video: room.video, duration, reason,
    noAnswer: reason === 'timeout' && !room.everJoined
  });

  /* Второго сообщения не создаём: приглашение «начал звонок» само
     превращается в итог, иначе в чате копятся парные записи. */
  let msg = null;
  try {
    if (room.inviteMessageId) msg = DB.updateMessageBody(room.inviteMessageId, body);
    if (!msg) msg = DB.insertMessage({ chatId, senderId: room.startedBy, kind: 'call', body });
  } catch (_) {}

  /* Шлём и в комнату звонка, и в комнату чата: тот, кто вышел последним,
     уже покинул gc: и иначе не узнал бы, что звонок закрыт. */
  io.to(`gc:${chatId}`).emit('group-call:finished', { chatId, duration, reason });
  io.to(`c:${chatId}`).emit('group-call:finished', { chatId, duration, reason });
  io.to(`c:${chatId}`).emit('group-call:state', null);
  if (msg) {
    const isEdit = msg.id === room.inviteMessageId;
    io.to(`c:${chatId}`).emit(isEdit ? 'call:updated' : 'message:new', msg);
    emitToChat(chatId, 'chats:refresh');
  }
}

/* Token bucket на сокет — анти-флуд */
function bucket(capacity, refillPerSec) {
  let tokens = capacity, last = Date.now();
  return () => {
    const t = Date.now();
    tokens = Math.min(capacity, tokens + ((t - last) / 1000) * refillPerSec);
    last = t;
    if (tokens < 1) return false;
    tokens -= 1; return true;
  };
}

io.use((socket, next) => {
  const token = socket.handshake.auth?.token || '';
  const user = userFromToken(token);
  if (!user) return next(new Error('UNAUTHORIZED'));
  socket.data.user = user;
  /* Запоминаем токен: по нему сеанс можно выгнать, когда его завершат
     с другого устройства. */
  socket.data.token = token;
  socket.data.allow = bucket(40, 12);        // 12 событий/сек, всплеск до 40
  next();
});

/** Рассылка события всем участникам чата.
 *  Комната `c:<id>` наполняется при подключении сокета, поэтому чат, созданный
 *  позже, до собеседника не доходил. Дублируем в личные комнаты `u:<id>`
 *  и заодно подписываем живые сокеты на новую комнату. */
function emitToChat(chatId, event, payload) {
  io.to(`c:${chatId}`).emit(event, payload);
  let ids = [];
  try { ids = DB.listMemberIds ? DB.listMemberIds(chatId) : DB.listMembers(chatId).map(m => m.id); }
  catch (_) { return; }
  for (const uid of ids) {
    const room = io.sockets.adapter.rooms.get(`u:${uid}`);
    if (!room) continue;
    for (const sid of room) {
      const s = io.sockets.sockets.get(sid);
      if (!s || s.rooms.has(`c:${chatId}`)) continue;   // уже получил через комнату чата
      s.join(`c:${chatId}`);
      s.emit(event, payload);
    }
  }
}

io.on('connection', (socket) => {
  const me = socket.data.user;
  socket.join(`u:${me.id}`);
  DB.setPresence(me.id, true);
  DB.listChats(me.id).forEach(c => socket.join(`c:${c.id}`));
  socket.broadcast.emit('presence', { userId: me.id, online: true });

  const guard = (fn) => (...args) => {
    /* Последним аргументом может идти ack-колбэк: клиент ждёт ответа,
       поэтому и лимит, и исключение обязаны его вызвать. */
    const ack = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null;
    if (!socket.data.allow()) {
      socket.emit('error:rate', { message: 'Слишком много событий.' });
      if (ack) ack({ ok: false, message: 'Слишком много событий. Попробуйте позже.' });
      return;
    }
    try { fn(...args); }
    catch (e) {
      socket.emit('error:app', { message: e.message });
      if (ack) ack({ ok: false, message: e.message });
    }
  };

  socket.on('chat:open', guard((chatId) => {
    if (!DB.isMember(chatId, me.id)) return;
    socket.join(`c:${chatId}`);
    DB.markRead(chatId, me.id);
  }));

  /** Отправка сообщения. Для private тело уже зашифровано на клиенте (E2E). */
  socket.on('message:send', guard((payload = {}, ack) => {
    /* Клиент ждёт ответа по каждому сообщению: без него оно навсегда
       останется в состоянии отправки. Поэтому отказ тоже подтверждаем. */
    const deny = (message) => {
      socket.emit('error:app', { message });
      if (typeof ack === 'function') ack({ ok: false, message });
    };

    const chat = DB.getChat(payload.chatId);
    if (!chat || !DB.isMember(chat.id, me.id)) return deny('Чат недоступен.');
    if (chat.type === 'channel') {
      const role = DB.getRole(chat.id, me.id);
      if (!['owner', 'admin'].includes(role)) {
        return deny('Писать в канал могут только администраторы.');
      }
    }
    /* Тайм-аут аккаунта от владельца: молчит везде — посты, группы, личные */
    const silenced = DB.silencedLeft(me.id);
    if (silenced) {
      socket.emit('account:silenced', {
        until: Math.floor(Date.now() / 1000) + silenced, seconds: silenced
      });
      return deny('Вам временно запрещено отправлять сообщения.');
    }

    /* Тайм-аут: пока он идёт, писать в группу нельзя */
    if (['group', 'channel'].includes(chat.type)) {
      const until = DB.mutedUntil(chat.id, me.id);
      if (until) {
        const left = Math.max(1, until - Math.floor(Date.now() / 1000));
        socket.emit('timeout:active', { chatId: chat.id, until, left });
        return deny('Вам временно запрещено писать в этой группе.');
      }
    }
    if ((payload.body || '').length > 8000) return deny('Сообщение слишком длинное.');
    if (payload.mediaSize && payload.mediaSize > uploadLimitFor(me)) {
      return deny(DB.premiumActive(me)
        ? 'Файл превышает лимит 1 ГБ.'
        : 'Файл превышает 50 МБ. С Kotogram Premium можно загружать до 1 ГБ.');
    }

    /* Заблокированный пользователь не может писать в личный чат */
    if (chat.type === 'private') {
      const peers = DB.memberIdsOf(chat.id).filter(x => x !== me.id);
      const peerId = peers.length === 1 ? peers[0] : null;
      if (peerId && DB.isBlockedEither(me.id, peerId)) {
        return deny('Переписка с этим пользователем недоступна.');
      }
      /* Настройка получателя «кто может писать мне в личку» */
      if (peerId) {
        const perm = DB.canMessagePrivate(me.id, peerId);
        if (!perm.ok) {
          if (perm.reason === 'CONTACTS_ONLY') {
            DB.addContactRequest(me.id, peerId, (payload.body || '').slice(0, 200));
            return deny('Пользователь принимает сообщения только от контактов. Ваш запрос контакта отправлен.');
          }
          if (perm.reason === 'PREMIUM_ONLY') {
            return deny('Этот пользователь принимает сообщения только от подписчиков Premium.');
          }
          return deny('Сообщение не доставлено.');
        }
        if (perm.pay) {
          const paid = DB.chargeMessageFee(me.id, peerId, perm.price);
          if (!paid.ok) return deny(paid.reason);
          /* Баланс изменился — уведомим отправителя сразу */
          try { io.to(`u:${me.id}`).emit('coins:changed', { coins: DB.getUser(me.id)?.coins }); } catch (_) {}
        }
      }
    }

    const msg = DB.insertMessage({ ...payload, senderId: me.id });
    /* Журнал админки: канал -> пост, группа -> группа, остальное -> сообщение.
       Текст личных переписок зашифрован E2E, туда попадут только метаданные. */
    try {
      DB.logActivity({
        kind: chat.type === 'channel' ? 'post' : chat.type === 'group' ? 'group' : 'message',
        userId: me.id, chatId: chat.id, message: msg
      });
    } catch (e) { console.warn('[audit]', e.message); }
    emitToChat(chat.id, 'message:new', msg);
    emitToChat(chat.id, 'chats:refresh');
    if (typeof ack === 'function') ack({ ok: true, message: msg });

    /* Если это переписка с ботом — он отвечает сам. Текст берём до
       записи в базу: у бота чат не шифруется, тело читаемо. */
    try {
      if (chat.type === 'private' && msg.kind === 'text' && !msg.encrypted) {
        const peers = DB.memberIdsOf(chat.id).filter(x => x !== me.id);
        if (peers.length === 1 && peers[0] === BOT.id) {
          setTimeout(() => {
            try { botHandle(chat.id, me.id, msg.body); }
            catch (e) { console.warn('[bot]', e.message); }
          }, 400);
        } else if (peers.length === 1 && peers[0] === ASSISTANT.id) {
          /* Нейросеть: отвечает с индикатором «печатает…» */
          assistantHandle(chat.id, me.id, msg.body);
        }
      }
    } catch (e) { console.warn('[bot]', e.message); }
  }));

  socket.on('message:delete', guard((id) => {
    const msg = DB.getMessage(id);
    if (!msg) return;
    const out = DB.deleteMessage(id, me.id);
    if (!out.changes) return;
    emitToChat(msg.chat_id, 'message:deleted', { id, chatId: msg.chat_id });
    /* Удалённое сообщение исчезает и из закрепа — иначе панель сверху
       ссылалась бы в пустоту у всех, кто держит чат открытым. */
    if (out.wasPinned) {
      emitToChat(msg.chat_id, 'message:unpinned', {
        chatId: msg.chat_id, msgIds: [id], count: out.pinnedCount, by: me.id
      });
      emitToChat(msg.chat_id, 'chats:refresh');
    }
  }));

  socket.on('message:react', guard(({ id, emoji }) => {
    try {
      const msg = DB.getMessage(id);
      if (!msg || !DB.isMember(msg.chat_id, me.id)) return;
      const list = DB.toggleReaction(id, me.id, String(emoji || ''));
      io.to(`c:${msg.chat_id}`).emit('message:reactions', { id, reactions: list });
    } catch (e) { socket.emit('error:app', { message: e.message }); }
  }));

  socket.on('message:view', guard(({ chatId, ids }) => {
    if (!DB.isMember(chatId, me.id)) return;
    const updated = DB.registerViews(chatId, me.id, Array.isArray(ids) ? ids.slice(0, 200) : []);
    if (updated.length) {
      io.to(`c:${chatId}`).emit('message:views', { updated });
      pushViewsRating(chatId);
    }
  }));

  socket.on('message:edit', guard(({ id, text, iv }, ack) => {
    try {
      const msg = DB.editMessage(id, me.id, text, iv || null);
      io.to(`c:${msg.chat_id}`).emit('message:edited', {
        id: msg.id, chatId: msg.chat_id, body: msg.body, iv: msg.iv,
        encrypted: msg.encrypted, edited_at: msg.edited_at
      });
      emitToChat(msg.chat_id, 'chats:refresh');
      if (typeof ack === 'function') ack({ ok: true });
    } catch (e) {
      socket.emit('error:app', { message: e.message || 'Не удалось изменить сообщение.' });
      if (typeof ack === 'function') ack({ ok: false, message: e.message });
    }
  }));

  socket.on('typing', guard(({ chatId, state }) => {
    socket.to(`c:${chatId}`).emit('typing', { chatId, userId: me.id, name: me.display_name, state: !!state });
  }));

  /* ------------------------------------------------------------------ */
  /*  ГРУППОВЫЕ ЗВОНКИ                                                   */
  /*  Сервер держит состав комнаты и раздаёт сигналы; медиа идёт mesh.   */
  /* ------------------------------------------------------------------ */

  /* Кто сейчас в звонке этого чата */
  const roomPayload = (chatId) => {
    const room = GROUP_CALLS.get(chatId);
    if (!room) return null;
    return {
      chatId,
      startedBy: room.startedBy,
      startedByName: room.startedByName,
      startedAt: room.startedAt,
      video: room.video,
      participants: [...room.peers.values()].map(p => ({
        userId: p.userId, name: p.name, avatar: p.avatar, color: p.color, video: p.video
      }))
    };
  };

  socket.on('group-call:start', guard(({ chatId, video }, ack) => {
    const chat = DB.getChat(chatId);
    if (!chat || !DB.isMember(chatId, me.id)) {
      return typeof ack === 'function' && ack({ ok: false, message: 'Чат недоступен.' });
    }
    if (chat.type === 'private' || chat.type === 'saved') {
      return typeof ack === 'function' && ack({ ok: false, message: 'Для этого чата используйте обычный звонок.' });
    }

    let room = GROUP_CALLS.get(chatId);
    if (!room) {
      room = {
        chatId, startedBy: me.id, startedByName: me.display_name,
        startedAt: Date.now(), video: !!video, peers: new Map(), emptyTimer: null
      };
      GROUP_CALLS.set(chatId, room);
      /* Приглашение в чат — обычным сообщением, чтобы его видели все */
      const invite = DB.insertMessage({
        chatId, senderId: me.id, kind: 'call',
        body: JSON.stringify({ event: 'started', by: me.id, name: me.display_name, video: !!video })
      });
      room.inviteMessageId = invite.id;
      emitToChat(chatId, 'message:new', invite);
      emitToChat(chatId, 'chats:refresh');
      startEmptyTimer(chatId);
    }
    io.to(`c:${chatId}`).emit('group-call:state', roomPayload(chatId));
    if (typeof ack === 'function') ack({ ok: true, call: roomPayload(chatId) });
  }));

  socket.on('group-call:join', guard(({ chatId, video }, ack) => {
    const room = GROUP_CALLS.get(chatId);
    if (!room) return typeof ack === 'function' && ack({ ok: false, message: 'Звонок уже завершён.' });
    if (!DB.isMember(chatId, me.id)) return typeof ack === 'function' && ack({ ok: false, message: 'Нет доступа.' });

    /* Список тех, кто уже внутри: новичок сам инициирует offer к каждому */
    const existing = [...room.peers.values()].map(p => ({
      userId: p.userId, name: p.name, avatar: p.avatar, color: p.color, video: p.video
    }));

    room.peers.set(me.id, {
      userId: me.id, name: me.display_name, avatar: me.avatar,
      color: me.avatar_color, video: !!video, socketId: socket.id
    });
    room.everJoined = true;
    socket.join(`gc:${chatId}`);
    clearEmptyTimer(room);

    socket.to(`gc:${chatId}`).emit('group-call:peer-joined', {
      chatId,
      peer: { userId: me.id, name: me.display_name, avatar: me.avatar, color: me.avatar_color, video: !!video }
    });
    io.to(`c:${chatId}`).emit('group-call:state', roomPayload(chatId));
    if (typeof ack === 'function') ack({ ok: true, peers: existing, call: roomPayload(chatId) });
  }));

  socket.on('group-call:leave', guard(({ chatId }) => leaveGroupCall(chatId, me.id)));

  /* Сигналы адресные: пересылаем конкретному участнику */
  socket.on('group-call:signal', guard(({ chatId, to, kind, data }) => {
    const room = GROUP_CALLS.get(chatId);
    if (!room || !room.peers.has(me.id)) return;
    const target = room.peers.get(to);
    if (!target) return;
    io.to(target.socketId).emit('group-call:signal', { chatId, from: me.id, kind, data });
  }));

  /* Состояние микрофона, камеры и «говорит сейчас» */
  socket.on('group-call:media', guard(({ chatId, micOn, camOn, speaking, sharing }) => {
    const room = GROUP_CALLS.get(chatId);
    if (!room || !room.peers.has(me.id)) return;
    const p = room.peers.get(me.id);
    if (typeof camOn === 'boolean') p.video = camOn;
    if (typeof sharing === 'boolean') p.sharing = sharing;
    socket.to(`gc:${chatId}`).emit('group-call:media', {
      chatId, userId: me.id, micOn, camOn, speaking, sharing
    });
  }));

  socket.on('group-call:sync', guard(({ chatId }, ack) => {
    if (typeof ack === 'function') ack({ ok: true, call: roomPayload(chatId) });
  }));

  function leaveGroupCall(chatId, userId) {
    const room = GROUP_CALLS.get(chatId);
    if (!room || !room.peers.has(userId)) return;
    room.peers.delete(userId);
    socket.leave(`gc:${chatId}`);
    io.to(`gc:${chatId}`).emit('group-call:peer-left', { chatId, userId });
    io.to(`c:${chatId}`).emit('group-call:state', roomPayload(chatId));
    /* Последний вышел — звонок окончен сразу, ждать некого */
    if (room.peers.size === 0) {
      if (room.everJoined) finishGroupCall(chatId, 'ended');
      else startEmptyTimer(chatId);
    }
  }

  /* --- WebRTC P2P сигнализация (звонки идут напрямую между клиентами) --- */
  socket.on('call:offer', guard(({ to, sdp, video, renegotiate }) => {
    if (DB.isBlockedEither(me.id, to)) {
      return socket.emit('error:app', { message: 'Звонок этому пользователю недоступен.' });
    }
    /* Забаненному не дозвониться ни в одну сторону */
    if (DB.isBanned(to) || DB.isBanned(me.id)) {
      return socket.emit('error:app', { message: 'Звонок недоступен: аккаунт заблокирован.' });
    }
    /* Боту не звонят: у него нет ни микрофона, ни камеры */
    if (DB.isBot(to)) {
      return socket.emit('error:app', { message: 'Боту нельзя позвонить.' });
    }
    io.to(`u:${to}`).emit('call:incoming', {
      from: me.id, name: me.display_name, sdp,
      video: !!video, renegotiate: !!renegotiate
    });
  }));
  /* Демонстрация экрана в личном звонке: собеседник должен знать,
     что пришедшая видеодорожка — это экран, а не камера. */
  socket.on('call:screen', guard(({ to, on }) => {
    io.to(`u:${to}`).emit('call:screen', { from: me.id, on: !!on });
  }));

  socket.on('call:answer', guard(({ to, sdp }) => io.to(`u:${to}`).emit('call:answered', { from: me.id, sdp })));
  socket.on('call:ice', guard(({ to, candidate }) => io.to(`u:${to}`).emit('call:ice', { from: me.id, candidate })));
  socket.on('call:end', guard(({ to, video, status }) => {
    DB.logCall({ callerId: me.id, calleeId: to, video, status: status || 'ended' });
    io.to(`u:${to}`).emit('call:ended', { from: me.id, status: status || 'ended' });
  }));

  socket.on('disconnect', () => {
    DB.setPresence(me.id, false);
    socket.broadcast.emit('presence', { userId: me.id, online: false });
    /* Обрыв связи не должен оставлять «призрака» в списке участников */
    for (const [chatId, room] of GROUP_CALLS) {
      if (room.peers.get(me.id)?.socketId === socket.id) leaveGroupCall(chatId, me.id);
    }
  });
});

/* ------------------------------------------------------------------ */
function start(port = PORT, host = HOST, retriesLeft = 20) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      if (err.code === 'EADDRINUSE' && retriesLeft > 0) {
        console.warn(`[kotogram] порт ${port} занят, пробую ${port + 1}`);
        return resolve(start(port + 1, host, retriesLeft - 1));
      }
      if (err.code === 'EACCES' && retriesLeft > 0) {
        return resolve(start(port + 1, host, retriesLeft - 1));
      }
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const actual = server.address().port;
      ACTUAL_PORT = actual;
      console.log(`[kotogram] локально:  http://127.0.0.1:${actual}`);
      if (host === '0.0.0.0') {
        for (const ip of lanAddresses()) console.log(`[kotogram] в сети:    http://${ip}:${actual}`);
      }
      console.log(DB.hasUsers() ? '[kotogram] готов — экран входа' : '[kotogram] готов — экран регистрации');

      /* Ключ владельца готовим сразу при старте, а не в момент регистрации:
         иначе его негде взять до создания @kotogram. Пока владельца нет,
         печатаем ключ в консоль — потом только напоминаем, где он лежит. */
      const key = DB.adminKey();
      const hasOwner = [...DB.T.users.values()].some(u => DB.isAdmin(u));
      if (!hasOwner) {
        console.log('[kotogram] ---------------------------------------------');
        console.log('[kotogram] Ключ для регистрации владельца @' + DB.ADMIN_USERNAME + ':');
        console.log('[kotogram]   ' + key);
        console.log('[kotogram] Введите его в поле «Ключ владельца» при регистрации.');
        console.log('[kotogram] ---------------------------------------------');
      }

      resolve({ port: actual });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

/* Ни одна ошибка не должна ронять сервер молча */
process.on('uncaughtException', (e) => console.error('[kotogram] uncaught:', e));
process.on('unhandledRejection', (e) => console.error('[kotogram] unhandled:', e));

/* Розыгрыши: доводим просроченные до итогов и рассылаем результаты.
   Таймер работает всегда — победители объявляются, даже если владелец закрыл окно. */
setInterval(() => {
  try {
    const finished = DB.settleDueGiveaways();
    for (const g of finished) {
      if (!g) continue;
      emitToChat(g.chat_id, 'giveaway:update', { giveaway: g });
      emitToChat(g.chat_id, 'chats:refresh');
    }
  } catch (e) { /* не критично — проверим в следующий тик */ }
}, 15000);

if (require.main === module) {
  start().catch((e) => { console.error('[kotogram] СТАРТ НЕ УДАЛСЯ:', e.message); process.exit(1); });
}
module.exports = { app, server, io, start, PORT, MAX_UPLOAD_BYTES };
/**
 * Kotogram — database.js
 * ВАЖНО: движок переписан на чистый JavaScript (ZERO native dependencies).
 *
 * Почему: better-sqlite3 — нативный модуль. Он компилируется под конкретный ABI Node.js
 * (у нас был ABI 115), а Electron 31 использует ABI 125. При запуске из Electron
 * require('better-sqlite3') падал с ERR_DLOPEN_FAILED / NODE_MODULE_VERSION mismatch,
 * server.js мгновенно умирал, и main.js показывал «Локальный сервер остановлен».
 * Пересборка (@electron/rebuild) требует компилятора у каждого пользователя — хрупко.
 * Поэтому здесь собственный встроенный движок: Map-индексы в памяти + атомарная
 * персистентность в JSON. Работает на любой версии Node и Electron без пересборки.
 *
 * Гарантии те же, что и в SQL-схеме:
 *   - строгая уникальность @username (регистронезависимый уникальный индекс);
 *   - «Избранное» создаётся автоматически для каждого нового пользователя;
 *   - жёсткий лимит 50 участников в группе;
 *   - каскадное удаление, проверки CHECK, FTS-поиск по сообщениям.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = process.env.KOTOGRAM_DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'kotogram.json');

/* Поля, по которым узнаём служебное событие в теле сообщения.
   Объявлено здесь, до load(): migrate() вызывается при загрузке модуля,
   а const в зоне временной мёртвой зоны недоступен раньше объявления. */
const SERVICE_EVENT_KEYS = ['event', 'by', 'byName', 'userName', 'duration', 'reason'];

const GROUP_MEMBER_LIMIT = 50;
const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{2,31}$/;

/* Настройка «кто может писать мне в личку» */
const MSG_PRIVACY_MODES = ['everybody', 'contacts', 'premium', 'pay'];
const MSG_PRICE_MIN = 5;         // минимальная цена сообщения за котокоины (от 5 до 100 000)
const MSG_PRICE_MAX = 100000;    // максимум

/* Оформление профиля (Premium): доступные цвета фона */
const PROFILE_COLORS = ['silver', 'gold', 'emerald', 'diamond', 'galaxy', 'orange'];

/* --------------------------------------------------------------------
   ВЛАДЕЛЕЦ МЕССЕНДЖЕРА
   @kotogram — зарезервированное имя. Просто так его не занять: нужен
   секретный ключ из KOTOGRAM_ADMIN_KEY. Ключ живёт на сервере и в
   браузер не попадает, поэтому подделать владельца через клиент нельзя.
   -------------------------------------------------------------------- */
const ADMIN_USERNAME = 'kotogram';
/* Игровой бот KotoCLICKER: системный аккаунт, создаётся сервером сам */
const BOT_USERNAME_RESERVED = 'kotoclicker';
/* Бот-нейросеть Koto Assistant */
const ASSISTANT_USERNAME_RESERVED = 'kotoassistant';
/* Имена, которые нельзя занять обычной регистрацией: и сам админ, и
   похожие служебные, чтобы не было @admin, выдающего себя за поддержку. */
const RESERVED_USERNAMES = new Set([
  ADMIN_USERNAME, 'admin', 'administrator', 'root', 'support', 'help',
  'security', 'moderator', 'staff', 'official', 'system', 'service',
  'kotogramsupport', 'kotogram_support', 'userbanned',
  /* Официальные боты: имена заняты системой, человеку их не получить */
  BOT_USERNAME_RESERVED,
  ASSISTANT_USERNAME_RESERVED
]);
const isReservedUsername = (u) => RESERVED_USERNAMES.has(low(String(u || '').replace(/^@/, '')));
/* Владелец определяется ТОЛЬКО по этому флагу в записи пользователя.
   Не по юзернейму из запроса — иначе смена имени давала бы права. */
const isAdmin = (u) => {
  const rec = typeof u === 'string' ? T.users.get(u) : u;
  return !!(rec && rec.is_admin === 1 && low(rec.username) === ADMIN_USERNAME);
};
/* Почта: любой провайдер (gmail, mail.ru, ya.ru, корпоративная, IDN).
   Локальная часть до 64 символов, домен с точкой либо одиночный хост. */
const EMAIL_RE = /^[^\s@,;:<>()\[\]\\"]{1,64}@[^\s@,;:<>()\[\]\\".]+(\.[^\s@,;:<>()\[\]\\".]+)*$/;

class DbError extends Error {
  constructor(code, message, status = 400, extra = null) {
    super(message); this.code = code; this.status = status;
    if (extra) Object.assign(this, extra);
  }
}

const uid = (p = 'id') => `${p}_${crypto.randomBytes(9).toString('hex')}`;
const now = () => Math.floor(Date.now() / 1000);
const low = (s) => String(s ?? '').toLowerCase();

/* ------------------------------------------------------------------ */
/*  KOTOGRAM PREMIUM                                                   */
/*  Подписка оплачивается КОТОКОИНАМИ со счёта аккаунта (u.coins),     */
/*  не с игрового баланса кликера и не из монетизации канала.          */
/* ------------------------------------------------------------------ */
const PREMIUM_PLANS = {
  monthly: { id: 'monthly', days: 30,   price: 299,  title: 'Ежемесячно', sub: 'на 1 месяц' },
  yearly:  { id: 'yearly',  days: 365,  price: 1499, title: 'Ежегодно',   sub: 'на 1 год' },
  twoyear: { id: 'twoyear', days: 730,  price: 5699, title: 'На 2 года',  sub: 'на 2 года' }
};
const PREMIUM_PLAN_IDS = Object.keys(PREMIUM_PLANS);
/* Ключ глобальной настройки скидки в T.settings */
const DISCOUNT_KEY = 'premium-discount';

/** Активна ли подписка Premium у пользователя прямо сейчас. */
function premiumActive(u) {
  if (!u) return false;
  const until = Number(u.premium_until) || 0;
  return until > now();
}

/* Лимит участников группы. Владелец с активным Premium получает +100 слотов. */
const PREMIUM_GROUP_BONUS = 100;
function groupLimitForUser(userId) {
  const u = T.users.get(userId);
  return (u && premiumActive(u)) ? GROUP_MEMBER_LIMIT + PREMIUM_GROUP_BONUS : GROUP_MEMBER_LIMIT;
}
function memberLimitFor(chat) {
  if (!chat) return GROUP_MEMBER_LIMIT;
  return chat.type === 'group' ? groupLimitForUser(chat.owner_id) : GROUP_MEMBER_LIMIT;
}

/** Текущая скидка владельца: { enabled, percent } (percent 0..100). */
function getDiscount() {
  const d = T.settings.get(DISCOUNT_KEY) || { enabled: 0, percent: 0 };
  const enabled = d.enabled === 1;
  let percent = Math.floor(Number(d.percent) || 0);
  percent = Math.max(1, Math.min(100, percent));
  return { enabled, percent };
}

/** Цена плана с учётом скидки. */
function premiumPlanPrice(planId) {
  const plan = PREMIUM_PLANS[planId];
  if (!plan) return null;
  /* Скидка не действует на ежемесячный тариф */
  if (planId === 'monthly') return plan.price;
  const d = getDiscount();
  if (d.enabled) return Math.max(1, Math.round(plan.price * (1 - d.percent / 100)));
  return plan.price;
}

/** Витрина планов для клиента: цены, скидка, состояние подписки пользователя. */
function premiumState(userId) {
  const u = T.users.get(userId);
  const d = getDiscount();
  return {
    active: premiumActive(u),
    until: u?.premium_until || 0,
    name_color: u ? u.premium_name_color === 1 : true,
    discount: d,
    plans: PREMIUM_PLAN_IDS.map(id => {
      const price = premiumPlanPrice(id);
      /* original показываем только там, где скидка реально применилась */
      const original = d.enabled && id !== 'monthly' ? PREMIUM_PLANS[id].price : null;
      return { ...PREMIUM_PLANS[id], price, original };
    })
  };
}

/** Оформить/продлить подписку. Платит счёт аккаунта (u.coins). */
function subscribePremium(userId, planId) {
  const plan = PREMIUM_PLANS[planId];
  if (!plan) throw new DbError('PLAN_UNKNOWN', 'Такого тарифа нет.', 404);
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  const price = premiumPlanPrice(planId);
  const coins = Math.max(0, Math.floor(num(u.coins)));
  if (coins < price) {
    throw new DbError('NOT_ENOUGH',
      `Не хватает ${price - coins} Kotocoin на счёте. Пополните баланс в KotoCLICKER.`, 409);
  }
  u.coins = coins - price;
  const base = Math.max(now(), Math.floor(Number(u.premium_until) || 0));
  u.premium_until = base + plan.days * 86400;
  logGameOp(userId, 'premium', -price, `Kotogram Premium: ${plan.title}`);
  save();
  return { plan: plan.id, price, coins: u.coins, state: premiumState(userId) };
}

/** Ручная выдача/снятие Premium владельцем (бессрочно, без оплаты). */
function setPremium(userId, on) {
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  u.premium_until = on ? 4102444800 : 0;
  saveNow();
  return u;
}

/** Переключатель «переливание имени» у Premium-подписчика. */
function setPremiumNameColor(userId, on) {
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  u.premium_name_color = on ? 1 : 0;
  saveNow();
  return u;
}

/** Владелец задаёт скидку на подписку. */
function setDiscount({ enabled, percent }) {
  const on = enabled === true || enabled === 1;
  let p = Math.floor(Number(percent) || 0);
  p = Math.max(1, Math.min(100, p));
  T.settings.set(DISCOUNT_KEY, { enabled: on ? 1 : 0, percent: p });
  saveNow();
  return getDiscount();
}

/* ------------------------------------------------------------------ */
/*  ХРАНИЛИЩЕ + ИНДЕКСЫ (аналог таблиц и индексов SQL)                 */
/* ------------------------------------------------------------------ */
const T = {
  users: new Map(),          // id -> user
  chats: new Map(),          // id -> chat
  members: new Map(),        // `${chatId}|${userId}` -> member
  messages: new Map(),       // id -> message
  polls: new Map(),          // id -> poll (+ options[])
  votes: new Map(),          // `${pollId}|${optionId}|${userId}` -> 1
  calls: new Map(),
  contacts: new Map(),       // `${ownerId}|${userId}` -> { added_at }
  blocks: new Map(),         // `${ownerId}|${userId}` -> { at }
  reactions: new Map(),      // `${msgId}|${emoji}|${userId}` -> { at }
  views: new Map(),          // `${msgId}|${userId}` -> { at }  (окно 24 ч)
  invites: new Map(),        // код приглашения -> { chatId, created_at }
  greetings: new Map(),      // `${fromId}|${toId}|ГГГГ` -> { at }  (одно поздравление в год)
  bans: new Map(),           // userId -> { until, reason, by, at, snapshot }  (until=0 — навсегда)
  audit: new Map(),          // id -> запись журнала для админки
  game: new Map(),           // userId -> игровой профиль KotoCLICKER
  gameOps: new Map(),        // id -> операция с котокоинами (история баланса)
  gifts: new Map(),          // id -> подарок из кейса, лежит в профиле владельца
  coinReacts: new Map(),     // `${msgId}|${userId}` -> { amount, at }  (котокоин-реакции)
  chanOps: new Map(),        // id -> операция канала: приход доната и вывод владельцем
  contactRequests: new Map(),// id -> { from, to, preview, at }  (запросы контактов)
  giveaways: new Map(),      // id -> розыгрыш канала
  giveawayEntries: new Map(),// `${giveawayId}|${userId}` -> { at }
  customGifts: new Map(),    // id -> подарок, созданный владельцем в админке
  settings: new Map()        // глобальные настройки (скидка на Premium и т.п.)
};

/* Уникальные индексы: username -> owner. Реализуют UNIQUE COLLATE NOCASE. */
const IDX = {
  usernames: new Map(),                 // lowercase username -> { kind:'user'|'chat', id }
  emails: new Map(),                    // lowercase email -> userId
  chatMembers: new Map(),               // chatId -> Set(userId)
  userChats: new Map(),                 // userId -> Set(chatId)
  chatMessages: new Map()               // chatId -> [messageId] (в порядке времени)
};

const setAdd = (map, k, v) => { if (!map.has(k)) map.set(k, new Set()); map.get(k).add(v); };
const listAdd = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v); };

function reindex() {
  IDX.usernames.clear(); IDX.emails.clear();
  IDX.chatMembers.clear(); IDX.userChats.clear(); IDX.chatMessages.clear();
  for (const u of T.users.values()) {
    IDX.usernames.set(low(u.username), { kind: 'user', id: u.id });
    if (u.email) IDX.emails.set(low(u.email), u.id);
  }
  for (const c of T.chats.values()) if (c.username) IDX.usernames.set(low(c.username), { kind: 'chat', id: c.id });
  for (const m of T.members.values()) { setAdd(IDX.chatMembers, m.chat_id, m.user_id); setAdd(IDX.userChats, m.user_id, m.chat_id); }
  const msgs = [...T.messages.values()].sort((a, b) => a.created_at - b.created_at || a.seq - b.seq);
  for (const m of msgs) listAdd(IDX.chatMessages, m.chat_id, m.id);
}

/* ------------------------------------------------------------------ */
/*  ПЕРСИСТЕНТНОСТЬ: атомарная запись (tmp + rename), debounce         */
/* ------------------------------------------------------------------ */
let saveTimer = null, seqCounter = 0, dirty = false;

/**
 * Достройка старых записей под новые поля.
 * База, созданная до появления админки, не знает про is_admin, verified и
 * silenced_until. Без этого владелец @kotogram остался бы обычным человеком:
 * isAdmin() требует is_admin === 1, а там undefined.
 */
function migrate() {
  let changed = 0;
  for (const u of T.users.values()) {
    if (u.verified === undefined) { u.verified = 0; changed++; }
    if (u.silenced_until === undefined) { u.silenced_until = null; changed++; }
    if (u.is_admin === undefined) {
      /* Владельцем признаём того, кто уже занимает зарезервированное имя:
         занять его мимо ключа теперь нельзя, а исторический аккаунт
         иначе навсегда остался бы без панели. */
      u.is_admin = low(u.username) === ADMIN_USERNAME ? 1 : 0;
      changed++;
    }
    /* Владельцу — золотая галочка, без неё он неотличим от обычного */
    if (u.is_admin === 1 && u.verified !== 2) { u.verified = 2; changed++; }
    /* Счёт котокоинов и признак бота появились вместе с KotoCLICKER */
    if (u.coins === undefined) { u.coins = 0; changed++; }
    if (!Number.isFinite(Number(u.coins))) { u.coins = 0; changed++; }
    if (u.is_bot === undefined) { u.is_bot = 0; changed++; }
    /* Подписка Kotogram Premium появилась позже: у старых аккаунтов поля нет */
    if (u.premium_until === undefined) {
      /* Прежний бинарный флаг (выданный вручную) считаем бессрочной подпиской */
      u.premium_until = premiumActive(u) ? 4102444800 : 0;
      changed++;
    }
    if (u.premium_name_color === undefined) { u.premium_name_color = 1; changed++; }
    /* Опыт рейтинга появился позже: у старых аккаунтов поля просто нет,
       и без него ratingLevel() посчитал бы NaN. Начинаем с нуля. */
    if (u.rating_xp === undefined) { u.rating_xp = 0; changed++; }
    if (!Number.isFinite(Number(u.rating_xp))) { u.rating_xp = 0; changed++; }
    /* Оформление профиля появилось позже: старым аккаунтам ставим пусто */
    if (u.profile_color === undefined) { u.profile_color = null; changed++; }
    if (u.profile_emoji === undefined) { u.profile_emoji = null; changed++; }
  }
  for (const c of T.chats.values()) {
    if (c.verified === undefined) { c.verified = 0; changed++; }
    /* Счётчик просмотров канала и отметка уже оплаченной вехи рейтинга.
       Просмотры, набранные до появления рейтинга, задним числом не платим:
       ставим отметку по текущей сотне, дальше начисляем как обычно. */
    if (c.type === 'channel' && c.views_total === undefined) {
      let total = 0;
      for (const m of T.messages.values()) {
        if (m.chat_id === c.id) total += Math.max(0, Math.floor(Number(m.views) || 0));
      }
      c.views_total = total;
      c.rating_mark = Math.floor(total / 100) * 100;
      changed++;
    }
  }
  /* Старые служебные записи о модерации и звонках сохранялись с kind 'text'.
     Из-за этого их тело — служебный JSON — попадало в глобальный поиск
     и показывалось человеку сырым. Переводим такие записи в правильный вид:
     тогда и поиск их пропустит, и клиент нарисует нормальную фразу. */
  for (const m of T.messages.values()) {
    if (m.kind !== 'text' || m.encrypted || !isServiceJson(m.body)) continue;
    let ev = null;
    try { ev = JSON.parse(m.body); } catch (_) { continue; }
    m.kind = ['started', 'finished'].includes(ev.event) ? 'call' : 'system';
    changed++;
  }
  /* Автокликер стал разовой покупкой. Тем, кто успел прокачать его выше
     первого уровня, возвращаем потраченное: отбирать оплаченное нельзя.
     Внимание: migrate() вызывается из load(), то есть до объявления num(),
     GAME и logGameOp(). Опираться на них здесь нельзя — будет ReferenceError,
     а load() спишет его на «повреждённый файл» и сотрёт базу. */
  const int = (v) => (Number.isFinite(Number(v)) ? Math.floor(Number(v)) : 0);
  for (const g of T.game.values()) {
    if (!g || !g.up) continue;
    const lvl = int(g.up.auto);
    if (lvl <= 1) continue;
    let refund = 0;
    for (let l = 1; l < lvl; l++) refund += Math.ceil(100 * Math.pow(2.6, l) / 5) * 5;
    g.up.auto = 1;
    g.balance = Math.max(0, int(g.balance)) + refund;
    if (refund) {
      T.gameOps.set(`gop_mig_${g.user_id}`, {
        id: `gop_mig_${g.user_id}`, user_id: g.user_id, kind: 'refund',
        amount: refund, note: 'Возврат за уровни автокликера',
        at: Math.floor(Date.now() / 1000)
      });
    }
    changed++;
  }
  /* Битые записи истории (последствие сбоя или подобранного запроса)
     удаляем: с ними не сходится оборот в экономике. */
  for (const [id, o] of T.gameOps) {
    if (!Number.isFinite(Number(o?.amount)) || !Number(o.amount)) { T.gameOps.delete(id); changed++; }
  }
  if (changed) {
    console.log(`[db] база обновлена под новую версию: полей дополнено ${changed}`);
    saveNow();
  }
}

function load() {
  if (!fs.existsSync(DB_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    for (const key of Object.keys(T)) {
      T[key].clear();
      for (const [k, v] of raw[key] || []) T[key].set(k, v);
    }
    seqCounter = raw.seq || 0;
    reindex();
    migrate();
  } catch (e) {
    // Повреждённый файл не должен ронять приложение — уводим в бэкап и стартуем чисто.
    try { fs.renameSync(DB_FILE, DB_FILE + '.corrupt-' + Date.now()); } catch (_) {}
    console.error('[db] файл повреждён, создана чистая база:', e.message);
  }
}

function persistNow() {
  if (!dirty) return;
  const payload = { seq: seqCounter, savedAt: now() };
  for (const key of Object.keys(T)) payload[key] = [...T[key].entries()];
  const tmp = DB_FILE + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload));
    fs.renameSync(tmp, DB_FILE);       // атомарная подмена — файл никогда не «полупустой»
    dirty = false;
  } catch (e) { console.error('[db] ошибка сохранения:', e.message); }
}

/* Немедленная запись после точечной правки данных.
   Звать persistNow() напрямую нельзя: он выходит вхолостую при dirty === false. */
function saveNow() {
  dirty = true;
  persistNow();
}

function save() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; persistNow(); }, 250);
}

process.on('exit', persistNow);
process.on('SIGINT', () => { persistNow(); process.exit(0); });
process.on('SIGTERM', () => { persistNow(); process.exit(0); });

load();

/* --------------------------------------------------------------------
   СЕКРЕТНЫЙ КЛЮЧ ВЛАДЕЛЬЦА
   Берём из переменной окружения, иначе генерируем один раз и кладём
   в файл рядом с базой (права 0600). В базу ключ не попадает и клиенту
   не отдаётся никогда. Сравнение — постоянного времени, чтобы по
   задержке ответа нельзя было подобрать ключ побайтово.
   -------------------------------------------------------------------- */
const ADMIN_KEY_FILE = path.join(DATA_DIR, 'admin.key');

function adminKey() {
  const fromEnv = String(process.env.KOTOGRAM_ADMIN_KEY || '').trim();
  if (fromEnv) return fromEnv;
  try {
    if (fs.existsSync(ADMIN_KEY_FILE)) {
      const k = fs.readFileSync(ADMIN_KEY_FILE, 'utf8').trim();
      if (k) return k;
    }
  } catch (_) {}
  const generated = crypto.randomBytes(24).toString('base64url');
  try {
    fs.writeFileSync(ADMIN_KEY_FILE, generated, { mode: 0o600 });
    /* Печатаем ключ, только пока владельца нет: иначе это лишняя утечка в лог */
    const hasOwner = [...T.users.values()].some(u => u.is_admin === 1);
    if (!hasOwner) console.log('\n[kotogram] Ключ владельца создан: ' + ADMIN_KEY_FILE + '\n');
  } catch (e) { console.error('[kotogram] не удалось сохранить ключ:', e.message); }
  return generated;
}

function verifyAdminKey(candidate) {
  const want = Buffer.from(adminKey());
  const got = Buffer.from(String(candidate || ''));
  /* timingSafeEqual требует равной длины — разную длину гасим заранее,
     но всё равно прогоняем сравнение, чтобы время ответа не выдавало её. */
  if (got.length !== want.length) { crypto.timingSafeEqual(want, want); return false; }
  return crypto.timingSafeEqual(want, got);
}

/* ------------------------------------------------------------------ */
/*  UNIQUE @username                                                   */
/* ------------------------------------------------------------------ */
const normEmail = (e) => String(e || '').trim().toLowerCase();

function isEmailTaken(email) {
  return IDX.emails.has(normEmail(email));
}

function isUsernameTaken(username) {
  return IDX.usernames.has(low(String(username || '').replace(/^@/, '')));
}
function claimUsername(username, kind, id) {
  const k = low(username);
  const cur = IDX.usernames.get(k);
  if (cur && cur.id !== id) throw new DbError('USERNAME_TAKEN', `@${username} уже занят.`, 409);
  IDX.usernames.set(k, { kind, id });
}
const releaseUsername = (username) => { if (username) IDX.usernames.delete(low(username)); };

/* ------------------------------------------------------------------ */
/*  ПОЛЬЗОВАТЕЛИ                                                       */
/* ------------------------------------------------------------------ */
const PALETTE = ['#3390EC', '#E17076', '#7BC862', '#A695E7', '#EE7AAE', '#FAA774', '#6EC9CB'];
const pick = () => PALETTE[Math.floor(Math.random() * PALETTE.length)];

function createSavedMessages(userId) {
  for (const chatId of IDX.userChats.get(userId) || []) {
    if (T.chats.get(chatId)?.type === 'saved') return chatId;
  }
  const chatId = uid('chat');
  T.chats.set(chatId, {
    id: chatId, type: 'saved', title: 'Избранное', username: null, about: '',
    avatar_color: '#3390EC', is_public: 0, owner_id: userId,
    member_limit: GROUP_MEMBER_LIMIT, created_at: now()
  });
  addMemberRaw(chatId, userId, 'owner');
  save();
  return chatId;
}

/* ---------------- Пароли: PBKDF2-SHA512, 210 000 итераций ---------------- */
const PASSWORD_RE = /^(?=(?:\D*\d){8,})(?=.*[^A-Za-z0-9])\S{9,64}$/;

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(password, salt, 210000, 64, 'sha512').toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, expected) {
  const h = crypto.pbkdf2Sync(password, salt, 210000, 64, 'sha512').toString('hex');
  try { return crypto.timingSafeEqual(Buffer.from(h), Buffer.from(expected)); }
  catch { return false; }
}
/** Требование: минимум 8 цифр и минимум 1 спецсимвол. */
function validatePassword(password) {
  const p = String(password || '');
  const digits = (p.match(/\d/g) || []).length;
  const specials = (p.match(/[^A-Za-z0-9]/g) || []).length;
  if (p.length < 9) throw new DbError('PASSWORD_WEAK', 'Пароль должен содержать минимум 8 цифр и 1 символ.');
  if (digits < 8) throw new DbError('PASSWORD_WEAK', `Нужно минимум 8 цифр, сейчас ${digits}.`);
  if (specials < 1) throw new DbError('PASSWORD_WEAK', 'Добавьте хотя бы один символ, например ! @ # $ % & *');
  if (/\s/.test(p)) throw new DbError('PASSWORD_WEAK', 'Пароль не должен содержать пробелы.');
  return true;
}

function createUser({ username, displayName, bio = '', publicKey = null, password = null, avatar = null, email = null, ownerKey = null }) {
  username = String(username || '').replace(/^@/, '');
  if (!USERNAME_RE.test(username)) {
    throw new DbError('USERNAME_INVALID', 'Юзернейм: 3–32 символа, латиница/цифры/«_», начинается с буквы.');
  }
  if (isUsernameTaken(username)) throw new DbError('USERNAME_TAKEN', `Юзернейм @${username} уже занят.`, 409);

  /* Зарезервированные имена: @kotogram — только по секретному ключу,
     остальные служебные закрыты наглухо. Ответ намеренно одинаковый
     («занят»), чтобы нельзя было перебором нащупать список ролей. */
  const wantsAdmin = low(username) === ADMIN_USERNAME;
  if (isReservedUsername(username)) {
    if (!wantsAdmin) throw new DbError('USERNAME_TAKEN', `Юзернейм @${username} уже занят.`, 409);
    if (!verifyAdminKey(ownerKey)) {
      throw new DbError('USERNAME_TAKEN', `Юзернейм @${username} уже занят.`, 409);
    }
    /* Владелец может быть только один */
    for (const u of T.users.values()) {
      if (isAdmin(u)) throw new DbError('USERNAME_TAKEN', `Юзернейм @${username} уже занят.`, 409);
    }
  }

  if (email !== null) {
    email = normEmail(email);
    if (!EMAIL_RE.test(email)) throw new DbError('EMAIL_INVALID', 'Введите корректный адрес почты.');
    if (isEmailTaken(email)) throw new DbError('EMAIL_TAKEN', 'Эта почта уже зарегистрирована.', 409);
  }

  let pw = { salt: null, hash: null };
  if (password !== null) { validatePassword(password); pw = hashPassword(password); }

  const id = uid('usr');
  T.users.set(id, {
    id, username, display_name: displayName || username, bio,
    email: email || null,
    avatar_color: pick(), avatar: avatar || null,
    pw_salt: pw.salt, pw_hash: pw.hash, pw_changed_at: null,
    public_key: publicKey, last_seen: now(), online: 0,
    privacy_last_seen: 'everybody', privacy_calls: 'everybody', privacy_search: 1,
    msg_privacy: 'everybody', msg_price: MSG_PRICE_MIN,   // кто может писать в личку
    theme: 'dark', created_at: now(),
    /* Оформление профиля (Premium): цвет фона и фоновое эмодзи */
    profile_color: null, profile_emoji: null,
    /* Владелец получает золотую галочку сразу и без объяснений */
    is_admin: wantsAdmin ? 1 : 0, verified: wantsAdmin ? 2 : 0,
    silenced_until: null,
    is_bot: 0, coins: 0,
    premium_until: 0,                       // до какого момента активен Premium (0 — нет)
    premium_name_color: 1,                  // переливание цвета имени (1 — вкл)
    rating_xp: 0                           // опыт рейтинга (значок перед @username)
  });
  claimUsername(username, 'user', id);
  if (email) IDX.emails.set(low(email), id);
  createSavedMessages(id);                 // «Избранное» по умолчанию
  save();
  return getUser(id);
}

const getUser = (id) => T.users.get(id) || null;
function getUserByUsername(u) {
  const rec = IDX.usernames.get(low(String(u || '').replace(/^@/, '')));
  return rec && rec.kind === 'user' ? T.users.get(rec.id) : null;
}

/* ------------------------------------------------------------------ */
/*  ДАТА РОЖДЕНИЯ                                                      */
/* ------------------------------------------------------------------ */
const BIRTH_MIN_YEAR = 1900;
const birthMaxYear = () => new Date().getFullYear();

/* Храним как "ГГГГ-ММ-ДД". Пустая строка или null очищают поле. */
function validateBirthday(value) {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new DbError('BIRTHDAY_INVALID', 'Дата рождения указана неверно.');
  const y = +m[1], mo = +m[2], da = +m[3];
  if (y < BIRTH_MIN_YEAR || y > birthMaxYear()) {
    throw new DbError('BIRTHDAY_INVALID', `Год должен быть от ${BIRTH_MIN_YEAR} до ${birthMaxYear()}.`);
  }
  if (mo < 1 || mo > 12) throw new DbError('BIRTHDAY_INVALID', 'Неверный месяц.');
  const dim = new Date(y, mo, 0).getDate();
  if (da < 1 || da > dim) throw new DbError('BIRTHDAY_INVALID', 'Неверный день.');
  const dt = new Date(y, mo - 1, da);
  if (dt.getTime() > Date.now()) throw new DbError('BIRTHDAY_INVALID', 'Дата рождения не может быть в будущем.');
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/* Сегодня ли день рождения. 29 февраля в невисокосный год отмечаем 28-го. */
function isBirthdayToday(birthday, ref = new Date()) {
  if (!birthday) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthday);
  if (!m) return false;
  const mo = +m[2], da = +m[3];
  const curMo = ref.getMonth() + 1, curDa = ref.getDate();
  if (mo === curMo && da === curDa) return true;
  if (mo === 2 && da === 29 && curMo === 2 && curDa === 28) {
    const y = ref.getFullYear();
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return !leap;
  }
  return false;
}

/* Полных лет на сегодня */
function ageOf(birthday, ref = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthday || '');
  if (!m) return null;
  let age = ref.getFullYear() - +m[1];
  const before = (ref.getMonth() + 1) < +m[2]
    || ((ref.getMonth() + 1) === +m[2] && ref.getDate() < +m[3]);
  if (before) age--;
  return age >= 0 && age < 150 ? age : null;
}

function updateUser(id, patch = {}) {
  const u = T.users.get(id);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  const allowed = ['display_name', 'bio', 'theme', 'public_key',
    'privacy_last_seen', 'privacy_calls', 'privacy_search'];
  for (const k of allowed) if (k in patch) u[k] = patch[k];
  if ('birthday' in patch) u.birthday = validateBirthday(patch.birthday);
  /* Кто может писать в личку. Цену сообщения режем по допустимому коридору. */
  if ('msg_privacy' in patch) {
    const mode = String(patch.msg_privacy || 'everybody');
    u.msg_privacy = MSG_PRIVACY_MODES.includes(mode) ? mode : 'everybody';
  }
  if ('msg_price' in patch) {
    const p = Math.trunc(num(patch.msg_price));
    u.msg_price = Math.max(MSG_PRICE_MIN, Math.min(MSG_PRICE_MAX, p || MSG_PRICE_MIN));
  }
  /* Оформление профиля: цвет фона и фоновое эмодзи — только Premium */
  if ('profile_color' in patch) {
    const c = String(patch.profile_color || '').trim();
    if (c) {
      if (!premiumActive(u)) throw new DbError('PREMIUM_REQUIRED', 'Цвет профиля доступен с Kotogram Premium.', 403);
      if (!PROFILE_COLORS.includes(c)) throw new DbError('PROFILE_COLOR_INVALID', 'Такого цвета профиля нет.', 400);
      u.profile_color = c;
    } else {
      u.profile_color = null;
    }
  }
  if ('profile_emoji' in patch) {
    const e = cleanProfileEmoji(patch.profile_emoji);
    if (e) {
      if (!premiumActive(u)) throw new DbError('PREMIUM_REQUIRED', 'Фоновое эмодзи доступно с Kotogram Premium.', 403);
      u.profile_emoji = e;
    } else {
      u.profile_emoji = null;
    }
  }
  save();
  return u;
}

/* Берём первый графемный кластер — одно эмодзи, а не набор текста */
function cleanProfileEmoji(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let first = null;
  try {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s);
      const it = seg[Symbol.iterator]();
      const r = it.next();
      first = r.done ? null : r.value.segment;
    }
  } catch (_) {}
  if (!first) first = Array.from(s)[0];
  return first || null;
}

function changeUsername(id, username) {
  username = String(username || '').replace(/^@/, '');
  if (!USERNAME_RE.test(username)) throw new DbError('USERNAME_INVALID', 'Недопустимый юзернейм.');
  const u = T.users.get(id);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  if (low(u.username) !== low(username) && isUsernameTaken(username)) {
    throw new DbError('USERNAME_TAKEN', `@${username} уже занят.`, 409);
  }
  /* Нельзя «переехать» на служебное имя и стать владельцем задним числом.
     Сам владелец своё имя тоже не меняет — иначе потеряет права. */
  if (low(u.username) !== low(username) && isReservedUsername(username)) {
    throw new DbError('USERNAME_TAKEN', `@${username} уже занят.`, 409);
  }
  if (isAdmin(u) && low(username) !== ADMIN_USERNAME) {
    throw new DbError('ADMIN_USERNAME_LOCKED', 'Юзернейм владельца изменить нельзя.', 403);
  }
  releaseUsername(u.username);
  u.username = username;
  claimUsername(username, 'user', id);
  save();
  return u;
}

function setPresence(id, online) {
  const u = T.users.get(id);
  if (!u) return;
  /* Бот работает круглосуточно: офлайн он не уходит никогда */
  if (u.is_bot === 1) { u.online = 1; u.last_seen = now(); save(); return; }
  u.online = online ? 1 : 0; u.last_seen = now();
  /* Автокликер: онлайн — возобновляем начисление, офлайн — останавливаем */
  const g = T.game.get(id);
  if (g && g.up && g.up.auto > 0) {
    if (online) {
      g.auto_offline_at = 0;            // снова в сети — копим дальше
    } else {
      accrueAuto(g);                    // доначисляем до момента ухода
      g.auto_offline_at = now();        // и фиксируем: дальше не фармим
    }
  }
  save();
}

/** Вход по @username и паролю. */
function getUserByEmail(email) {
  const id = IDX.emails.get(low(String(email || '').trim()));
  return id ? T.users.get(id) : null;
}

function authenticate(login, password) {
  const raw = String(login || '').trim();
  const u = raw.includes('@') && EMAIL_RE.test(raw)
    ? getUserByEmail(raw)
    : getUserByUsername(raw);
  if (!u) throw new DbError('BAD_CREDENTIALS', 'Неверный юзернейм или пароль.', 401);
  if (!u.pw_hash) throw new DbError('NO_PASSWORD', 'У аккаунта не задан пароль.', 409);
  if (!verifyPassword(password, u.pw_salt, u.pw_hash)) {
    throw new DbError('BAD_CREDENTIALS', 'Неверный юзернейм или пароль.', 401);
  }
  /* Пароль верный, но аккаунт забанен — внутрь не пускаем, показываем котика */
  const notice = banNotice(u.id);
  if (notice) throw new DbError('ACCOUNT_BANNED', notice.reason, 403, { ban: notice });
  return u;
}

/** Регистрация: имя + @username + пароль + аватар (файл или буква). */
function register({ email, password, passwordRepeat, displayName, username, avatar, ownerKey = null }) {
  /* Шаг 1: почта и пароль */
  const mail = normEmail(email);
  if (!mail) throw new DbError('EMAIL_INVALID', 'Введите адрес почты.');
  if (!EMAIL_RE.test(mail) || mail.length > 190) {
    throw new DbError('EMAIL_INVALID', 'Введите корректный адрес почты, например name@gmail.com');
  }
  if (isEmailTaken(mail)) throw new DbError('EMAIL_TAKEN', 'Эта почта уже зарегистрирована.', 409);
  if (String(password) !== String(passwordRepeat)) {
    throw new DbError('PASSWORD_MISMATCH', 'Пароли не совпадают.');
  }
  validatePassword(password);

  /* Шаг 2: ник и юзернейм */
  if (!displayName || displayName.trim().length < 2) {
    throw new DbError('NAME_INVALID', 'Ник должен быть не короче 2 символов.');
  }
  const uname = String(username || '').replace(/^@/, '');
  if (!USERNAME_RE.test(uname)) {
    throw new DbError('USERNAME_INVALID', 'Юзернейм: 3–32 символа, латиница, цифры, «_».');
  }
  if (isUsernameTaken(uname)) throw new DbError('USERNAME_TAKEN', `Юзернейм @${uname} уже занят.`, 409);

  /* Шаг 3: аватар (необязательно) */
  return createUser({
    email: mail, username: uname, displayName: displayName.trim(),
    password, avatar: avatar || null, ownerKey
  });
}

const AVATAR_MAX_BYTES = 10 * 1024 * 1024;             // 10 МБ
const AVATAR_MIME = ['image/jpeg', 'image/png', 'image/webp'];
/* Анимированные аватары доступны только Premium-подписчикам */
const AVATAR_ANIMATED_MIME = ['image/gif', 'video/mp4', 'video/webm'];

/* Проверка аватара. Статичные картинки (JPG/PNG/WebP) — всем. GIF и видео —
   только Premium. Для анимированных обязателен статичный первый кадр,
   который показывается, когда подписка закончится (аватар «замирает»). */
function validateAvatar(avatar, { premium = false } = {}) {
  if (!avatar) return null;
  const s = String(avatar);
  const m = /^data:([a-z0-9.+/-]+);base64,([\s\S]+)$/i.exec(s);
  if (!m) throw new DbError('AVATAR_INVALID', 'Не удалось прочитать изображение.');
  const mime = m[1].toLowerCase();
  const animated = AVATAR_ANIMATED_MIME.includes(mime);
  if (animated && !premium) {
    throw new DbError('AVATAR_PREMIUM', 'Анимированные аватары доступны только с Kotogram Premium.');
  }
  if (!animated && !AVATAR_MIME.includes(mime)) {
    throw new DbError('AVATAR_TYPE', 'Подойдёт JPG, PNG или WebP.');
  }
  const bytes = Math.floor(m[2].replace(/=+$/, '').length * 3 / 4);
  if (bytes > AVATAR_MAX_BYTES) throw new DbError('AVATAR_TOO_BIG', 'Изображение больше 10 МБ.');
  return s;
}

function setAvatar(id, avatar, frame = null) {
  const u = T.users.get(id);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  const animated = String(avatar || '').startsWith('data:image/gif') || String(avatar || '').startsWith('data:video/');
  u.avatar = validateAvatar(avatar, { premium: animated ? premiumActive(u) : false });
  /* Статичный кадр нужен только анимированному аватару: без него при
     истечении подписки нечего показать. Для обычного фото кадр не храним. */
  u.avatar_frame = animated ? (frame ? validateAvatar(frame) : null) : null;
  save();
  return u;
}

/* Пароль можно менять не чаще раза в сутки — защита от спама сменой */
const PASSWORD_COOLDOWN = 24 * 3600;

/** Сколько секунд осталось до следующей разрешённой смены (0 — можно менять). */
function passwordCooldownLeft(id) {
  const u = T.users.get(id);
  if (!u || !u.pw_changed_at) return 0;
  const left = PASSWORD_COOLDOWN - (now() - u.pw_changed_at);
  return left > 0 ? left : 0;
}

/** Состояние пароля для окна настроек (сам пароль наружу не отдаём никогда). */
function passwordInfo(id) {
  const u = T.users.get(id);
  const left = passwordCooldownLeft(id);
  return {
    hasPassword: !!(u && u.pw_hash),
    changedAt: u?.pw_changed_at || null,
    cooldownLeft: left,
    cooldownUntil: left ? now() + left : null,
    canChange: left === 0
  };
}

function changePassword(id, oldPassword, newPassword, repeatPassword) {
  const u = T.users.get(id);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);

  /* Кулдаун проверяем до всего остального, чтобы не подбирать пароль перебором */
  const left = passwordCooldownLeft(id);
  if (left > 0) {
    const hours = Math.ceil(left / 3600);
    throw new DbError('PASSWORD_COOLDOWN',
      `Пароль можно менять раз в 24 часа. Попробуйте через ${hours} ч.`, 429, { retryAfter: left });
  }

  if (u.pw_hash && !verifyPassword(oldPassword, u.pw_salt, u.pw_hash)) {
    throw new DbError('BAD_CREDENTIALS', 'Текущий пароль неверен.', 401);
  }
  /* Повтор сверяем строго, если он передан */
  if (repeatPassword !== undefined && String(newPassword) !== String(repeatPassword)) {
    throw new DbError('PASSWORD_MISMATCH', 'Новые пароли не совпадают.');
  }
  validatePassword(newPassword);
  if (u.pw_hash && verifyPassword(newPassword, u.pw_salt, u.pw_hash)) {
    throw new DbError('PASSWORD_SAME', 'Новый пароль совпадает с текущим.');
  }

  const pw = hashPassword(newPassword);
  u.pw_salt = pw.salt; u.pw_hash = pw.hash; u.pw_changed_at = now();
  save();
  return u;
}

/** Публичное представление (без хеша пароля). */
function publicUser(u) {
  if (!u) return null;
  const { pw_hash, pw_salt, ...safe } = u;
  /* Наружу отдаём только факт наличия пароля, не сам пароль и не его длину */
  safe.has_password = !!pw_hash;
  safe.is_admin = isAdmin(u);
  safe.is_bot = u.is_bot === 1;
  safe.is_premium = premiumActive(u);
  safe.premium_until = u.premium_until || 0;
  safe.premium_name_color = u.premium_name_color === 1;
  safe.avatar_frame = u.avatar_frame || null;
  safe.coins = u.coins || 0;
  safe.verified = u.verified || 0;
  /* Рейтинг виден всем, включая самого владельца профиля */
  safe.rating = ratingBadge(u.id);
  const left = silencedLeft(u.id);
  safe.silenced_left = left || 0;
  return safe;
}

/** Смена почты. */
function changeEmail(id, email) {
  const u = T.users.get(id);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  const mail = String(email || '').trim();
  if (!EMAIL_RE.test(mail)) throw new DbError('EMAIL_INVALID', 'Введите корректный адрес почты.');
  const owner = IDX.emails.get(low(mail));
  if (owner && owner !== id) throw new DbError('EMAIL_TAKEN', 'Эта почта уже зарегистрирована.', 409);
  if (u.email) IDX.emails.delete(low(u.email));
  u.email = mail; IDX.emails.set(low(mail), id); save();
  return u;
}

/* ------------------------------------------------------------------ */
/*  УЧАСТНИКИ                                                          */
/* ------------------------------------------------------------------ */
const mkey = (chatId, userId) => `${chatId}|${userId}`;
const isMember = (chatId, userId) => T.members.has(mkey(chatId, userId));
const memberCount = (chatId) => (IDX.chatMembers.get(chatId)?.size) || 0;
const memberIdsOf = (chatId) => [...(IDX.chatMembers.get(chatId) || [])];
const getRole = (chatId, userId) => T.members.get(mkey(chatId, userId))?.role || null;
const isChatAdmin = (chatId, userId) => ['owner', 'admin'].includes(getRole(chatId, userId));

/* Набор реакций, который автоматически получает каждый пост канала */
const CHANNEL_REACTIONS = ['❤️', '👍', '👎', '💩', '🎉'];

/* Палитра оформления канала: название, ссылки и цитаты красятся этим цветом */
const CHANNEL_STYLES = [
  { id: 'blue',      name: 'Синий',       color: '#3390EC' },
  { id: 'green',     name: 'Зелёный',     color: '#4DB05F' },
  { id: 'orange',    name: 'Оранжевый',   color: '#E5A03D' },
  { id: 'red',       name: 'Красный',     color: '#E4574C' },
  { id: 'violet',    name: 'Фиолетовый',  color: '#A695E7' },
  { id: 'teal',      name: 'Бирюзовый',   color: '#6EC9CB' },
  { id: 'pink',      name: 'Розовый',     color: '#EE7AAE' },
  { id: 'indigo',    name: 'Индиго',      color: '#5B6ABF' },
  { id: 'lime',      name: 'Лаймовый',    color: '#7BC862' },
  { id: 'amber',     name: 'Янтарный',    color: '#D98C2B' },
  { id: 'coral',     name: 'Коралловый',  color: '#E17076' },
  { id: 'purple',    name: 'Пурпурный',   color: '#8E7CE0' },
  { id: 'cyan',      name: 'Голубой',     color: '#45B6C4' },
  { id: 'magenta',   name: 'Малиновый',   color: '#D4589C' }
];
const styleColor = (id) => CHANNEL_STYLES.find(s => s.id === id)?.color || CHANNEL_STYLES[0].color;

function addMemberRaw(chatId, userId, role) {
  T.members.set(mkey(chatId, userId), {
    chat_id: chatId, user_id: userId, role, muted: 0, pinned: 0, unread: 0,
    joined_at: now()
  });
  setAdd(IDX.chatMembers, chatId, userId);
  setAdd(IDX.userChats, userId, chatId);
}

function addMember(chatId, userId, role = 'member') {
  const chat = T.chats.get(chatId);
  if (!chat) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (!T.users.has(userId)) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  if (isMember(chatId, userId)) return { ok: true, already: true };
  if (chat.type === 'group' && memberCount(chatId) >= memberLimitFor(chat)) {
    throw new DbError('GROUP_MEMBER_LIMIT_REACHED', `Лимит группы — ${memberLimitFor(chat)} участников.`, 409);
  }
  addMemberRaw(chatId, userId, chat.type === 'channel' ? 'subscriber' : role);
  save();
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/*  УЧАСТНИКИ, РОЛИ И ТАЙМ-АУТЫ                                        */
/*  Владелец: может всё. Администратор: только тайм-ауты.              */
/* ------------------------------------------------------------------ */
const ROLE_RANK = { owner: 3, admin: 2, member: 1, subscriber: 1 };
const rankOf = (chatId, userId) => ROLE_RANK[getRole(chatId, userId)] || 0;

/* Разрешённые сроки тайм-аута в секундах */
const TIMEOUT_OPTIONS = [60, 300, 600, 3600];

/** Действует ли тайм-аут прямо сейчас. Истёкший снимаем сразу. */
function mutedUntil(chatId, userId) {
  const m = T.members.get(mkey(chatId, userId));
  if (!m || !m.muted_until) return 0;
  if (m.muted_until <= now()) {
    m.muted_until = 0; m.muted_by = null;
    save();
    return 0;
  }
  return m.muted_until;
}

/** Список участников: роль, тайм-аут и данные профиля. */
/** Только идентификаторы участников — для рассылки событий сокетов. */
function listMemberIds(chatId) {
  return [...(IDX.chatMembers.get(chatId) || new Set())];
}

function listMembers(chatId) {
  const ids = IDX.chatMembers.get(chatId) || new Set();
  const out = [];
  for (const userId of ids) {
    const u = T.users.get(userId);
    if (!u) continue;
    const m = T.members.get(mkey(chatId, userId));
    out.push({
      id: u.id, display_name: u.display_name, username: u.username,
      avatar: u.avatar || null, avatar_frame: u.avatar_frame || null,
      avatar_color: u.avatar_color,
      online: u.online ? 1 : 0, last_seen: u.last_seen || null,
      verified: u.verified || 0, is_admin: isAdmin(u),
      premium: premiumActive(u),
      name_color: u.premium_name_color === 1,
      role: m?.role || 'member',
      joined_at: m?.joined_at || 0,
      muted_until: mutedUntil(chatId, userId),
      muted_by: m?.muted_by || null
    });
  }
  /* Владелец сверху, затем администраторы, дальше по алфавиту */
  out.sort((a, b) =>
    (ROLE_RANK[b.role] || 0) - (ROLE_RANK[a.role] || 0) ||
    String(a.display_name).localeCompare(String(b.display_name), 'ru'));
  return out;
}

/** Смена роли. Только владелец, и только между member и admin. */
function setMemberRole(chatId, actorId, targetId, role) {
  const chat = T.chats.get(chatId);
  if (!chat) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (getRole(chatId, actorId) !== 'owner') {
    throw new DbError('FORBIDDEN', 'Права выдаёт только владелец.', 403);
  }
  if (!isMember(chatId, targetId)) throw new DbError('USER_NOT_FOUND', 'Участник не найден.', 404);
  if (actorId === targetId) throw new DbError('SELF_ROLE', 'Нельзя изменить свою роль.');
  if (!['admin', 'member'].includes(role)) throw new DbError('ROLE_INVALID', 'Неизвестная роль.');
  if (getRole(chatId, targetId) === 'owner') {
    throw new DbError('FORBIDDEN', 'Владельца нельзя понизить.', 403);
  }
  const m = T.members.get(mkey(chatId, targetId));
  m.role = role;
  save();
  return { ok: true, role };
}

/** Исключение из группы. Только владелец. */
function kickMember(chatId, actorId, targetId) {
  const chat = T.chats.get(chatId);
  if (!chat) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (getRole(chatId, actorId) !== 'owner') {
    throw new DbError('FORBIDDEN', 'Исключать может только владелец.', 403);
  }
  if (!isMember(chatId, targetId)) throw new DbError('USER_NOT_FOUND', 'Участник не найден.', 404);
  if (actorId === targetId) throw new DbError('SELF_KICK', 'Нельзя исключить себя.');
  if (getRole(chatId, targetId) === 'owner') {
    throw new DbError('FORBIDDEN', 'Владельца нельзя исключить.', 403);
  }
  removeMember(chatId, targetId);
  return { ok: true };
}

/** Тайм-аут: владелец и администратор. Администратор не трогает равных и старших. */
function muteMember(chatId, actorId, targetId, seconds) {
  const chat = T.chats.get(chatId);
  if (!chat) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  const actorRank = rankOf(chatId, actorId);
  if (actorRank < ROLE_RANK.admin) {
    throw new DbError('FORBIDDEN', 'Недостаточно прав.', 403);
  }
  if (!isMember(chatId, targetId)) throw new DbError('USER_NOT_FOUND', 'Участник не найден.', 404);
  if (actorId === targetId) throw new DbError('SELF_MUTE', 'Нельзя выдать тайм-аут себе.');
  /* Администратор не может заглушить владельца или другого администратора */
  if (rankOf(chatId, targetId) >= actorRank) {
    throw new DbError('FORBIDDEN', 'Нельзя выдать тайм-аут этому участнику.', 403);
  }
  const secs = Number(seconds);
  if (!TIMEOUT_OPTIONS.includes(secs)) throw new DbError('TIMEOUT_INVALID', 'Недопустимый срок.');
  const m = T.members.get(mkey(chatId, targetId));
  m.muted_until = now() + secs;
  m.muted_by = actorId;
  save();
  return { ok: true, muted_until: m.muted_until, seconds: secs };
}

/** Досрочное снятие тайм-аута. */
function unmuteMember(chatId, actorId, targetId) {
  if (rankOf(chatId, actorId) < ROLE_RANK.admin) {
    throw new DbError('FORBIDDEN', 'Недостаточно прав.', 403);
  }
  const m = T.members.get(mkey(chatId, targetId));
  if (!m) throw new DbError('USER_NOT_FOUND', 'Участник не найден.', 404);
  m.muted_until = 0; m.muted_by = null;
  save();
  return { ok: true };
}

function removeMember(chatId, userId) {
  T.members.delete(mkey(chatId, userId));
  IDX.chatMembers.get(chatId)?.delete(userId);
  IDX.userChats.get(userId)?.delete(chatId);
  save();
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/*  ЧАТЫ                                                               */
/* ------------------------------------------------------------------ */
const getChat = (id) => {
  const c = T.chats.get(id);
  if (!c) return null;
  return {
    ...c,
    members_count: memberCount(id),
    /* Эффективный лимит: у владельца с Premium группа вмещает +100 участников */
    member_limit: c.type === 'group' ? memberLimitFor(c) : (c.member_limit || 0),
    about: c.about || '',
    style: c.style || 'blue',
    style_color: c.type === 'channel' ? styleColor(c.style) : null
  };
};

function getOrCreatePrivateChat(a, b) {
  if (a === b) return createSavedMessages(a);
  const ua = getUser(a), ub = getUser(b);
  if (!ua || !ub) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);

  for (const chatId of IDX.userChats.get(a) || []) {
    const c = T.chats.get(chatId);
    if (c?.type === 'private' && isMember(chatId, b)) return chatId;
  }
  const id = uid('chat');
  T.chats.set(id, {
    id, type: 'private', title: `${ua.display_name} ↔ ${ub.display_name}`, username: null,
    about: '', avatar_color: ub.avatar_color, is_public: 0, owner_id: null,
    member_limit: 2, created_at: now()
  });
  addMemberRaw(id, a, 'member'); addMemberRaw(id, b, 'member');
  save();
  return id;
}

function createGroup({ ownerId, title, about = '', memberIds = [], isPublic = false, username = null, avatar = null }) {
  if (!title || String(title).trim().length < 2) throw new DbError('TITLE_INVALID', 'Название группы слишком короткое.');
  /* Лимит проверяется по ЗАПРОШЕННОМУ списку (до отсева несуществующих ID),
     иначе клиент мог бы «протащить» заявку на 500 участников. */
  const requested = [...new Set([ownerId, ...memberIds])];
  const createLimit = groupLimitForUser(ownerId);
  if (requested.length > createLimit) {
    throw new DbError('GROUP_MEMBER_LIMIT_REACHED', `Максимальный размер группы — ${createLimit} участников.`, 409);
  }
  const unique = requested.filter(id => T.users.has(id));
  if (username) {
    username = String(username).replace(/^@/, '');
    if (!USERNAME_RE.test(username)) throw new DbError('USERNAME_INVALID', 'Недопустимая ссылка группы.');
    if (isUsernameTaken(username)) throw new DbError('USERNAME_TAKEN', `@${username} уже занят.`, 409);
  }
  const id = uid('chat');
  T.chats.set(id, {
    id, type: 'group', title: String(title).trim(), username: username || null, about,
    avatar: validateAvatar(avatar), avatar_color: pick(), is_public: isPublic ? 1 : 0, owner_id: ownerId,
    member_limit: createLimit, created_at: now()
  });
  if (username) claimUsername(username, 'chat', id);
  addMemberRaw(id, ownerId, 'owner');
  unique.filter(u => u !== ownerId).forEach(u => addMemberRaw(id, u, 'member'));
  save();
  return getChat(id);
}

function createChannel({ ownerId, title, about = '', username = null, isPublic = true, avatar = null }) {
  if (!title || String(title).trim().length < 2) throw new DbError('TITLE_INVALID', 'Название канала слишком короткое.');
  if (username) {
    username = String(username).replace(/^@/, '');
    if (!USERNAME_RE.test(username)) throw new DbError('USERNAME_INVALID', 'Недопустимая ссылка канала.');
    if (isUsernameTaken(username)) throw new DbError('USERNAME_TAKEN', `@${username} уже занят.`, 409);
  }
  const id = uid('chat');
  T.chats.set(id, {
    id, type: 'channel', title: String(title).trim(), username: username || null, about,
    avatar: validateAvatar(avatar), avatar_color: pick(), is_public: isPublic ? 1 : 0, owner_id: ownerId,
    member_limit: 0, created_at: now()
  });
  if (username) claimUsername(username, 'chat', id);
  addMemberRaw(id, ownerId, 'owner');
  save();
  return getChat(id);
}


/* ------------------------------------------------------------------ */
/*  РЕАКЦИИ                                                            */
/* ------------------------------------------------------------------ */
const rkey = (msgId, emoji, userId) => `${msgId}|${emoji}|${userId}`;

/* Сводка реакций по сообщению: счётчик и отметка «я голосовал» */
function reactionsOf(msgId, viewerId = null) {
  const m = T.messages.get(msgId);
  if (!m || !Array.isArray(m.reactions) || !m.reactions.length) return [];
  return m.reactions.map(emoji => {
    let count = 0, mine = false;
    for (const key of T.reactions.keys()) {
      if (!key.startsWith(`${msgId}|${emoji}|`)) continue;
      count++;
      if (viewerId && key === rkey(msgId, emoji, viewerId)) mine = true;
    }
    /* Автор поста ставит первую реакцию — счётчик стартует с 1, а не с нуля */
    return { emoji, count: count + 1, mine };
  });
}

/* Переключение реакции: повторное нажатие снимает голос */
function toggleReaction(msgId, userId, emoji) {
  const m = T.messages.get(msgId);
  if (!m) throw new DbError('MESSAGE_NOT_FOUND', 'Сообщение не найдено.', 404);
  if (!Array.isArray(m.reactions) || !m.reactions.includes(emoji)) {
    throw new DbError('REACTION_INVALID', 'Такой реакции нет у этого поста.');
  }
  const key = rkey(msgId, emoji, userId);
  if (T.reactions.has(key)) T.reactions.delete(key);
  else {
    /* Без Premium — один голос на пост: снимаем прошлый выбор пользователя.
       С Premium можно ставить несколько реакций на один пост сразу. */
    const u = T.users.get(userId);
    if (!(u && premiumActive(u))) {
      for (const e of m.reactions) T.reactions.delete(rkey(msgId, e, userId));
    }
    T.reactions.set(key, { at: now() });
  }
  save();
  return reactionsOf(msgId, userId);
}

/* ------------------------------------------------------------------ */
/*  ПРОСМОТРЫ                                                          */
/*  Один пользователь = один просмотр за 24 часа. Уход из канала и      */
/*  повторный вход счётчик не накручивают.                              */
/* ------------------------------------------------------------------ */
const VIEW_WINDOW = 24 * 3600;

function registerView(msgId, userId) {
  const m = T.messages.get(msgId);
  if (!m) return null;
  const key = `${msgId}|${userId}`;
  const prev = T.views.get(key);
  const t = now();
  if (prev && t - prev.at < VIEW_WINDOW) return m.views || 0;   // окно ещё не истекло
  T.views.set(key, { at: t });
  m.views = (m.views || 0) + 1;

  /* Рейтинг: владелец канала получает опыт за каждую сотню просмотров,
     набранных постами канала за всё время. Счётчик копим в самом чате —
     пересчитывать все сообщения на каждый просмотр слишком дорого. */
  const chat = T.chats.get(m.chat_id);
  if (chat && chat.type === 'channel') {
    chat.views_total = Math.max(0, Math.floor(Number(chat.views_total) || 0)) + 1;
    awardChannelViews(chat);
  }

  save();
  return m.views;
}

/* Массовая отметка при открытии канала */
function registerViews(chatId, userId, msgIds) {
  const out = [];
  for (const id of msgIds || []) {
    const m = T.messages.get(id);
    if (!m || m.chat_id !== chatId) continue;
    const before = m.views || 0;
    const after = registerView(id, userId);
    if (after !== before) out.push({ id, views: after });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  ЗАКРЕПЛЁННЫЕ СООБЩЕНИЯ                                             */
/*                                                                     */
/*  Закреп общий для всего чата: его видят все участники, группа или   */
/*  подписчики канала. Список живёт в самом чате (chat.pinned) — это    */
/*  массив id сообщений, свежие впереди.                                */
/*                                                                     */
/*  Разница по типам чата:                                              */
/*    • канал — держим ровно ОДИН закреп: новый пост вытесняет старый;  */
/*    • личка и группа — список до PIN_LIMIT штук.                      */
/* ------------------------------------------------------------------ */
const PIN_LIMIT = 50;

/** Кто вправе закреплять: в личке — оба, в группе и канале — админы. */
function canPin(chat, userId) {
  if (!chat) return false;
  if (chat.type === 'saved') return true;              // «Избранное» — сам себе хозяин
  if (chat.type === 'private') return isMember(chat.id, userId);
  return isChatAdmin(chat.id, userId);                 // группа и канал
}

/** Массив id закреплённых, всегда валидный: битые ссылки отсеиваем. */
function pinnedIds(chat) {
  if (!chat || !Array.isArray(chat.pinned)) return [];
  const seen = new Set();
  const out = [];
  for (const id of chat.pinned) {
    if (typeof id !== 'string' || seen.has(id)) continue;
    const m = T.messages.get(id);
    /* Сообщение могли удалить — такой закреп молча пропадает */
    if (!m || m.chat_id !== chat.id) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Список закреплённых сообщений для показа: свежие сверху. */
function listPinned(chatId, viewerId) {
  const chat = T.chats.get(chatId);
  if (!chat) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (!isMember(chatId, viewerId)) {
    throw new DbError('FORBIDDEN', 'Вы не участник этого чата.', 403);
  }
  const ids = pinnedIds(chat);
  /* Подчистим список, если что-то отвалилось вместе с удалёнными записями */
  if (ids.length !== (chat.pinned || []).length) { chat.pinned = ids; save(); }
  return {
    chatId,
    can_pin: canPin(chat, viewerId),
    single: chat.type === 'channel',
    items: ids.map((id) => hydrate(T.messages.get(id), viewerId))
  };
}

/**
 * Закрепить сообщение. Возвращает состояние закрепа целиком, чтобы клиент
 * не собирал его по кусочкам. В канале вытесняется прошлый пост.
 */
function pinMessage(msgId, userId) {
  const m = T.messages.get(msgId);
  if (!m) throw new DbError('MESSAGE_NOT_FOUND', 'Сообщение не найдено.', 404);
  const chat = T.chats.get(m.chat_id);
  if (!chat) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (!isMember(chat.id, userId)) {
    throw new DbError('FORBIDDEN', 'Вы не участник этого чата.', 403);
  }
  if (!canPin(chat, userId)) {
    throw new DbError('FORBIDDEN', 'Закреплять сообщения может только администратор.', 403);
  }
  /* Служебные записи (звонки, модерация, подарки) закреплять незачем */
  if (m.kind === 'system') {
    throw new DbError('PIN_NOT_ALLOWED', 'Служебные записи закрепить нельзя.', 400);
  }

  const ids = pinnedIds(chat);
  const already = ids.includes(msgId);
  let unpinned = [];

  if (chat.type === 'channel') {
    /* Канал: держим ровно один закреп — прошлый пост открепляется сам */
    unpinned = ids.filter((id) => id !== msgId);
    chat.pinned = [msgId];
  } else {
    if (already) {
      /* Повторный закреп того же — просто поднимаем его наверх */
      chat.pinned = [msgId, ...ids.filter((id) => id !== msgId)];
    } else {
      if (ids.length >= PIN_LIMIT) {
        throw new DbError('PIN_LIMIT', `Больше ${PIN_LIMIT} закреплённых сообщений быть не может.`, 409);
      }
      chat.pinned = [msgId, ...ids];
    }
  }
  save();
  return {
    chatId: chat.id, msgId, unpinned, already,
    single: chat.type === 'channel',
    count: chat.pinned.length,
    message: hydrate(m, userId)
  };
}

/** Открепить одно сообщение. */
function unpinMessage(msgId, userId) {
  const m = T.messages.get(msgId);
  if (!m) throw new DbError('MESSAGE_NOT_FOUND', 'Сообщение не найдено.', 404);
  const chat = T.chats.get(m.chat_id);
  if (!chat) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (!canPin(chat, userId)) {
    throw new DbError('FORBIDDEN', 'Откреплять сообщения может только администратор.', 403);
  }
  const ids = pinnedIds(chat);
  if (!ids.includes(msgId)) {
    throw new DbError('NOT_PINNED', 'Это сообщение не закреплено.', 409);
  }
  chat.pinned = ids.filter((id) => id !== msgId);
  save();
  return { chatId: chat.id, msgId, count: chat.pinned.length };
}

/** Открепить всё разом. */
function unpinAll(chatId, userId) {
  const chat = T.chats.get(chatId);
  if (!chat) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (!canPin(chat, userId)) {
    throw new DbError('FORBIDDEN', 'Откреплять сообщения может только администратор.', 403);
  }
  const ids = pinnedIds(chat);
  chat.pinned = [];
  save();
  return { chatId, unpinned: ids, count: 0 };
}

/* ------------------------------------------------------------------ */
/*  КОТОКОИН-РЕАКЦИИ НА ПОСТЫ КАНАЛА                                   */
/*  Подписчик отправляет автору поста от 1 до 10 000 котокоинов СО      */
/*  СВОЕГО СЧЁТА АККАУНТА (u.coins). Игровой баланс KotoCLICKER здесь   */
/*  не участвует: сперва выводят коины из игры, потом дарят.            */
/*  Деньги попадают на счёт КАНАЛА, а не сразу владельцу: забрать их    */
/*  он может только через «Монетизацию».                                */
/* ------------------------------------------------------------------ */
const COIN_REACT_MIN = 1;
const COIN_REACT_MAX = 10000;
/* Границы вывода средств канала владельцем */
const CHAN_WITHDRAW_MIN = 100;
const CHAN_WITHDRAW_MAX = 100000;
const CHAN_WITHDRAW_DELAY = 5;      // секунд «в пути», как в кликере

const crkey = (msgId, userId) => `${msgId}|${userId}`;

/* Целое число в заданных границах. Массив [50] тоже приводится Number()
   к 50, поэтому проверяем сам тип аргумента, а не результат приведения. */
function intInRange(raw, min, max, what = 'Сумма') {
  const okType = typeof raw === 'number'
    || (typeof raw === 'string' && /^\d{1,9}$/.test(String(raw).trim()));
  if (!okType) throw new DbError('AMOUNT_INVALID', `${what} указана неверно.`, 400);
  const v = Math.floor(Number(raw));
  if (!Number.isFinite(v)) throw new DbError('AMOUNT_INVALID', `${what} указана неверно.`, 400);
  if (v < min) throw new DbError('AMOUNT_MIN', `Минимум — ${min} Kotocoin.`, 400);
  if (v > max) throw new DbError('AMOUNT_MAX', `Максимум — ${max} Kotocoin.`, 400);
  return v;
}

/** Сводка котокоин-реакций поста: сколько всего, от скольких людей
 *  и сколько отправил лично смотрящий. */
function coinReactionsOf(msgId, viewerId = null) {
  let total = 0, count = 0, mine = 0;
  const prefix = `${msgId}|`;
  for (const [k, v] of T.coinReacts) {
    if (!k.startsWith(prefix)) continue;
    const amount = Math.max(0, Math.floor(num(v?.amount)));
    if (!amount) continue;
    total += amount; count++;
    if (viewerId && k === crkey(msgId, viewerId)) mine = amount;
  }
  return { total, count, mine };
}

/** Запись в историю канала: приход доната или вывод владельцем. */
/* Продолжаем нумерацию после перезапуска, иначе новые записи получили бы
   номера меньше старых и порядок истории перевернулся бы. */
let chanOpSeq = [...T.chanOps.values()].reduce((m, o) => Math.max(m, Number(o?.n) || 0), 0);
function logChanOp(chatId, kind, amount, note = '', extra = {}) {
  const sum = Math.trunc(num(amount));
  if (!sum) return null;
  const id = uid('cop');
  /* Время хранится в секундах, и несколько операций легко попадают в одну
     и ту же секунду. Порядковый номер задаёт устойчивый порядок: без него
     свежий вывод мог оказаться в истории ниже давнего доната. */
  T.chanOps.set(id, {
    id, chat_id: chatId, kind, amount: sum,
    note: String(note || ''), at: now(), n: ++chanOpSeq, ...extra
  });
  /* История не растёт бесконечно: держим последние 500 записей на канал */
  const mine = [...T.chanOps.values()].filter(o => o.chat_id === chatId);
  if (mine.length > 500) {
    mine.sort((a, b) => a.at - b.at || (a.n || 0) - (b.n || 0)).slice(0, mine.length - 500)
      .forEach(o => T.chanOps.delete(o.id));
  }
  return id;
}

/**
 * Отправить котокоины в поддержку поста канала.
 * Повторная отправка не заменяет прошлую, а СУММИРУЕТСЯ: человек мог
 * поддержать дважды, и обнулять первый донат было бы воровством.
 */
function sendCoinReaction(msgId, userId, amountRaw) {
  const m = T.messages.get(msgId);
  if (!m) throw new DbError('MESSAGE_NOT_FOUND', 'Сообщение не найдено.', 404);
  const chat = T.chats.get(m.chat_id);
  if (!chat || chat.type !== 'channel') {
    throw new DbError('NOT_CHANNEL', 'Котокоин-реакции работают только в каналах.', 400);
  }
  if (!isMember(chat.id, userId)) {
    throw new DbError('FORBIDDEN', 'Сначала подпишитесь на канал.', 403);
  }
  const amount = intInRange(amountRaw, COIN_REACT_MIN, COIN_REACT_MAX, 'Количество котокоинов');

  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  /* Владелец своему же каналу платить не может: это перекладывание
     из кармана в карман, которое накручивало бы статистику дохода. */
  if (String(chat.owner_id) === String(userId)) {
    throw new DbError('OWN_CHANNEL', 'Нельзя поддержать собственный канал.', 400);
  }
  /* ТОЛЬКО счёт аккаунта. Игровой баланс кликера не трогаем. */
  const coins = Math.max(0, Math.floor(num(u.coins)));
  if (coins < amount) {
    throw new DbError('NOT_ENOUGH',
      `Не хватает ${amount - coins} Kotocoin на счёте. Выведите коины из KotoCLICKER.`, 409);
  }
  u.coins = coins - amount;

  const key = crkey(msgId, userId);
  const prev = T.coinReacts.get(key);
  T.coinReacts.set(key, {
    amount: Math.max(0, Math.floor(num(prev?.amount))) + amount,
    at: now()
  });

  /* Счёт канала: заработано всего и доступно к выводу */
  chat.coins = Math.max(0, Math.floor(num(chat.coins))) + amount;
  chat.coins_total = Math.max(0, Math.floor(num(chat.coins_total))) + amount;

  logGameOp(userId, 'coin-react', -amount, `Реакция в канале «${chat.title}»`);
  logChanOp(chat.id, 'donate', amount,
    `Реакция от ${u.display_name}`, { msg_id: msgId, user_id: userId });

  /* Рейтинг: поддержка поста от 10 котокоинов приносит опыт отправителю */
  const xp = amount >= RATING.SPEND_MIN
    ? addRatingXp(userId, RATING.XP_SPEND, 'spend')
    : null;

  save();

  return {
    msgId, chatId: chat.id, amount,
    coins: u.coins,
    rating: xp ? ratingLevel(u.rating_xp) : null,
    summary: coinReactionsOf(msgId, userId),
    owner_id: chat.owner_id, channel_title: chat.title,
    from: { id: u.id, display_name: u.display_name, username: u.username }
  };
}

/* ------------------------------------------------------------------ */
/*  МОНЕТИЗАЦИЯ КАНАЛА                                                 */
/*  Видит и пользуется ТОЛЬКО владелец канала.                          */
/* ------------------------------------------------------------------ */
const DAY = 86400;

function ownedChannel(chatId, userId) {
  const c = T.chats.get(chatId);
  if (!c || c.type !== 'channel') throw new DbError('CHAT_NOT_FOUND', 'Канал не найден.', 404);
  if (String(c.owner_id) !== String(userId)) {
    throw new DbError('FORBIDDEN', 'Монетизация доступна только владельцу канала.', 403);
  }
  return c;
}

/** Показатели канала: просмотры и доход за всё время плюс ряд по дням. */
function channelStats(chatId, userId, days = 14) {
  const c = ownedChannel(chatId, userId);
  const ids = IDX.chatMessages.get(chatId) || [];
  const posts = ids.map(i => T.messages.get(i)).filter(Boolean);
  const postIds = new Set(posts.map(m => m.id));

  const viewsTotal = posts.reduce((s, m) => s + Math.max(0, Math.floor(num(m.views))), 0);
  let reactCount = 0;
  for (const k of T.coinReacts.keys()) if (postIds.has(k.split('|')[0])) reactCount++;

  /* Ряд по дням строим по НАСТОЯЩИМ отметкам: просмотры — из журнала
     T.views, доход — из операций канала. Ничего не выдумываем. */
  const span = Math.max(2, Math.min(60, Math.floor(num(days)) || 14));
  const t = now();
  const startOfDay = (ts) => {
    const d = new Date(ts * 1000);
    d.setHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  };
  const today = startOfDay(t);
  const series = [];
  for (let i = span - 1; i >= 0; i--) {
    series.push({ at: today - i * DAY, views: 0, coins: 0 });
  }
  const idxOf = (ts) => {
    const d = startOfDay(ts);
    const i = span - 1 - Math.round((today - d) / DAY);
    return (i >= 0 && i < span) ? i : -1;
  };

  for (const [k, v] of T.views) {
    if (!postIds.has(k.split('|')[0])) continue;
    const i = idxOf(num(v?.at));
    if (i >= 0) series[i].views++;
  }
  const ops = [...T.chanOps.values()]
    .filter(o => o.chat_id === chatId)
    .sort((a, b) => b.at - a.at || (b.n || 0) - (a.n || 0));
  for (const o of ops) {
    if (o.kind !== 'donate') continue;
    const i = idxOf(o.at);
    if (i >= 0) series[i].coins += o.amount;
  }

  /* Тренд: вторая половина отрезка против первой. Так стрелка показывает
     направление, а не случайный скачок одного дня. */
  const half = Math.floor(span / 2);
  const sum = (from, to, key) => series.slice(from, to).reduce((s, p) => s + p[key], 0);
  const trend = (key) => {
    const a = sum(0, half, key), b = sum(half, span, key);
    if (a === 0 && b === 0) return { dir: 0, percent: 0 };
    if (a === 0) return { dir: 1, percent: 100 };
    const percent = Math.round(((b - a) / a) * 100);
    return { dir: percent === 0 ? 0 : (percent > 0 ? 1 : -1), percent };
  };

  return {
    chat: { id: c.id, title: c.title, username: c.username || null },
    coins: Math.max(0, Math.floor(num(c.coins))),
    earned: Math.max(0, Math.floor(num(c.coins_total))),
    withdrawn: Math.max(0, Math.floor(num(c.coins_withdrawn))),
    views: viewsTotal, posts: posts.length, reactions: reactCount,
    subscribers: memberCount(chatId),
    series,
    trendViews: trend('views'),
    trendCoins: trend('coins'),
    ops: ops.slice(0, 40),
    limits: { min: CHAN_WITHDRAW_MIN, max: CHAN_WITHDRAW_MAX, delay: CHAN_WITHDRAW_DELAY }
  };
}

/** Вывод средств канала на счёт аккаунта владельца: от 100 до 100 000. */
function channelWithdraw(chatId, userId, amountRaw) {
  const c = ownedChannel(chatId, userId);
  const amount = intInRange(amountRaw, CHAN_WITHDRAW_MIN, CHAN_WITHDRAW_MAX, 'Сумма вывода');
  const available = Math.max(0, Math.floor(num(c.coins)));
  if (amount > available) {
    throw new DbError('NOT_ENOUGH', 'На балансе канала столько нет.', 409);
  }
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);

  c.coins = available - amount;
  c.coins_withdrawn = Math.max(0, Math.floor(num(c.coins_withdrawn))) + amount;
  /* Счёт аккаунта, а не игровой баланс кликера */
  u.coins = Math.max(0, Math.floor(num(u.coins))) + amount;

  logChanOp(chatId, 'withdraw', -amount, 'Вывод на счёт владельца', { user_id: userId });
  logGameOp(userId, 'channel', amount, `Доход канала «${c.title}»`);
  save();

  return {
    chatId, amount, coins: u.coins,
    stats: channelStats(chatId, userId)
  };
}

/* ------------------------------------------------------------------ */
/*  РЕДАКТИРОВАНИЕ КАНАЛА И ГРУППЫ                                     */
/* ------------------------------------------------------------------ */
/* Автоимя для публичного канала: транслит названия + короткий хвост.
   Пользователю ничего вводить не нужно. */
const TRANSLIT = {
  а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'i',к:'k',л:'l',м:'m',
  н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'c',ч:'ch',ш:'sh',щ:'sch',
  ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya'
};

function generateChatUsername(title, chatId) {
  let base = String(title || '').toLowerCase().split('')
    .map(ch => TRANSLIT[ch] ?? ch).join('')
    .replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
  if (!/^[a-z]/.test(base)) base = 'ch_' + base;
  base = base.replace(/_+$/, '') || 'channel';

  for (let i = 0; i < 50; i++) {
    const suffix = i === 0 ? '' : '_' + crypto.randomBytes(2).toString('hex');
    const candidate = (base + suffix).slice(0, 32).replace(/_+$/, '');
    if (USERNAME_RE.test(candidate) && !isUsernameTaken(candidate)) return candidate;
  }
  return 'ch_' + crypto.randomBytes(6).toString('hex');
}

function updateChat(chatId, userId, patch = {}) {
  const c = T.chats.get(chatId);
  if (!c) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (c.type === 'private' || c.type === 'saved') {
    throw new DbError('NOT_EDITABLE', 'Этот чат нельзя настраивать.', 400);
  }
  if (!isChatAdmin(chatId, userId)) {
    throw new DbError('FORBIDDEN', 'Настройки доступны только владельцу.', 403);
  }

  if (patch.title !== undefined) {
    const t = String(patch.title).trim();
    if (t.length < 2) throw new DbError('TITLE_INVALID', 'Название слишком короткое.');
    if (t.length > 64) throw new DbError('TITLE_INVALID', 'Название длиннее 64 символов.');
    c.title = t;
  }

  if (patch.about !== undefined) {
    const a = String(patch.about);
    if (a.length > 200) throw new DbError('ABOUT_TOO_LONG', 'Описание длиннее 200 символов.');
    c.about = a;
  }

  if (patch.avatar !== undefined) c.avatar = validateAvatar(patch.avatar);

  if (patch.style !== undefined) {
    const s = String(patch.style);
    if (!CHANNEL_STYLES.some(x => x.id === s)) throw new DbError('STYLE_INVALID', 'Неизвестный стиль.');
    c.style = s;
  }

  /* Публичность — это просто статус. Ссылку пользователь не придумывает:
     публичному каналу имя генерируется автоматически, приватному хватает кода. */
  if (patch.isPublic !== undefined) {
    if (patch.isPublic) {
      if (!c.username) {
        c.username = generateChatUsername(c.title, chatId);
        claimUsername(c.username, 'chat', chatId);
      }
      c.is_public = 1;
    } else {
      if (c.username) { releaseUsername(c.username); c.username = null; }
      c.is_public = 0;
    }
  }

  save();
  return getChat(chatId);
}

/* ------------------------------------------------------------------ */
/*  УДАЛЕНИЕ КАНАЛА ИЛИ ГРУППЫ (только владелец)                       */
/* ------------------------------------------------------------------ */
function deleteChat(chatId, userId) {
  const c = T.chats.get(chatId);
  if (!c) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (c.type === 'private' || c.type === 'saved') {
    throw new DbError('NOT_EDITABLE', 'Этот чат нельзя удалить.', 400);
  }
  if (c.owner_id !== userId) {
    throw new DbError('FORBIDDEN', 'Удалить может только владелец.', 403);
  }

  /* Кого надо оповестить — собираем до того, как всё снесём */
  const members = [...(IDX.chatMembers.get(chatId) || [])];

  /* Сообщения чата и всё, что к ним привязано */
  for (const msgId of [...(IDX.chatMessages.get(chatId) || [])]) {
    for (const key of [...T.reactions.keys()]) if (key.startsWith(`${msgId}|`)) T.reactions.delete(key);
    for (const key of [...T.views.keys()]) if (key.startsWith(`${msgId}|`)) T.views.delete(key);
    for (const key of [...T.coinReacts.keys()]) if (key.startsWith(`${msgId}|`)) T.coinReacts.delete(key);
    for (const p of [...T.polls.values()]) {
      if (p.message_id !== msgId) continue;
      for (const key of [...T.votes.keys()]) if (key.startsWith(`${p.id}|`)) T.votes.delete(key);
      T.polls.delete(p.id);
    }
    T.messages.delete(msgId);
  }
  IDX.chatMessages.delete(chatId);

  /* Участники и обратные индексы */
  for (const uid2 of members) {
    T.members.delete(mkey(chatId, uid2));
    IDX.userChats.get(uid2)?.delete(chatId);
  }
  IDX.chatMembers.delete(chatId);

  /* Ссылки: и короткая, и код-приглашение перестают существовать */
  if (c.username) releaseUsername(c.username);
  if (c.invite_code) T.invites.delete(c.invite_code);
  for (const [code, rec] of [...T.invites.entries()]) if (rec.chatId === chatId) T.invites.delete(code);

  /* История монетизации удалённого канала больше никому не нужна */
  for (const [id, o] of [...T.chanOps.entries()]) if (o.chat_id === chatId) T.chanOps.delete(id);

  T.chats.delete(chatId);
  save();
  return { id: chatId, type: c.type, members };
}

/* ------------------------------------------------------------------ */
/*  УДАЛЕНИЕ АККАУНТА                                                  */
/*                                                                      */
/*  Человек уходит совсем: юзернейм и почта освобождаются и сразу       */
/*  доступны для новой регистрации, а сам он исчезает отовсюду —        */
/*  из контактов, чёрных списков, участников групп, подписчиков         */
/*  каналов, реакций, голосов и журнала звонков. Его сообщения          */
/*  удаляются везде, включая общие группы и каналы.                     */
/* ------------------------------------------------------------------ */
function deleteAccount(userId) {
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  if (u.is_bot === 1) throw new DbError('FORBIDDEN', 'Бота удалить нельзя.', 403);
  /* Владелец сервиса не удаляется: иначе некому администрировать */
  if (isAdmin(u)) {
    throw new DbError('FORBIDDEN', 'Аккаунт владельца удалить нельзя.', 403);
  }

  /* Кого предупредить об уходе — собираем ДО того, как всё снесём */
  const chatsTouched = [...(IDX.userChats.get(userId) || [])];
  const notify = new Set();
  for (const chatId of chatsTouched) {
    for (const memberId of IDX.chatMembers.get(chatId) || []) {
      if (memberId !== userId) notify.add(memberId);
    }
  }
  /* Плюс те, у кого он в контактах или в чёрном списке */
  for (const key of T.contacts.keys()) {
    const [owner, target] = key.split('|');
    if (target === userId) notify.add(owner);
  }
  for (const key of T.blocks.keys()) {
    const [owner, target] = key.split('|');
    if (target === userId) notify.add(owner);
  }

  const removedChats = [];       // чаты, исчезнувшие целиком
  const changedChats = [];       // чаты, где он просто перестал быть участником

  /* 1. Чаты. Личные переписки и «Избранное» уходят вместе с ним.
        Свои группы и каналы он уносит с собой — как удаление владельцем. */
  for (const chatId of chatsTouched) {
    const c = T.chats.get(chatId);
    if (!c) continue;

    if (c.type === 'saved' || c.type === 'private' || c.owner_id === userId) {
      /* Полностью вычищаем чат вместе с сообщениями и связями */
      for (const msgId of [...(IDX.chatMessages.get(chatId) || [])]) {
        purgeMessage(msgId);
      }
      IDX.chatMessages.delete(chatId);
      for (const memberId of [...(IDX.chatMembers.get(chatId) || [])]) {
        T.members.delete(mkey(chatId, memberId));
        IDX.userChats.get(memberId)?.delete(chatId);
      }
      IDX.chatMembers.delete(chatId);
      if (c.username) releaseUsername(c.username);
      if (c.invite_code) T.invites.delete(c.invite_code);
      for (const [code, rec] of [...T.invites.entries()]) {
        if (rec.chatId === chatId) T.invites.delete(code);
      }
      for (const [id, o] of [...T.chanOps.entries()]) {
        if (o.chat_id === chatId) T.chanOps.delete(id);
      }
      T.chats.delete(chatId);
      removedChats.push({ id: chatId, type: c.type });
      continue;
    }

    /* Чужая группа или канал: убираем участие и его сообщения,
       остальная переписка остаётся жить. */
    T.members.delete(mkey(chatId, userId));
    IDX.chatMembers.get(chatId)?.delete(userId);
    const list = IDX.chatMessages.get(chatId);
    if (list) {
      for (const msgId of [...list]) {
        const m = T.messages.get(msgId);
        if (m && m.sender_id === userId) purgeMessage(msgId);
      }
      IDX.chatMessages.set(chatId, (IDX.chatMessages.get(chatId) || [])
        .filter((id) => T.messages.has(id)));
    }
    /* Закреп мог указывать на удалённое сообщение */
    if (Array.isArray(c.pinned) && c.pinned.length) {
      c.pinned = c.pinned.filter((id) => T.messages.has(id));
    }
    changedChats.push(chatId);
  }
  IDX.userChats.delete(userId);

  /* 2. Сообщения, оставшиеся в чатах, которых мы не касались
        (например, чат уже был удалён у него, но запись жива) */
  for (const [id, m] of [...T.messages.entries()]) {
    if (m.sender_id === userId) purgeMessage(id);
  }

  /* 3. Контакты и чёрные списки — в обе стороны */
  for (const key of [...T.contacts.keys()]) {
    const [owner, target] = key.split('|');
    if (owner === userId || target === userId) T.contacts.delete(key);
  }
  for (const key of [...T.blocks.keys()]) {
    const [owner, target] = key.split('|');
    if (owner === userId || target === userId) T.blocks.delete(key);
  }

  /* 4. Реакции, просмотры, котокоин-реакции и голоса в опросах */
  for (const key of [...T.reactions.keys()]) if (key.endsWith(`|${userId}`)) T.reactions.delete(key);
  for (const key of [...T.views.keys()]) if (key.endsWith(`|${userId}`)) T.views.delete(key);
  for (const key of [...T.coinReacts.keys()]) if (key.endsWith(`|${userId}`)) T.coinReacts.delete(key);
  for (const key of [...T.votes.keys()]) {
    if (key.endsWith(`|${userId}`)) T.votes.delete(key);
  }
  /* Счётчики опросов пересобираем, чтобы голоса ушедшего не висели */
  for (const poll of T.polls.values()) {
    if (!Array.isArray(poll.options)) continue;
    for (const opt of poll.options) {
      let n = 0;
      for (const key of T.votes.keys()) {
        const [pollId, optId] = key.split('|');
        if (pollId === poll.id && optId === opt.id) n++;
      }
      opt.votes = n;
    }
  }

  /* 5. Звонки, поздравления, игровой профиль, подарки и операции */
  for (const [id, c] of [...T.calls.entries()]) {
    if (c.caller_id === userId || c.callee_id === userId) T.calls.delete(id);
  }
  for (const key of [...T.greetings.keys()]) {
    const [from, to] = key.split('|');
    if (from === userId || to === userId) T.greetings.delete(key);
  }
  T.game.delete(userId);
  for (const [id, o] of [...T.gameOps.entries()]) if (o.user_id === userId) T.gameOps.delete(id);
  for (const [id, g] of [...T.gifts.entries()]) if (g.owner_id === userId) T.gifts.delete(id);
  for (const [id, o] of [...T.chanOps.entries()]) if (o.user_id === userId) T.chanOps.delete(id);
  T.bans.delete(userId);

  /* 6. Освобождаем юзернейм и почту — их сразу можно занять заново */
  releaseUsername(u.username);
  if (u.email) IDX.emails.delete(low(u.email));

  T.users.delete(userId);
  save();

  return {
    id: userId,
    username: u.username,
    notify: [...notify],
    removedChats,
    changedChats
  };
}

/** Удалить сообщение вместе со всем, что к нему привязано. */
function purgeMessage(msgId) {
  const m = T.messages.get(msgId);
  if (!m) return;
  for (const key of [...T.reactions.keys()]) if (key.startsWith(`${msgId}|`)) T.reactions.delete(key);
  for (const key of [...T.views.keys()]) if (key.startsWith(`${msgId}|`)) T.views.delete(key);
  for (const key of [...T.coinReacts.keys()]) if (key.startsWith(`${msgId}|`)) T.coinReacts.delete(key);
  for (const p of [...T.polls.values()]) {
    if (p.message_id !== msgId) continue;
    for (const key of [...T.votes.keys()]) if (key.startsWith(`${p.id}|`)) T.votes.delete(key);
    T.polls.delete(p.id);
  }
  /* Ответы на удалённое сообщение теряют цитату, но сами остаются */
  for (const other of T.messages.values()) {
    if (other.reply_to === msgId) other.reply_to = null;
  }
  const chatId = m.chat_id;
  T.messages.delete(msgId);
  const list = IDX.chatMessages.get(chatId);
  if (list) {
    const i = list.indexOf(msgId);
    if (i !== -1) list.splice(i, 1);
  }
  const chat = T.chats.get(chatId);
  if (chat && Array.isArray(chat.pinned) && chat.pinned.includes(msgId)) {
    chat.pinned = chat.pinned.filter((id) => id !== msgId);
  }
}

/* ------------------------------------------------------------------ */
/*  ССЫЛКИ-ПРИГЛАШЕНИЯ (для приватных каналов и групп)                 */
/* ------------------------------------------------------------------ */
function inviteCodeOf(chatId, userId) {
  const c = T.chats.get(chatId);
  if (!c) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (!isChatAdmin(chatId, userId)) throw new DbError('FORBIDDEN', 'Ссылку создаёт владелец.', 403);
  if (c.invite_code && T.invites.has(c.invite_code)) return c.invite_code;
  const code = crypto.randomBytes(12).toString('base64url');
  T.invites.set(code, { chatId, created_at: now() });
  c.invite_code = code;
  save();
  return code;
}

function resetInvite(chatId, userId) {
  const c = T.chats.get(chatId);
  if (!c) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  if (!isChatAdmin(chatId, userId)) throw new DbError('FORBIDDEN', 'Ссылку меняет владелец.', 403);
  if (c.invite_code) T.invites.delete(c.invite_code);
  c.invite_code = null;
  save();
  return inviteCodeOf(chatId, userId);
}

const chatByInvite = (code) => {
  const rec = T.invites.get(String(code || ''));
  return rec ? getChat(rec.chatId) : null;
};

function lastMessageOf(chatId) {
  const ids = IDX.chatMessages.get(chatId);
  if (!ids || !ids.length) return null;
  for (let i = ids.length - 1; i >= 0; i--) { const m = T.messages.get(ids[i]); if (m) return m; }
  return null;
}

function listChats(userId) {
  const out = [];
  for (const chatId of IDX.userChats.get(userId) || []) {
    const c = T.chats.get(chatId); if (!c) continue;
    const mem = T.members.get(mkey(chatId, userId));
    const lm = lastMessageOf(chatId);

    let peer = null;
    if (c.type === 'private') {
      for (const uidx of IDX.chatMembers.get(chatId) || []) if (uidx !== userId) { peer = T.users.get(uidx); break; }
    }
    out.push({
      id: c.id, type: c.type, title: c.title, username: c.username, avatar_color: c.avatar_color,
      avatar: c.avatar || null, about: c.about || '', owner_id: c.owner_id,
      is_public: c.is_public || 0, style: c.style || 'blue', verified: c.verified || 0,
      style_color: c.type === 'channel' ? styleColor(c.style) : null,
      invite_code: c.invite_code || null,
      unread: mem?.unread || 0, pinned: mem?.pinned || 0, muted: mem?.muted || 0,
      /* Закреплённые сообщения чата: счётчик для кнопки и верхнее для панели */
      pinned_count: pinnedIds(c).length,
      pinned_top: pinnedIds(c)[0] || null,
      role: mem?.role,
      members_count: memberCount(c.id),
      member_limit: c.type === 'group' ? memberLimitFor(c) : (c.member_limit || 0),
      last_body: lm?.body ?? null, last_kind: lm?.kind ?? null, last_at: lm?.created_at ?? null,
      last_encrypted: lm?.encrypted ?? 0, last_iv: lm?.iv ?? null, last_sender: lm?.sender_id ?? null,
      peer_id: peer?.id ?? null, peer_username: peer?.username ?? null,
      peer_avatar: peer?.avatar ?? null,
      peer_avatar_frame: peer?.avatar_frame ?? null,
      peer_name: peer?.display_name ?? null,
      /* Онлайн скрываем, если собеседник скрыл своё время захода:
         'nobody' — никому, 'contacts' — только из контактов. */
      peer_online: peer?.is_bot === 1 ? 1
        : (peer && peer.privacy_last_seen === 'nobody') ? 0
        : (peer && peer.privacy_last_seen === 'contacts' && !isContact(peer.id, userId)) ? 0
        : (peer?.online ?? 0),
      /* Скрыл время захода — вместо «не в сети» показываем «был(а) недавно» */
      peer_hidden_seen: peer ? (peer.privacy_last_seen === 'nobody'
        || (peer.privacy_last_seen === 'contacts' && !isContact(peer.id, userId))) ? 1 : 0 : 0,
      peer_verified: peer?.verified ?? 0,
      peer_premium: (premiumActive(peer) ? 1 : 0),
      peer_name_color: peer?.premium_name_color === 1 ? 1 : 0,
      peer_is_bot: peer?.is_bot === 1 ? 1 : 0,
      /* Кто может писать в личку и цена за сообщение (для кнопки отправки) */
      peer_msg_privacy: peer?.msg_privacy || 'everybody',
      peer_msg_price: msgPriceOf(peer),
      peer_last_seen: peer?.last_seen ?? null,
      _sort: lm?.created_at || c.created_at
    });
  }
  out.sort((a, b) =>
    (b.type === 'saved') - (a.type === 'saved') || b.pinned - a.pinned || b._sort - a._sort);
  return out.map(({ _sort, ...c }) => c);
}

/* ------------------------------------------------------------------ */
/*  СООБЩЕНИЯ + FTS                                                    */
/* ------------------------------------------------------------------ */
function hydrate(m, viewerId = null) {
  if (!m) return null;
  const u = m.sender_id ? T.users.get(m.sender_id) : null;
  const chat = T.chats.get(m.chat_id);
  return {
    ...m,
    sender_username: u?.username ?? null,
    sender_name: u?.display_name ?? null,
    sender_color: u?.avatar_color ?? null,
    sender_avatar: u?.avatar ?? null,
    sender_avatar_frame: u?.avatar_frame ?? null,
    sender_verified: u?.verified ?? 0,
    sender_premium: (premiumActive(u) ? 1 : 0),
    sender_name_color: u?.premium_name_color === 1 ? 1 : 0,
    /* Пост канала: подпись каналом, реакции, просмотры и цвет оформления */
    channel_post: chat?.type === 'channel' ? 1 : 0,
    channel_title: chat?.type === 'channel' ? chat.title : null,
    channel_style: chat?.type === 'channel' ? (chat.style || 'blue') : null,
    channel_color: chat?.type === 'channel' ? styleColor(chat.style) : null,
    reactions_list: reactionsOf(m.id, viewerId),
    /* Котокоин-реакция: сколько монет собрал пост и сколько дал смотрящий */
    coin_react: chat?.type === 'channel' ? coinReactionsOf(m.id, viewerId) : null,
    /* Закреплено ли сообщение в этом чате */
    pinned_msg: Array.isArray(chat?.pinned) && chat.pinned.includes(m.id) ? 1 : 0
  };
}

function insertMessage(msg) {
  const chat = T.chats.get(msg.chatId);
  if (!chat) throw new DbError('CHAT_NOT_FOUND', 'Чат не найден.', 404);
  const id = msg.id || uid('msg');
  const row = {
    id, chat_id: msg.chatId, sender_id: msg.senderId || null,
    kind: msg.kind || 'text', body: msg.body || '',
    encrypted: msg.encrypted ? 1 : 0, iv: msg.iv || null,
    media_url: msg.mediaUrl || null, media_name: msg.mediaName || null,
    media_size: msg.mediaSize || null, mime: msg.mime || null,
    duration: msg.duration || null, reply_to: msg.replyTo || null,
    edited: 0, views: chat.type === 'channel' ? 1 : 0, created_at: msg.createdAt || now(), seq: ++seqCounter,
    /* Кнопки под сообщением бота: хранятся вместе с ним, поэтому
       переживают перезагрузку и видны в истории переписки. */
    bot_buttons: Array.isArray(msg.botButtons) && msg.botButtons.length
      ? msg.botButtons.slice(0, 4) : null,
    /* Публикации канала автоматически получают набор реакций */
    reactions: chat.type === 'channel' ? [...CHANNEL_REACTIONS] : null
  };
  T.messages.set(id, row);
  listAdd(IDX.chatMessages, row.chat_id, id);

  for (const memberId of IDX.chatMembers.get(row.chat_id) || []) {
    if (memberId === row.sender_id) continue;
    const mm = T.members.get(mkey(row.chat_id, memberId));
    if (mm) mm.unread += 1;
  }
  save();
  return hydrate(row);
}

const getMessage = (id) => hydrate(T.messages.get(id));

function listMessages(chatId, { limit = 60, before = null, viewerId = null } = {}) {
  const ids = IDX.chatMessages.get(chatId) || [];
  let rows = ids.map(i => T.messages.get(i)).filter(Boolean);
  if (before) rows = rows.filter(m => m.created_at < before);
  rows = rows.slice(-limit);
  return rows.map(r => ({
    ...hydrate(r, viewerId),
    poll: r.kind === 'poll' ? getPollByMessage(r.id) : null,
    giveaway: r.kind === 'giveaway' ? getGiveawayByMessage(r.id, viewerId) : null
  }));
}

function markRead(chatId, userId) {
  const m = T.members.get(mkey(chatId, userId));
  if (m) { m.unread = 0; save(); }
  return { ok: true };
}

/* Правка текста своего сообщения */
function editMessage(id, userId, text, iv = null) {
  const m = T.messages.get(id);
  if (!m) throw new DbError('MESSAGE_NOT_FOUND', 'Сообщение не найдено.', 404);
  if (m.sender_id !== userId) throw new DbError('FORBIDDEN', 'Можно редактировать только свои сообщения.', 403);
  if (m.deleted) throw new DbError('MESSAGE_DELETED', 'Сообщение удалено.', 410);
  if (m.kind && m.kind !== 'text') throw new DbError('NOT_EDITABLE', 'Такое сообщение нельзя редактировать.', 400);
  const t = String(text || '').trim();
  if (!t) throw new DbError('EMPTY_TEXT', 'Текст не может быть пустым.');
  if (t.length > 4096) throw new DbError('TOO_LONG', 'Слишком длинное сообщение.');
  m.body = t;
  if (m.encrypted) {
    if (!iv) throw new DbError('IV_REQUIRED', 'Не удалось сохранить зашифрованную правку.');
    m.iv = iv;
  }
  m.edited = 1;
  m.edited_at = now();
  saveNow();
  return m;
}

/* Правка тела служебного сообщения (например, звонка): в отличие от
   editMessage не требует авторства и разрешена для kind !== 'text'. */
function updateMessageBody(id, body) {
  const m = T.messages.get(id);
  if (!m) return null;
  m.body = String(body);
  saveNow();
  return hydrate(m);
}

function deleteMessage(id, userId) {
  const m = T.messages.get(id);
  if (!m || m.sender_id !== userId) return { changes: 0 };
  /* Отметки реакций уходят вместе с постом. Деньги при этом остаются на
     счёте канала: донат — состоявшаяся операция, а не «лайк». */
  for (const key of [...T.coinReacts.keys()]) if (key.startsWith(`${id}|`)) T.coinReacts.delete(key);
  /* Удалённое сообщение не должно висеть в закрепе призраком */
  const chat = T.chats.get(m.chat_id);
  let wasPinned = false;
  if (chat && Array.isArray(chat.pinned) && chat.pinned.includes(id)) {
    chat.pinned = chat.pinned.filter((x) => x !== id);
    wasPinned = true;
  }
  T.messages.delete(id);
  const arr = IDX.chatMessages.get(m.chat_id);
  if (arr) IDX.chatMessages.set(m.chat_id, arr.filter(x => x !== id));
  save();
  /* chatId и признак закрепа нужны серверу: он разошлёт всем обновление
     панели закрепа, иначе там останется ссылка в никуда. */
  return { changes: 1, chatId: m.chat_id, wasPinned, pinnedCount: chat ? pinnedIds(chat).length : 0 };
}

/* ------------------------------------------------------------------ */
/*  ОПРОСЫ                                                             */
/* ------------------------------------------------------------------ */
function createPoll({ chatId, senderId, question, options, multiple = false, anonymous = true }) {
  if (!question || String(question).trim().length < 2) throw new DbError('POLL_INVALID', 'Вопрос слишком короткий.');
  const opts = (options || []).map(o => String(o).trim()).filter(Boolean);
  if (opts.length < 2 || opts.length > 10) throw new DbError('POLL_INVALID', 'Нужно от 2 до 10 вариантов.');

  const messageId = uid('msg'), pollId = uid('poll');
  const row = {
    id: messageId, chat_id: chatId, sender_id: senderId, kind: 'poll',
    body: String(question).trim(), encrypted: 0, iv: null, media_url: null, media_name: null,
    media_size: null, mime: null, duration: null, reply_to: null, edited: 0, views: 0,
    created_at: now(), seq: ++seqCounter
  };
  T.messages.set(messageId, row);
  listAdd(IDX.chatMessages, chatId, messageId);

  T.polls.set(pollId, {
    id: pollId, message_id: messageId, chat_id: chatId, question: String(question).trim(),
    multiple: multiple ? 1 : 0, anonymous: anonymous ? 1 : 0, closed: 0, created_at: now(),
    options: opts.map((text, idx) => ({ id: uid('opt'), idx, text }))
  });
  save();
  return { ...hydrate(row), poll: getPoll(pollId) };
}

function getPoll(pollId) {
  const p = T.polls.get(pollId);
  if (!p) return null;
  const voters = new Set();
  const counts = new Map();
  for (const key of T.votes.keys()) {
    const [pid, oid, uidv] = key.split('|');
    if (pid !== pollId) continue;
    voters.add(uidv);
    counts.set(oid, (counts.get(oid) || 0) + 1);
  }
  return {
    id: p.id, message_id: p.message_id, chat_id: p.chat_id, question: p.question,
    multiple: p.multiple, anonymous: p.anonymous, closed: p.closed,
    options: p.options.map(o => ({ ...o, votes: counts.get(o.id) || 0 })),
    total: voters.size
  };
}

function getPollByMessage(messageId) {
  for (const p of T.polls.values()) if (p.message_id === messageId) return getPoll(p.id);
  return null;
}

function votePoll({ pollId, optionId, userId }) {
  const p = T.polls.get(pollId);
  if (!p) throw new DbError('POLL_NOT_FOUND', 'Опрос не найден.', 404);
  if (p.closed) throw new DbError('POLL_CLOSED', 'Опрос завершён.', 409);
  if (!p.options.some(o => o.id === optionId)) throw new DbError('POLL_INVALID', 'Вариант не найден.', 404);

  if (!p.multiple) {
    for (const key of [...T.votes.keys()]) {
      const [pid, , uidv] = key.split('|');
      if (pid === pollId && uidv === userId) T.votes.delete(key);
    }
  }
  T.votes.set(`${pollId}|${optionId}|${userId}`, 1);
  save();
  return getPoll(pollId);
}

/* ------------------------------------------------------------------ */
/*  ГЛОБАЛЬНЫЙ ПОИСК                                                   */
/* ------------------------------------------------------------------ */
/* Виды сообщений, по тексту которых имеет смысл искать.
   Всё остальное — служебные записи со служебным JSON внутри. */
const SEARCHABLE_KINDS = new Set(['text', 'image', 'video', 'audio', 'file', 'voice', 'poll']);

/* Служебные события (модерация, звонки) хранятся в body как JSON.
   Признак — объект с полем event или by. Проверяем содержимое, а не только
   kind: в базах прежних версий такие записи лежат под видом обычного текста,
   и один лишь белый список по kind их не отсекал. */
function isServiceJson(body) {
  const s = String(body || '').trim();
  if (s.length < 2 || s[0] !== '{' || s[s.length - 1] !== '}') return false;
  let v = null;
  /* Ловим только разбор строки: всё остальное должно падать громко.
     Широкий catch здесь однажды проглотил ReferenceError и тихо отключил
     миграцию — служебный JSON снова полез в поиск. */
  try { v = JSON.parse(s); } catch (_) { return false; }
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && SERVICE_EVENT_KEYS.some(k => k in v);
}

function globalSearch(query, viewerId, limit = 20) {
  const q = low(String(query || '').trim().replace(/^@/, ''));
  if (!q) return { users: [], chats: [], messages: [] };

  const users = [...T.users.values()]
    .filter(u => u.privacy_search && u.id !== viewerId && !isBanned(u.id) &&
      (low(u.username).includes(q) || low(u.display_name).includes(q)))
    .sort((a, b) => (low(b.username) === q) - (low(a.username) === q) || a.username.length - b.username.length)
    .slice(0, limit)
    .map(u => ({
      id: u.id, username: u.username, display_name: u.display_name, bio: u.bio,
      avatar_color: u.avatar_color, avatar: u.avatar, avatar_frame: u.avatar_frame || null,
      online: u.is_bot === 1 ? 1 : u.online, last_seen: u.last_seen,
      verified: u.verified || 0, is_admin: isAdmin(u), is_bot: u.is_bot === 1,
      premium: premiumActive(u)
    }));

  const chats = [...T.chats.values()]
    .filter(c => c.is_public && ['channel', 'group'].includes(c.type) &&
      (low(c.title).includes(q) || low(c.username).includes(q)))
    .map(c => ({
      id: c.id, type: c.type, title: c.title, username: c.username, about: c.about || '',
      avatar: c.avatar || null, avatar_color: c.avatar_color, members_count: memberCount(c.id),
      style: c.style || 'blue', style_color: c.type === 'channel' ? styleColor(c.style) : null,
      verified: c.verified || 0,
      joined: isMember(c.id, viewerId) ? 1 : 0
    }))
    .sort((a, b) => b.members_count - a.members_count)
    .slice(0, limit);

  const myChats = IDX.userChats.get(viewerId) || new Set();
  const messages = [...T.messages.values()]
    /* Ищем только по тому, что человек действительно написал.
       Служебные виды ('call', 'system') держат в body служебный JSON:
       без этого фильтра в выдачу лезли куски вида {"byName":"Kotogram"}.
       Список именно белый — новый служебный вид не утечёт сам собой. */
    .filter(m => !m.encrypted && SEARCHABLE_KINDS.has(m.kind)
      && (m.body || m.media_name)
      && !isServiceJson(m.body || '')
      && myChats.has(m.chat_id)
      /* Ищем и по подписи, и по имени вложения: песню «Дом Алиса.mp3»
         человек ищет по названию, а подписи у неё обычно нет. */
      && (low(m.body || '').includes(q) || low(m.media_name || '').includes(q)))
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, limit)
    .map(m => {
      /* Показываем тот кусок, в котором совпадение и нашлось */
      const text = low(m.body || '').includes(q) ? m.body : (m.media_name || '');
      const i = low(text).indexOf(q);
      const start = Math.max(0, i - 24);
      const raw = text.slice(start, i + q.length + 36);
      const esc = (s) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
      const rel = i - start;
      const snippet = (start > 0 ? '…' : '') + esc(raw.slice(0, rel)) +
        '<b>' + esc(raw.substr(rel, q.length)) + '</b>' + esc(raw.slice(rel + q.length)) + '…';
      return { id: m.id, chat_id: m.chat_id, snippet };
    });

  return { users, chats, messages };
}

/* ------------------------------------------------------------------ */
/*  СЕССИЯ: локальный профиль без регистрации                          */
/* ------------------------------------------------------------------ */
/**
 * Ничего не создаётся «за пользователя»: ни демо-чатов, ни сообщений.
 * Только сам профиль и системный чат «Избранное».
 */
function ensureProfile() {
  return [...T.users.values()].sort((a, b) => a.created_at - b.created_at)[0] || null;
}
const hasUsers = () => T.users.size > 0;

function createProfile({ username, displayName } = {}) {
  let uname = String(username || '').replace(/^@/, '');
  if (!USERNAME_RE.test(uname) || isUsernameTaken(uname)) {
    do { uname = 'user' + crypto.randomBytes(3).toString('hex'); } while (isUsernameTaken(uname));
  }
  return createUser({ username: uname, displayName: displayName || uname });
}

/* ------------------------------------------------------------------ */
/*  АРХИВ                                                              */
/* ------------------------------------------------------------------ */

function setMuted(chatId, userId, muted) {
  const m = T.members.get(mkey(chatId, userId));
  if (!m) throw new DbError('NOT_A_MEMBER', 'Вы не участник чата.', 403);
  m.muted = muted ? 1 : 0; save();
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/*  ЖУРНАЛ ЗВОНКОВ                                                     */
/* ------------------------------------------------------------------ */
function logCall({ callerId, calleeId, video, status }) {
  const id = uid('call');
  T.calls.set(id, {
    id, caller_id: callerId, callee_id: calleeId, video: video ? 1 : 0,
    status: status || 'ended', started_at: now(), ended_at: now()
  });
  save();
  return id;
}

function listCalls(userId, limit = 50) {
  return [...T.calls.values()]
    .filter(c => c.caller_id === userId || c.callee_id === userId)
    .sort((a, b) => b.started_at - a.started_at)
    .slice(0, limit)
    .map(c => {
      const peerId = c.caller_id === userId ? c.callee_id : c.caller_id;
      const p = T.users.get(peerId);
      return { ...c, outgoing: c.caller_id === userId ? 1 : 0,
        peer_name: p?.display_name || 'Неизвестный', peer_username: p?.username || null,
        peer_color: p?.avatar_color || '#3390EC' };
    });
}

/* ------------------------------------------------------------------ */
/*  КОНТАКТЫ                                                           */
/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */
/*  КОНТАКТЫ                                                           */
/* ------------------------------------------------------------------ */
const ckey = (a, b) => `${a}|${b}`;

function addContact(ownerId, userId) {
  if (ownerId === userId) throw new DbError('SELF_CONTACT', 'Нельзя добавить себя в контакты.');
  if (!T.users.has(userId)) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  /* Бот — служебный аккаунт: в контактах ему не место */
  if (isBot(userId)) throw new DbError('BOT_NO_CONTACT', 'Бота нельзя добавить в контакты.', 403);
  T.contacts.set(ckey(ownerId, userId), { owner_id: ownerId, user_id: userId, added_at: now() });
  saveNow();
  return true;
}

function removeContact(ownerId, userId) {
  T.contacts.delete(ckey(ownerId, userId));
  saveNow();
  return true;
}

function isContact(ownerId, userId) {
  return T.contacts.has(ckey(ownerId, userId));
}

/* Список контактов владельца */
function listContacts(ownerId) {
  const out = [];
  for (const c of T.contacts.values()) {
    if (c.owner_id !== ownerId) continue;
    const u = T.users.get(c.user_id);
    if (!u) continue;
    out.push({
      id: u.id, username: u.username, display_name: u.display_name,
      bio: u.bio, avatar_color: u.avatar_color, avatar: u.avatar,
      avatar_frame: u.avatar_frame || null,
      birthday: u.birthday || null, birthday_today: isBirthdayToday(u.birthday),
      online: u.online, last_seen: u.last_seen, added_at: c.added_at,
      premium: premiumActive(u)
    });
  }
  return out.sort((a, b) => a.display_name.localeCompare(b.display_name, 'ru'));
}

/* ------------------------------------------------------------------ */
/*  КТО МОЖЕТ ПИСАТЬ МНЕ В ЛИЧКУ (настройка «Сообщения»)               */
/* ------------------------------------------------------------------ */

/* Цена сообщения у получателя (по умолчанию — минимум) */
const msgPriceOf = (u) => {
  const p = Math.trunc(num(u?.msg_price));
  return Math.max(MSG_PRICE_MIN, Math.min(MSG_PRICE_MAX, p || MSG_PRICE_MIN));
};

/**
 * Можно ли `fromId` написать `toId` в личку. Решение принимает получатель:
 * — everybody: всем;
 * — contacts:  только тем, кто есть в контактах получателя;
 * — premium:   только подписчикам Premium;
 * — pay:       всем, но за котокоины (цена — у получателя).
 */
function canMessagePrivate(fromId, toId) {
  const target = T.users.get(toId);
  if (!target) return { ok: false, reason: 'USER_NOT_FOUND' };
  const mode = target.msg_privacy || 'everybody';
  if (mode === 'everybody') return { ok: true, mode };
  if (mode === 'contacts') {
    if (isContact(toId, fromId)) return { ok: true, mode };
    return { ok: false, mode, reason: 'CONTACTS_ONLY' };
  }
  if (mode === 'premium') {
    if (premiumActive(T.users.get(fromId))) return { ok: true, mode };
    return { ok: false, mode, reason: 'PREMIUM_ONLY' };
  }
  if (mode === 'pay') return { ok: true, mode, pay: true, price: msgPriceOf(target) };
  return { ok: true, mode };
}

/* Списание платы за сообщение: с отправителя на счёт получателя */
function chargeMessageFee(fromId, toId, price) {
  const from = T.users.get(fromId);
  const to = T.users.get(toId);
  if (!from || !to) return { ok: false, reason: 'Пользователь не найден.' };
  const sum = Math.trunc(num(price)) || MSG_PRICE_MIN;
  if ((Number(from.coins) || 0) < sum) {
    return { ok: false, reason: `Недостаточно Kotocoin: нужно ${sum} за сообщение.` };
  }
  from.coins = (Number(from.coins) || 0) - sum;
  to.coins = (Number(to.coins) || 0) + sum;
  logGameOp(fromId, 'message-fee', -sum, `Сообщение для @${to.username}`);
  logGameOp(toId, 'message-fee', sum, `Сообщение от @${from.username}`);
  save();
  return { ok: true, price: sum };
}

/* Запрос контакта: создаётся, когда посторонний пишет при режиме «только контакты» */
function addContactRequest(fromId, toId, preview = '') {
  /* Повторный запрос тому же человеку не плодим */
  for (const r of T.contactRequests.values()) {
    if (r.from === fromId && r.to === toId) return r.id;
  }
  const id = uid('req');
  T.contactRequests.set(id, {
    id, from: fromId, to: toId,
    preview: String(preview || '').slice(0, 200),
    at: now()
  });
  save();
  return id;
}

const contactRequestsCount = (userId) =>
  [...T.contactRequests.values()].filter(r => r.to === userId).length;

function listContactRequests(userId) {
  const out = [];
  for (const r of T.contactRequests.values()) {
    if (r.to !== userId) continue;
    const u = T.users.get(r.from);
    if (!u) continue;
    out.push({
      id: r.id, preview: r.preview, at: r.at,
      user: {
        id: u.id, username: u.username, display_name: u.display_name,
        avatar_color: u.avatar_color, avatar: u.avatar || null,
        avatar_frame: u.avatar_frame || null, premium: premiumActive(u)
      }
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

/* Принять запрос: добавляем отправителя в контакты и убираем запрос */
function acceptContactRequest(userId, requestId) {
  const r = T.contactRequests.get(String(requestId));
  if (!r || r.to !== userId) throw new DbError('REQUEST_NOT_FOUND', 'Запрос не найден.', 404);
  addContact(userId, r.from);
  T.contactRequests.delete(r.id);
  save();
  return { id: r.id, from: r.from };
}

function declineContactRequest(userId, requestId) {
  const r = T.contactRequests.get(String(requestId));
  if (!r || r.to !== userId) throw new DbError('REQUEST_NOT_FOUND', 'Запрос не найден.', 404);
  T.contactRequests.delete(r.id);
  save();
  return { id: r.id };
}

/* ------------------------------------------------------------------ */
/*  БЛОКИРОВКИ                                                         */
/* ------------------------------------------------------------------ */
function blockUser(ownerId, userId) {
  if (ownerId === userId) throw new DbError('SELF_BLOCK', 'Нельзя заблокировать себя.');
  if (!T.users.has(userId)) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  T.blocks.set(ckey(ownerId, userId), { owner_id: ownerId, user_id: userId, at: now() });
  saveNow();
  return true;
}

function unblockUser(ownerId, userId) {
  T.blocks.delete(ckey(ownerId, userId));
  saveNow();
  return true;
}

function isBlocked(ownerId, userId) {
  return T.blocks.has(ckey(ownerId, userId));
}

/* Общение невозможно, если хоть одна сторона заблокировала другую */
function isBlockedEither(a, b) {
  return T.blocks.has(ckey(a, b)) || T.blocks.has(ckey(b, a));
}

function listBlocked(ownerId) {
  const out = [];
  for (const b of T.blocks.values()) {
    if (b.owner_id !== ownerId) continue;
    const u = T.users.get(b.user_id);
    if (!u) continue;
    out.push({ id: u.id, username: u.username, display_name: u.display_name,
      avatar_color: u.avatar_color, avatar: u.avatar, at: b.at });
  }
  return out;
}

/* Полная карточка пользователя для чужого просмотра (без приватных полей) */
function userProfile(viewerId, userId) {
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);

  /* Забаненный виден всем как обезличенный аккаунт: ни имени, ни аватара,
     ни даты рождения. Писать и звонить ему нельзя. */
  if (isBanned(userId) && !isAdmin(viewerId)) {
    return {
      id: u.id, username: BANNED_USERNAME, display_name: BANNED_NAME,
      bio: '', avatar: null, avatar_color: '#8E8E93', emoji_status: null,
      online: false, last_seen: null, hidden_last_seen: true,
      birthday: null, age: null, birthday_today: false,
      is_contact: false, is_blocked: false, blocked_me: false,
      verified: 0, is_admin: false, banned: true, is_premium: false,
      gifts_count: 0, rating: null
    };
  }

  const hideSeen = u.privacy_last_seen === 'nobody'
    || (u.privacy_last_seen === 'contacts' && !isContact(userId, viewerId));

  /* Бот: всегда в сети, без даты рождения, вне контактов и звонков */
  if (u.is_bot === 1) {
    return {
      id: u.id, username: u.username, display_name: u.display_name,
      bio: u.bio || '', avatar: u.avatar, avatar_color: u.avatar_color,
      emoji_status: null, online: true, last_seen: now(), hidden_last_seen: false,
      birthday: null, age: null, birthday_today: false,
      is_contact: false, is_blocked: false, blocked_me: false,
      verified: u.verified || 1, is_admin: false, banned: false,
      is_bot: true, is_premium: false, gifts_count: 0, rating: null
    };
  }
  return {
    id: u.id, username: u.username, display_name: u.display_name,
    bio: u.bio || '', avatar: u.avatar, avatar_frame: u.avatar_frame || null,
    avatar_color: u.avatar_color,
    emoji_status: u.emoji_status || null,
    online: hideSeen ? false : !!u.online,
    last_seen: hideSeen ? null : u.last_seen,
    hidden_last_seen: hideSeen,
    birthday: u.birthday || null,
    age: ageOf(u.birthday),
    birthday_today: isBirthdayToday(u.birthday),
    is_contact: isContact(viewerId, userId),
    is_blocked: isBlocked(viewerId, userId),
    blocked_me: isBlocked(userId, viewerId),
    verified: u.verified || 0,
    is_admin: isAdmin(u),
    banned: isBanned(userId),
    is_bot: u.is_bot === 1,
    is_premium: premiumActive(u),
    name_color: u.premium_name_color === 1,
    profile_color: u.profile_color || null,
    profile_emoji: u.profile_emoji || null,
    gifts_count: giftsCount(userId),
    rating: ratingBadge(userId)
  };
}

/* ==================================================================== */
/*  РЕЙТИНГ ПОЛЬЗОВАТЕЛЯ                                                */
/*                                                                      */
/*  Значок «щит + число» стоит перед @username и виден всем: и хозяину  */
/*  профиля, и любому гостю. Число — уровень, цвет щита — ступень.      */
/*                                                                      */
/*  Опыт (правила заданы владельцем продукта):                          */
/*    • подарок ценой от 100 котокоинов ....................... +10     */
/*    • котокоин-реакция на пост от 10 котокоинов .............. +5     */
/*    • каждые 100 просмотров своего канала (100, 200, 300...) . +30    */
/*                                                                      */
/*  Уровень считается ровными сотнями: 1 ур. 0/100, 2 ур. 100/200,      */
/*  3 ур. 200/300 и так далее до 50-го — это потолок.                   */
/* ==================================================================== */
const RATING = {
  XP_PER_LEVEL: 100,   // ширина уровня в очках опыта
  MAX_LEVEL: 100,      // выше не растём, опыт перестаёт копиться
  XP_GIFT: 10,         // за подарок от GIFT_MIN и дороже
  GIFT_MIN: 100,       // подарки дешевле опыта не приносят
  XP_SPEND: 5,         // за котокоин-реакцию от SPEND_MIN
  SPEND_MIN: 10,
  XP_VIEWS: 30,        // за каждую веху просмотров канала
  VIEWS_STEP: 100      // шаг вехи: 100, 200, 300, ...
};

/* Потолок опыта: на 50-м уровне полоса заполнена целиком. */
const RATING_XP_MAX = RATING.MAX_LEVEL * RATING.XP_PER_LEVEL;

/* Ступени щита. Названия ступеней в интерфейсе не пишем — только цвет,
   поэтому здесь хранится машинный ключ для CSS-класса. */
const RATING_TIERS = [
  { tier: 'grey',    upTo: 5 },
  { tier: 'red',     upTo: 10 },
  { tier: 'orange',  upTo: 15 },
  { tier: 'green',   upTo: 20 },
  { tier: 'blue',    upTo: 25 },
  { tier: 'yellow',  upTo: 30 },
  { tier: 'rainbow', upTo: 60 },
  { tier: 'galaxy',  upTo: 100 }
];

function ratingTier(level) {
  for (const s of RATING_TIERS) if (level <= s.upTo) return s.tier;
  return 'rainbow';
}

/** Целое неотрицательное из чего угодно. Свой хелпер: num() объявлен ниже. */
const rint = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : 0);

/**
 * Раскладка опыта: уровень, границы текущего уровня и остаток до следующего.
 * На 50-м уровне полоса показывается заполненной (4900/5000 → 5000/5000).
 */
function ratingLevel(xpRaw) {
  const xp = Math.min(rint(xpRaw), RATING_XP_MAX);
  const level = Math.min(RATING.MAX_LEVEL, Math.floor(xp / RATING.XP_PER_LEVEL) + 1);
  const max = level >= RATING.MAX_LEVEL;
  const from = max ? RATING_XP_MAX - RATING.XP_PER_LEVEL : (level - 1) * RATING.XP_PER_LEVEL;
  const to = max ? RATING_XP_MAX : level * RATING.XP_PER_LEVEL;
  return {
    xp, level, max,
    tier: ratingTier(level),
    from, to,
    /* Внутри уровня: сколько набрано и сколько всего нужно */
    inLevel: max ? RATING.XP_PER_LEVEL : xp - from,
    need: RATING.XP_PER_LEVEL,
    left: max ? 0 : to - xp,
    percent: max ? 100 : Math.round(((xp - from) / RATING.XP_PER_LEVEL) * 100)
  };
}

/** Короткая справка для значка рядом с @username. */
function ratingBadge(userId) {
  const u = T.users.get(userId);
  if (!u) return null;
  const r = ratingLevel(u.rating_xp);
  return { level: r.level, tier: r.tier, xp: r.xp };
}

/* Виды начислений — чтобы история не заполнялась мусором. */
const RATING_KINDS = new Set(['gift', 'spend', 'views']);

/**
 * Начисление опыта. Возвращает { gained, before, after, levelUp } либо null,
 * если начислять нечего (нет пользователя, потолок, нулевая сумма).
 * Журнал начислений не ведём: в окне рейтинга он не показывается.
 * save() здесь не вызываем — вызывающий код всё равно сохраняет базу.
 */
function addRatingXp(userId, amount, kind) {
  const u = T.users.get(userId);
  if (!u) return null;
  const gain = rint(amount);
  if (!gain || !RATING_KINDS.has(kind)) return null;

  const before = ratingLevel(u.rating_xp);
  if (before.xp >= RATING_XP_MAX) return null;          // выше 50-го не растём

  const after = ratingLevel(before.xp + gain);
  u.rating_xp = after.xp;

  return {
    gained: after.xp - before.xp,
    before, after,
    levelUp: after.level > before.level
  };
}

/**
 * Вехи просмотров канала. Считаем суммарные просмотры всех постов канала
 * за всё время и награждаем владельца за каждую пройденную сотню.
 * Отметка хранится в самом чате, поэтому одна веха оплачивается один раз.
 */
function awardChannelViews(chat) {
  if (!chat || chat.type !== 'channel' || !chat.owner_id) return null;
  const total = rint(chat.views_total);
  const mark = rint(chat.rating_mark);
  const reached = Math.floor(total / RATING.VIEWS_STEP) * RATING.VIEWS_STEP;
  if (reached <= mark) return null;

  const steps = (reached - mark) / RATING.VIEWS_STEP;
  chat.rating_mark = reached;
  return addRatingXp(chat.owner_id, steps * RATING.XP_VIEWS, 'views');
}

/** Текущее состояние полосы рейтинга — для живого обновления значка. */
function ratingStateOf(userId) {
  const u = T.users.get(userId);
  return u ? ratingLevel(u.rating_xp) : null;
}

/** Полная карточка рейтинга для окна «Как получать рейтинг». */
function ratingOf(userId) {
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  const r = ratingLevel(u.rating_xp);
  return {
    user_id: userId,
    ...r,
    next: r.max ? null : r.level + 1,
    rules: {
      gift: RATING.XP_GIFT, giftMin: RATING.GIFT_MIN,
      spend: RATING.XP_SPEND, spendMin: RATING.SPEND_MIN,
      views: RATING.XP_VIEWS, viewsStep: RATING.VIEWS_STEP,
      maxLevel: RATING.MAX_LEVEL, perLevel: RATING.XP_PER_LEVEL
    }
  };
}

/* ==================================================================== */
/*  АДМИНКА: БАНЫ, ГАЛОЧКИ, ЖУРНАЛ                                      */
/* ==================================================================== */

/* Профиль забаненного подменяется целиком. Настоящие данные лежат в
   снимке и возвращаются при разбане — аватар, имя и дата рождения. */
const BANNED_NAME = 'Аккаунт Забанен';
const BANNED_USERNAME = 'userbanned';
const BAN_UNITS = { min: 60, hour: 3600, day: 86400 };

/** Срок бана в секундах. amount=0 или unit='forever' — навсегда (0). */
function banDuration(amount, unit) {
  if (unit === 'forever') return 0;
  const mult = BAN_UNITS[unit];
  if (!mult) throw new DbError('BAN_UNIT_INVALID', 'Выберите минуты, часы или дни.');
  const n = Number(amount);
  if (!Number.isInteger(n) || n < 1 || n > 3650) {
    throw new DbError('BAN_TIME_INVALID', 'Укажите целое число от 1 до 3650.');
  }
  return n * mult;
}

/** Активный бан или null. Истёкший снимается лениво, как и тайм-аут. */
function activeBan(userId) {
  const b = T.bans.get(userId);
  if (!b) return null;
  if (b.until && b.until <= now()) { unbanUser(userId, 'auto'); return null; }
  return b;
}
const isBanned = (userId) => !!activeBan(userId);

/** Бан: гасим профиль, чистим контакты, сохраняем оригинал для возврата. */
function banUser(adminId, userId, { amount, unit, reason }) {
  const admin = T.users.get(adminId);
  if (!isAdmin(admin)) throw new DbError('FORBIDDEN', 'Недостаточно прав.', 403);
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  if (userId === adminId) throw new DbError('SELF_BAN', 'Нельзя забанить себя.');
  if (isAdmin(u)) throw new DbError('ADMIN_IMMUNE', 'Владельца нельзя забанить.', 403);

  const seconds = banDuration(amount, unit);
  const why = String(reason || '').trim().slice(0, 300) || 'Нарушение правил мессенджера.';

  /* Снимок делаем только при первом бане: повторный не должен затереть
     оригинал уже подменённым профилем. */
  const prev = T.bans.get(userId);
  const snapshot = prev?.snapshot || {
    username: u.username, display_name: u.display_name, avatar: u.avatar,
    avatar_color: u.avatar_color, birthday: u.birthday || null, bio: u.bio || '',
    emoji_status: u.emoji_status || null, verified: u.verified || 0
  };

  releaseUsername(u.username);
  /* Уникальность соблюдаем: @userbanned выдаём с суффиксом-номером. */
  let masked = BANNED_USERNAME;
  if (isUsernameTaken(masked)) {
    let i = 2;
    while (isUsernameTaken(`${BANNED_USERNAME}${i}`)) i++;
    masked = `${BANNED_USERNAME}${i}`;
  }
  u.username = masked;
  claimUsername(masked, 'user', userId);
  u.display_name = BANNED_NAME;
  u.avatar = null;                      // аватар сбрасывается на котика в клетке
  u.birthday = null;
  u.bio = '';
  u.emoji_status = null;
  u.verified = 0;
  u.online = 0;
  u.last_seen = now();

  /* Забаненный исчезает из чужих контактов в обе стороны */
  for (const key of [...T.contacts.keys()]) {
    const [owner, target] = key.split('|');
    if (owner === userId || target === userId) T.contacts.delete(key);
  }

  const until = seconds ? now() + seconds : 0;
  T.bans.set(userId, { user_id: userId, until, reason: why, by: adminId, at: now(), snapshot });
  saveNow();
  return { until, reason: why, forever: !until };
}

/** Разбан: возвращаем ровно то, что человек ставил сам. */
function unbanUser(userId, byId = null) {
  const b = T.bans.get(userId);
  if (!b) return false;
  const u = T.users.get(userId);
  if (u && b.snapshot) {
    const s = b.snapshot;
    releaseUsername(u.username);
    /* Пока человек был в бане, его имя мог занять кто-то другой */
    const free = !isUsernameTaken(s.username) || low(s.username) === low(u.username);
    u.username = free ? s.username : `${s.username}_${String(userId).slice(-4)}`;
    claimUsername(u.username, 'user', userId);
    u.display_name = s.display_name;
    u.avatar = s.avatar ?? null;        // тот самый аватар, что стоял до бана
    u.avatar_color = s.avatar_color || u.avatar_color;
    u.birthday = s.birthday ?? null;
    u.bio = s.bio || '';
    u.emoji_status = s.emoji_status ?? null;
    u.verified = s.verified || 0;
  }
  T.bans.delete(userId);
  saveNow();
  return true;
}

/** Что показать забаненному на экране входа. */
function banNotice(userId) {
  const b = activeBan(userId);
  if (!b) return null;
  return {
    banned: true, forever: !b.until, until: b.until || null,
    reason: b.reason, left: b.until ? Math.max(0, b.until - now()) : null
  };
}

/* ---------------- Тайм-аут аккаунта (без бана) ---------------- */
/* Отличается от группового: запрещает писать везде — посты, группы, личные. */
function timeoutUser(adminId, userId, { amount, unit }) {
  if (!isAdmin(adminId)) throw new DbError('FORBIDDEN', 'Недостаточно прав.', 403);
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  if (isAdmin(u)) throw new DbError('ADMIN_IMMUNE', 'Владельцу нельзя выдать тайм-аут.', 403);
  if (unit === 'forever') throw new DbError('BAN_UNIT_INVALID', 'Тайм-аут не может быть вечным.');
  const seconds = banDuration(amount, unit);
  u.silenced_until = now() + seconds;
  saveNow();
  return { until: u.silenced_until, seconds };
}

function clearUserTimeout(adminId, userId) {
  if (!isAdmin(adminId)) throw new DbError('FORBIDDEN', 'Недостаточно прав.', 403);
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  u.silenced_until = null;
  saveNow();
  return true;
}

/** Сколько осталось молчать, 0 — можно писать. Истёкший снимается сам. */
function silencedLeft(userId) {
  const u = T.users.get(userId);
  if (!u || !u.silenced_until) return 0;
  const left = u.silenced_until - now();
  if (left <= 0) { u.silenced_until = null; save(); return 0; }
  return left;
}

/* ---------------- Галочка верификации ---------------- */
/* 1 — обычная синяя, 2 — золотая с блёстками у владельца. */
function setVerified(adminId, targetId, on) {
  if (!isAdmin(adminId)) throw new DbError('FORBIDDEN', 'Недостаточно прав.', 403);
  const u = T.users.get(targetId);
  if (u) {
    if (isAdmin(u) && !on) throw new DbError('ADMIN_IMMUNE', 'Галочку владельца снять нельзя.', 403);
    if (u.is_bot === 1 && !on) throw new DbError('BOT_IMMUNE', 'Галочку бота снять нельзя.', 403);
    u.verified = on ? 1 : 0; saveNow();
    return { id: u.id, verified: u.verified, kind: 'user' };
  }
  const c = T.chats.get(targetId);
  if (c && ['channel', 'group'].includes(c.type)) {
    c.verified = on ? 1 : 0; saveNow();
    return { id: c.id, verified: c.verified, kind: 'chat' };
  }
  throw new DbError('USER_NOT_FOUND', 'Пользователь или канал не найден.', 404);
}

/* ---------------- Журнал для админки ---------------- */
/* Пишем метаданные всегда, а текст — только если он не зашифрован.
   Личные сообщения защищены E2E, и админка честно это показывает. */
const AUDIT_LIMIT = 5000;

function logActivity({ kind, userId, chatId, message }) {
  const u = T.users.get(userId);
  const chat = chatId ? T.chats.get(chatId) : null;
  const id = uid('log');
  const encrypted = !!(message && message.encrypted);
  T.audit.set(id, {
    id, kind,                                  // 'post' | 'group' | 'message'
    user_id: userId,
    username: u?.username || '—',
    display_name: u?.display_name || 'Неизвестный',
    chat_id: chatId || null,
    chat_title: chat?.title || null,
    chat_type: chat?.type || null,
    message_id: message?.id || null,
    msg_kind: message?.kind || 'text',
    encrypted: encrypted ? 1 : 0,
    /* Зашифрованный текст сервер прочитать не может — и не выдумывает его */
    body: encrypted ? '' : String(message?.body || '').slice(0, 2000),
    media_name: message?.media_name || null,
    media_size: message?.media_size || null,
    created_at: now()
  });
  /* Кольцевой буфер: журнал не должен расти бесконечно */
  if (T.audit.size > AUDIT_LIMIT) {
    const extra = T.audit.size - AUDIT_LIMIT;
    let i = 0;
    for (const k of T.audit.keys()) { if (i++ >= extra) break; T.audit.delete(k); }
  }
  save();
  return id;
}

/** Журнал с фильтром по типу и поиском по имени, юзернейму и тексту. */
function listAudit({ kind = null, query = '', limit = 200, offset = 0 } = {}) {
  const q = low(String(query || '').trim().replace(/^@/, ''));
  let rows = [...T.audit.values()];
  if (kind) rows = rows.filter(r => r.kind === kind);
  if (q) {
    rows = rows.filter(r =>
      low(r.username).includes(q) || low(r.display_name).includes(q) ||
      low(r.body).includes(q) || low(r.chat_title || '').includes(q) ||
      low(r.media_name || '').includes(q));
  }
  rows.sort((a, b) => b.created_at - a.created_at);
  return { total: rows.length, rows: rows.slice(offset, offset + limit) };
}

/** Полная карточка пользователя для админки — с почтой и счётчиком. */
function adminUserCard(userId) {
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  let sent = 0;
  for (const m of T.messages.values()) if (m.sender_id === userId) sent++;
  const ban = activeBan(userId);
  const left = silencedLeft(userId);
  /* Профиль забаненного подменён. Владельцу показываем настоящие данные
     из снимка — иначе в списке будут одни «Аккаунт Забанен». */
  const snap = ban?.snapshot || null;
  return {
    id: u.id,
    username: snap ? snap.username : u.username,
    display_name: snap ? snap.display_name : u.display_name,
    masked_username: snap ? u.username : null,
    real_avatar: snap ? (snap.avatar || null) : null,
    avatar: snap ? (snap.avatar || null) : u.avatar,
    avatar_frame: snap ? null : (u.avatar_frame || null),
    avatar_color: snap ? (snap.avatar_color || u.avatar_color) : u.avatar_color,
    bio: snap ? (snap.bio || '') : (u.bio || ''),
    email: u.email || null,
    birthday: snap ? (snap.birthday || null) : (u.birthday || null),
    created_at: u.created_at, online: !!u.online, last_seen: u.last_seen,
    messages_sent: sent,
    verified: u.verified || 0, is_admin: isAdmin(u), is_bot: u.is_bot === 1,
    premium: premiumActive(u),
    banned: !!ban,
    ban: ban ? { until: ban.until, forever: !ban.until, reason: ban.reason, at: ban.at } : null,
    silenced_until: left ? u.silenced_until : null, silenced_left: left
  };
}

/** Список всех пользователей для админки (поиск по имени и @username). */
function adminListUsers(query = '', limit = 500) {
  const q = low(String(query || '').trim().replace(/^@/, ''));
  const hit = (u) => {
    if (!q) return true;
    const snap = T.bans.get(u.id)?.snapshot;
    /* Ищем и по подменённому, и по настоящему имени забаненного */
    return low(u.username).includes(q) || low(u.display_name).includes(q)
      || (snap && (low(snap.username).includes(q) || low(snap.display_name).includes(q)));
  };
  return [...T.users.values()]
    .filter(hit)
    .sort((a, b) => (isAdmin(b) - isAdmin(a)) || a.display_name.localeCompare(b.display_name, 'ru'))
    .slice(0, limit)
    .map(u => {
      const ban = activeBan(u.id);
      const snap = ban?.snapshot || null;
      return {
        id: u.id,
        username: snap ? snap.username : u.username,
        display_name: snap ? snap.display_name : u.display_name,
        avatar: snap ? (snap.avatar || null) : u.avatar,
        avatar_color: snap ? (snap.avatar_color || u.avatar_color) : u.avatar_color,
        online: !!u.online, verified: u.verified || 0, is_admin: isAdmin(u),
        is_bot: u.is_bot === 1,
        premium: premiumActive(u),
        banned: !!ban
      };
    });
}

/** Каналы и группы — им тоже выдают галочку. */
function adminListChats(query = '', limit = 300) {
  const q = low(String(query || '').trim().replace(/^@/, ''));
  return [...T.chats.values()]
    .filter(c => ['channel', 'group'].includes(c.type))
    .filter(c => !q || low(c.title).includes(q) || low(c.username || '').includes(q))
    .slice(0, limit)
    .map(c => ({
      id: c.id, type: c.type, title: c.title, username: c.username || null,
      avatar: c.avatar || null, avatar_color: c.avatar_color,
      verified: c.verified || 0, members: (IDX.chatMembers.get(c.id) || new Set()).size
    }));
}

/** Сводка для графиков: считается на лету, без отдельного планировщика. */
/* ------------------------------------------------------------------ */
/*  KOTOCLICKER: БОТ + ЭКОНОМИКА КОТОКОИНОВ                            */
/*  Вся арифметика живёт ТОЛЬКО здесь. Клиент присылает намерение      */
/*  («кликнул», «купил», «вывожу»), а баланс считает сервер: иначе     */
/*  монеты рисовались бы прямо в консоли браузера.                     */
/* ------------------------------------------------------------------ */
const BOT_USERNAME = BOT_USERNAME_RESERVED;
const BOT_NAME = 'KotoCLICKER';
const BOT_ABOUT = 'Кликай золотую котомонету и зарабатывай Kotocoin. '
  + 'Прокачивай клик, снижай задержку и выводи заработанное на свой счёт.';

/* Правила игры. Цены растут с каждым уровнем — дальше дороже. */
const GAME = {
  CLICK_BASE: 1,            // сколько коинов даёт один клик на первом уровне
  COOLDOWN_BASE: 10,        // секунд между кликами
  MAX_LEVEL: 5,             // общий потолок улучшений
  WITHDRAW_MIN: 50,
  WITHDRAW_MAX: 100000,
  WITHDRAW_DELAY: 5,        // секунд «в пути»
  WITHDRAW_COOLDOWN: 1800,  // 30 минут между выводами — защита от фарма
  AUTO_RUN_MAX: 1800,       // автокликер работает 30 минут подряд, потом «ломается»
  AUTO_REPAIR_COST: 1000,   // стоимость починки автокликера (игровая валюта)
  /* Автокликер жмёт монету по тому же кулдауну, что и человек:
     отдельный интервал сбивал бы с толку и не учитывал улучшение задержки. */
  UPGRADES: {
    /* Клик +1 за уровень. Раньше здесь было удвоение: пятый уровень давал
       32 коина за нажатие, и вместе с автокликером это ломало экономику —
       за сутки набегали десятки тысяч. Линейный рост держит потолок на 6. */
    power:    { base: 20,  max: 5, growth: 1.6 },   // клик +1 за уровень
    /* Автокликер покупается один раз: это не прокачка, а включение
       помощника, который жмёт монету вместо человека. */
    auto:     { base: 100, max: 1, growth: 1 },
    cooldown: { base: 25,  max: 5, growth: 2.4 }    // -1 секунда к задержке
  }
};

/* Цена следующего уровня: base * growth^level, округляем вверх до 5.
   Пятый уровень «двойного клика» стоит уже 468 коинов — копить придётся. */
/* Только эти ключи считаются улучшениями. Обращаться к GAME.UPGRADES[kind]
   без проверки нельзя: 'constructor' и '__proto__' достаются из прототипа,
   проходят проверку на существование и портят баланс значением NaN. */
const UPGRADE_KINDS = ['power', 'auto', 'cooldown'];
const isUpgradeKind = (k) => UPGRADE_KINDS.includes(String(k));

function upgradeCost(kind, level) {
  if (!isUpgradeKind(kind)) return null;
  const u = GAME.UPGRADES[kind];
  if (!u) return null;
  if (level >= u.max) return null;
  return Math.ceil(u.base * Math.pow(u.growth, level) / 5) * 5;
}

/* Защита от порчи данных: любое нечисловое значение баланса — это ошибка,
   и оставлять его в базе нельзя, иначе счёт «слипнется» в null навсегда. */
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

const gameProfile = (userId) => {
  let g = T.game.get(userId);
  if (!g) {
    g = {
      user_id: userId, balance: 0, earned: 0, withdrawn: 0,
      clicks: 0, last_click: 0, auto_at: 0, cases: 0,
      last_withdraw: 0,
      /* Автокликер: наработка в секундах, флаг поломки, метка ухода офлайн */
      auto_run_elapsed: 0, auto_broken: 0, auto_offline_at: 0,
      /* Категория ограниченных подарков: пропуск и кулдаун покупки */
      limited_pass: 0, limited_last_buy: 0,
      up: { power: 0, auto: 0, cooldown: 0 },
      started: 0, created_at: now()
    };
    T.game.set(userId, g);
    save();
  }
  /* Достройка старых записей: без этого профиль, созданный до появления
     нового улучшения, ронял бы обращение к g.up.<новое> */
  if (!g.up) g.up = { power: 0, auto: 0, cooldown: 0 };
  /* Старое улучшение называлось double (клик x2). Переносим уровень
     на power один в один: отбирать купленное нельзя, а формула теперь
     линейная, поэтому награда просто становится скромнее. */
  if (g.up.double != null) {
    g.up.power = Math.max(Math.floor(num(g.up.power)) || 0, Math.floor(num(g.up.double)) || 0);
    delete g.up.double;
  }
  for (const k of UPGRADE_KINDS) if (g.up[k] == null) g.up[k] = 0;
  /* Чиним значения, испорченные прежними версиями или сбоем */
  g.balance = Math.max(0, Math.floor(num(g.balance)));
  g.earned = Math.max(0, Math.floor(num(g.earned)));
  g.withdrawn = Math.max(0, Math.floor(num(g.withdrawn)));
  g.clicks = Math.max(0, Math.floor(num(g.clicks)));
  g.cases = Math.max(0, Math.floor(num(g.cases)));
  g.last_click = Math.max(0, Math.floor(num(g.last_click)));
  g.last_withdraw = Math.max(0, Math.floor(num(g.last_withdraw)));
  g.auto_run_elapsed = Math.max(0, Math.floor(num(g.auto_run_elapsed)));
  g.auto_broken = g.auto_broken === 1 ? 1 : 0;
  g.auto_offline_at = Math.max(0, Math.floor(num(g.auto_offline_at)));
  g.limited_pass = g.limited_pass === 1 ? 1 : 0;
  g.limited_last_buy = Math.max(0, Math.floor(num(g.limited_last_buy)));
  /* Уровни улучшений — только целые числа в допустимых границах */
  for (const k of UPGRADE_KINDS) {
    const max = GAME.UPGRADES[k].max;
    g.up[k] = Math.min(max, Math.max(0, Math.floor(num(g.up[k]))));
  }
  return g;
};

/* Награда за клик: базовая плюс по одному коину за уровень улучшения.
   Линейно, а не в два раза: удвоение разгоняло выдачу до 32 за клик. */
const clickReward = (g) => GAME.CLICK_BASE + (g.up.power || 0);
/* Задержка: 10 секунд минус уровень улучшения, но не быстрее 5 секунд */
const clickCooldown = (g) => Math.max(5, GAME.COOLDOWN_BASE - (g.up.cooldown || 0));

/** Начисление автокликера за прошедшее время. Работает и когда игра закрыта:
 *  считаем не «по таймеру в браузере», а по разнице во времени.
 *
 *  ВАЖНО: автокликер и ручной клик делят ОДИН таймер (last_click). Раньше
 *  у авто был собственный auto_at, и за один кулдаун набегали сразу два
 *  начисления: +6 от автокликера и +6 от руки — те самые «+12 вместо +6».
 *  Теперь клик один: либо рука, либо помощник, но не оба сразу.
 *
 *  Параметр upTo позволяет ручному клику досчитать только прошлые окна,
 *  оставив текущий кулдаун под сам клик. */
function accrueAuto(g, upTo = null) {
  /* Уровень мог испортиться в старой записи: строка или объект вместо числа
     давали NaN, а NaN, попав в баланс, обнулял счёт навсегда. */
  const lvl = Math.max(0, Math.floor(num(g.up.auto)));
  if (g.up.auto !== lvl) g.up.auto = lvl;
  if (!lvl) return 0;
  /* Сломанный автокликер не фармит, пока не оплатят починку */
  if (g.auto_broken === 1) return 0;

  let t = upTo == null ? now() : Math.max(0, Math.floor(num(upTo)));
  /* Если пользователь офлайн — копим только до момента его ухода:
     закрыл мессенджер, автокликер перестал работать. */
  if (g.auto_offline_at > 0) t = Math.min(t, g.auto_offline_at);

  /* Метка последнего клика должна быть числом. «Из будущего» (часы системы
     перевели назад) — переставляем на текущий момент и не начисляем. */
  const last = Math.max(0, Math.floor(num(g.last_click)));
  if (last > t) { g.last_click = t; return 0; }

  /* Помощник жмёт монету с той же частотой, что и человек, — по кулдауну.
     Поэтому и выгода от «-1 секунды» распространяется на него. */
  const step = clickCooldown(g);
  let passed = Math.floor((t - last) / step);
  if (passed <= 0) return 0;

  /* Лимит непрерывной работы: 30 минут, дальше — поломка. Режем число кликов
     так, чтобы наработка не превысила AUTO_RUN_MAX. */
  const runLeft = GAME.AUTO_RUN_MAX - (g.auto_run_elapsed || 0);
  const maxByRun = Math.floor(Math.max(0, runLeft) / step);
  passed = Math.min(passed, maxByRun);
  if (passed <= 0) { g.auto_broken = 1; return 0; }

  /* Ограничение в 12 часов накопления (страховка) */
  const capped = Math.min(passed, Math.floor(12 * 3600 / step));
  const gain = capped * clickReward(g);

  g.last_click = last + capped * step;
  g.auto_run_elapsed = (g.auto_run_elapsed || 0) + capped * step;
  /* Выработали 30 минут — автокликер ломается, дальше только руками */
  if (g.auto_run_elapsed >= GAME.AUTO_RUN_MAX) g.auto_broken = 1;

  g.balance = Math.max(0, Math.floor(num(g.balance))) + gain;
  g.earned = Math.max(0, Math.floor(num(g.earned))) + gain;
  g.clicks = Math.max(0, Math.floor(num(g.clicks))) + capped;
  if (gain) logGameOp(g.user_id, 'auto', gain, `Автокликер: ${capped} кликов`);
  return gain;
}

function logGameOp(userId, kind, amount, note = '') {
  const id = uid('gop');
  /* В историю пишем только исправные числа: запись с amount = null
     ломала бы показ баланса и подсчёт оборота в админке. */
  const sum = Math.trunc(num(amount));
  if (!sum) return null;
  T.gameOps.set(id, { id, user_id: userId, kind, amount: sum, note: String(note || ''), at: now() });
  /* История не должна расти бесконечно: держим последние 500 на человека */
  const mine = [...T.gameOps.values()].filter(o => o.user_id === userId);
  if (mine.length > 500) {
    mine.sort((a, b) => a.at - b.at).slice(0, mine.length - 500)
      .forEach(o => T.gameOps.delete(o.id));
  }
  return id;
}

/** Публичный вид игрового профиля — то, что уходит в браузер. */
function gameState(userId) {
  const g = gameProfile(userId);
  const auto = accrueAuto(g);
  if (auto) save();
  const cd = clickCooldown(g);
  const left = Math.max(0, g.last_click + cd - now());
  return {
    balance: g.balance, earned: g.earned, withdrawn: g.withdrawn,
    clicks: g.clicks, started: g.started ? 1 : 0,
    cases: g.cases || 0, gifts: giftsCount(userId),
    reward: clickReward(g), cooldown: cd, wait: left,
    autoGain: auto,
    upgrades: UPGRADE_KINDS.map(kind => ({
      kind, level: g.up[kind] || 0, max: GAME.UPGRADES[kind].max,
      cost: upgradeCost(kind, g.up[kind] || 0)
    })),
    limits: { min: GAME.WITHDRAW_MIN, max: GAME.WITHDRAW_MAX, delay: GAME.WITHDRAW_DELAY },
    /* Сколько секунд осталось до следующего вывода (кулдаун от фарма) */
    withdraw_cd: Math.max(0, (g.last_withdraw || 0) + GAME.WITHDRAW_COOLDOWN - now()),
    /* Автокликер: поломка и сколько осталось до неё */
    auto_broken: g.auto_broken === 1,
    auto_run_left: Math.max(0, GAME.AUTO_RUN_MAX - (g.auto_run_elapsed || 0)),
    auto_repair_cost: GAME.AUTO_REPAIR_COST,
    auto_offline: g.auto_offline_at > 0
  };
}

/** Починка автокликера: 1000 котокоинов ИГРОВОЙ валютой снимает поломку
 *  и запускает новый 30-минутный цикл. Платить можно в любой момент.
 *
 *  ВАЖНО: сбрасываем last_click в текущий момент. Иначе сразу после починки
 *  gameState() вызвал бы accrueAuto(), увидел бы «протухшую» метку прошлого
 *  клика (автокликер сломался давно) и мгновенно доначислил бы до 30 минут
 *  кликов — баланс не убывал бы, а РОС, и наработка тут же добивала бы
 *  AUTO_RUN_MAX, ломая автокликер снова через секунду. */
function gameRepairAuto(userId) {
  const g = gameProfile(userId);
  if (g.up.auto <= 0) throw new DbError('NO_AUTO', 'Автокликер не куплен.', 409);
  if (g.balance < GAME.AUTO_REPAIR_COST) {
    throw new DbError('NOT_ENOUGH',
      `Не хватает ${GAME.AUTO_REPAIR_COST - g.balance} Kotocoin на игровом балансе.`, 409);
  }
  g.balance -= GAME.AUTO_REPAIR_COST;
  g.auto_broken = 0;
  g.auto_run_elapsed = 0;
  /* Новый цикл начинается СЕЙЧАС: не даём доначислить прошлое время */
  g.last_click = now();
  logGameOp(userId, 'repair', -GAME.AUTO_REPAIR_COST, 'Починка автокликера');
  save();
  return { state: gameState(userId) };
}

/** Клик по монете. Кулдаун проверяет сервер — обойти его из браузера нельзя. */
function gameClick(userId) {
  const g = gameProfile(userId);
  const cd = clickCooldown(g);
  const t = now();
  const left = g.last_click + cd - t;
  if (left > 0) {
    throw new DbError('CLICK_COOLDOWN', `Подождите ${left} с до следующего клика.`, 429);
  }
  /* Автокликер досчитывает только ОКНА ДО текущего: текущий кулдаун
     занимает ручной клик. Иначе авто (+6) и рука (+6) складывались бы
     в +12 за один кулдаун. */
  accrueAuto(g, t - cd);
  const gain = clickReward(g);
  g.last_click = t; g.clicks += 1;
  g.balance += gain; g.earned += gain;
  logGameOp(userId, 'click', gain, 'Клик по монете');
  save();
  return { gain, state: gameState(userId) };
}

/** Покупка улучшения. */
function gameUpgrade(userId, kind) {
  if (!isUpgradeKind(kind)) throw new DbError('UPGRADE_UNKNOWN', 'Такого улучшения нет.', 404);
  const u = GAME.UPGRADES[kind];
  if (!u) throw new DbError('UPGRADE_UNKNOWN', 'Такого улучшения нет.', 404);
  const g = gameProfile(userId);
  accrueAuto(g);
  const level = g.up[kind] || 0;
  if (level >= u.max) throw new DbError('UPGRADE_MAX', 'Достигнут максимальный уровень.', 409);
  const cost = upgradeCost(kind, level);
  if (g.balance < cost) {
    throw new DbError('NOT_ENOUGH', `Не хватает ${cost - g.balance} Kotocoin.`, 409);
  }
  g.balance -= cost;
  g.up[kind] = level + 1;
  logGameOp(userId, 'upgrade', -cost, `Улучшение: ${kind} ур. ${level + 1}`);
  save();
  return { level: g.up[kind], cost, state: gameState(userId) };
}

/** Вывод коинов на счёт аккаунта. Границы: от 50 до 100 000. */
function gameWithdraw(userId, amountRaw) {
  const g = gameProfile(userId);
  accrueAuto(g);
  /* Кулдаун между выводами: 30 минут, чтобы нельзя было фармить без остановки */
  const wcd = Math.max(0, (g.last_withdraw || 0) + GAME.WITHDRAW_COOLDOWN - now());
  if (wcd > 0) {
    const mins = Math.ceil(wcd / 60);
    throw new DbError('WITHDRAW_COOLDOWN',
      `Вывод доступен раз в 30 минут. Подождите ещё ${mins} мин.`, 429, { retryAfter: wcd });
  }
  /* Строго число или строка из цифр. Массив [50] тоже приводится
     к 50 через Number(), поэтому проверяем сам тип, а не результат. */
  const okType = typeof amountRaw === 'number'
    || (typeof amountRaw === 'string' && /^\d{1,9}$/.test(amountRaw.trim()));
  if (!okType) throw new DbError('AMOUNT_INVALID', 'Укажите сумму вывода.', 400);
  const amount = Math.floor(Number(amountRaw));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new DbError('AMOUNT_INVALID', 'Укажите сумму вывода.', 400);
  }
  if (amount < GAME.WITHDRAW_MIN) {
    throw new DbError('AMOUNT_MIN', `Минимальная сумма вывода — ${GAME.WITHDRAW_MIN} Kotocoin.`, 400);
  }
  if (amount > GAME.WITHDRAW_MAX) {
    throw new DbError('AMOUNT_MAX', `Максимальная сумма вывода — ${GAME.WITHDRAW_MAX} Kotocoin.`, 400);
  }
  if (amount > g.balance) {
    throw new DbError('NOT_ENOUGH', 'На игровом балансе недостаточно коинов.', 409);
  }
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);

  g.balance -= amount;
  g.withdrawn += amount;
  g.last_withdraw = now();   // запускаем 30-минутный кулдаун до следующего вывода
  /* Счёт аккаунта тоже приводим к числу: испорченное поле обнулило бы вывод */
  u.coins = Math.max(0, Math.floor(num(u.coins))) + amount;
  logGameOp(userId, 'withdraw', amount, 'Вывод на счёт аккаунта');
  save();
  return { amount, coins: u.coins, state: gameState(userId) };
}

/* ------------------------------------------------------------------ */
/*  КЕЙСЫ И ПОДАРКИ                                                     */
/*  Рулетка ЧЕСТНАЯ: результат считает сервер криптостойким генератором  */
/*  crypto.randomInt, а не Math.random в браузере. Проверяемость —       */
/*  через seed и подпись: клиент видит, что итог не подменяли.           */
/* ------------------------------------------------------------------ */

/** Каталог подарков. Продать можно за `sell`, либо оставить себе. */
const GIFTS = {
  plush:    { id: 'plush',    name: 'Плюшевый кот', sell: 15,  image: '/assets/gifts/gift-plush.png' },
  heart:    { id: 'heart',    name: 'Сердечко',     sell: 15,  image: '/assets/gifts/gift-heart.png' },
  balloon:  { id: 'balloon',  name: 'Шарик',        sell: 35,  image: '/assets/gifts/gift-balloon.png' },
  diamond:  { id: 'diamond',  name: 'Алмаз',        sell: 50,  image: '/assets/gifts/gift-diamond.png' },
  firework: { id: 'firework', name: 'Фейерверк',    sell: 100, image: '/assets/gifts/gift-firework.png' },
  /* Трофей блестит: за анимацию отвечает CSS-класс, он приходит клиенту
     полем `shine` — так разметка не гадает по идентификатору подарка. */
  trophy:   { id: 'trophy',   name: 'Трофей',       sell: 100,  shine: true,
              image: '/assets/gifts/gift-trophy.png' },
  icecream: { id: 'icecream', name: 'Мороженка',    sell: 250,  image: '/assets/gifts/gift-icecream.png' },
  laptop:   { id: 'laptop',   name: 'Ноутбук',      sell: 500,  image: '/assets/gifts/gift-laptop.png' },
  beachball:{ id: 'beachball',name: 'Пляжный мяч',  sell: 750,  image: '/assets/gifts/gift-beachball.png' },
  flags:    { id: 'flags',    name: 'Флаги мира',   sell: 1000, image: '/assets/gifts/gift-flags.png' },
  backpack: { id: 'backpack', name: 'Рюкзак Kotogram', sell: 1250,
              image: '/assets/gifts/gift-backpack.png' },
  lollipop: { id: 'lollipop', name: 'Леденец', name_en: 'Lol Pop', sell: 1500,
              image: '/assets/gifts/gift-lollipop.png' },
  goldbar:  { id: 'goldbar',  name: 'Золотой слиток', name_en: 'Gold Bar', sell: 1750, shine: true,
              image: '/assets/gifts/gift-goldbar.png' },
  hackphone:{ id: 'hackphone', name: 'Телефон хакеров', name_en: 'Hacker Phone', sell: 2000,
              image: '/assets/gifts/gift-hackphone.png' },
  chillbar:{ id: 'chillbar', name: 'Chill Bar', name_en: 'Chill Bar', sell: 2250,
              image: '/assets/gifts/gift-chillbar.png' },
  InstantRamen:{ id: 'InstantRamen', name: 'Instant Ramen', name_en: 'Instant Ramen', sell: 2500,
              image: '/assets/gifts/gift-InstantRamen.png' }
};
/* Порядок витрины: от дешёвых к дорогим */
const GIFT_IDS = Object.keys(GIFTS)
  .sort((a, b) => GIFTS[a].sell - GIFTS[b].sell || GIFTS[a].name.localeCompare(GIFTS[b].name, 'ru'));

/* Подарок может быть встроенным (GIFTS) или созданным владельцем (T.customGifts) */
const giftById = (id) => GIFTS[id] || T.customGifts.get(String(id)) || null;
const isGiftId = (k) => Object.hasOwn(GIFTS, String(k)) || T.customGifts.has(String(k));

/* Комиссия при продаже подарка обратно в монеты */
const GIFT_SELL_FEE = 0.15;
const sellPrice = (sell) => Math.max(1, Math.floor(sell * (1 - GIFT_SELL_FEE)));

/* Редкость определяется ценой. Название нигде не показываем — только цвет рамки. */
function giftTier(sell) {
  if (sell >= 5000) return 'godly';
  if (sell >= 1000) return 'legendary';
  if (sell >= 250)  return 'epic';
  if (sell >= 50)   return 'rare';
  return 'common';
}

/* Витрина подарков: что можно купить и подарить. Встроенные + созданные владельцем. */
function giftCatalog() {
  const builtin = GIFT_IDS.map(id => {
    const g = GIFTS[id];
    return {
      gift: g.id, name: g.name, name_en: g.name_en || null, image: g.image, shine: g.shine === true,
      animated: g.animated === true, price: g.sell, sell: sellPrice(g.sell), tier: giftTier(g.sell)
    };
  });
  const custom = [...T.customGifts.values()].map(g => ({
    gift: g.id, name: g.name, name_en: g.name_en || null, image: g.image, shine: g.shine === true,
    animated: g.animated === true, price: g.sell, sell: sellPrice(g.sell), tier: giftTier(g.sell)
  }));
  return [...builtin, ...custom];
}

/* Создать собственный подарок (админка). Картинка — ссылка или data URI,
   animated=true — значит это видео, которое крутится в цикле. */
function createCustomGift({ name, name_en, sell, image, animated }) {
  const nm = String(name || '').trim();
  if (nm.length < 2) throw new DbError('GIFT_NAME', 'Название подарка слишком короткое.', 400);
  if (nm.length > 40) throw new DbError('GIFT_NAME', 'Название длиннее 40 символов.', 400);
  const p = Math.trunc(num(sell));
  if (p < 1 || p > 10000000) throw new DbError('GIFT_PRICE', 'Стоимость от 1 до 10 000 000 Kotocoin.', 400);
  const img = String(image || '').trim();
  if (!img) throw new DbError('GIFT_IMAGE', 'Нужна картинка или видео подарка.', 400);
  const id = 'custom_' + crypto.randomBytes(6).toString('hex');
  T.customGifts.set(id, {
    id, name: nm, name_en: String(name_en || '').trim().slice(0, 40) || null,
    sell: p, image: img, animated: animated === true, shine: false, created_at: now()
  });
  save();
  return {
    gift: id, name: nm, name_en: name_en || null, image: img,
    animated: animated === true, price: p, sell: sellPrice(p), tier: giftTier(p)
  };
}

/* Список подарков, созданных владельцем */
function listCustomGifts() {
  return [...T.customGifts.values()]
    .sort((a, b) => a.created_at - b.created_at)
    .map(g => ({
      gift: g.id, name: g.name, name_en: g.name_en || null, image: g.image,
      animated: g.animated === true, price: g.sell, sell: sellPrice(g.sell), tier: giftTier(g.sell)
    }));
}

/* Комиссия при возврате за удалённый подарок: 20%, т.е. человек получает 80% */
const GIFT_DELETE_REFUND_FEE = 0.20;

/* Удалить созданный подарок. Он исчезает из витрины, а у всех, кто его
 * уже купил, предмет убирается из инвентаря с компенсацией — 80% стоимости
 * за штуку (комиссия 20%) на счёт аккаунта. */
function deleteCustomGift(giftId) {
  const g = T.customGifts.get(String(giftId));
  if (!g) throw new DbError('GIFT_NOT_FOUND', 'Такого подарка нет.', 404);

  const refundPer = Math.max(1, Math.floor(g.sell * (1 - GIFT_DELETE_REFUND_FEE)));

  /* Собираем владельцев и удаляем предметы из инвентаря */
  const items = [...T.gifts.values()].filter(x => x.gift === String(giftId));
  const byOwner = new Map();
  for (const it of items) {
    byOwner.set(it.user_id, (byOwner.get(it.user_id) || 0) + 1);
    T.gifts.delete(it.id);
  }

  let refundedUsers = 0, totalRefunded = 0;
  const affected = [];
  for (const [userId, count] of byOwner) {
    const u = T.users.get(userId);
    if (!u) continue;
    const sum = refundPer * count;
    u.coins = Math.max(0, Math.floor(num(u.coins))) + sum;
    logGameOp(userId, 'gift-delete-refund', sum, `Возврат за удалённый подарок «${g.name}» x${count}`);
    refundedUsers++; totalRefunded += sum;
    affected.push(userId);
  }

  T.customGifts.delete(String(giftId));
  save();
  return { removed: items.length, refundedUsers, totalRefunded, refundPer, affected };
}

/* Кейсы. Сумма шансов в каждом ровно 100 — это проверяется при старте. */
const CASES = {
  standart: {
    id: 'standart', name: 'Standart Kot', price: 10,
    image: '/assets/gifts/case-standart.png',
    drops: [
      { kind: 'coins', amount: 5,   chance: 60 },
      { kind: 'coins', amount: 15,  chance: 20 },
      { kind: 'coins', amount: 50,  chance: 12 },
      { kind: 'coins', amount: 100, chance: 8  }
    ]
  },
  wood: {
    id: 'wood', name: 'Wood Kot', price: 50,
    image: '/assets/gifts/case-wood.png',
    drops: [
      { kind: 'coins', amount: 40,  chance: 67 },
      { kind: 'coins', amount: 250, chance: 23 },
      { kind: 'coins', amount: 500, chance: 9  },
      { kind: 'gift',  gift: 'plush', chance: 1 }
    ]
  },
  release: {
    id: 'release', name: 'Release Kot', price: 100,
    image: '/assets/gifts/case-release.png',
    drops: [
      { kind: 'coins', amount: 25, chance: 70 },
      { kind: 'gift',  gift: 'heart',    chance: 20 },
      { kind: 'gift',  gift: 'diamond',  chance: 7  },
      { kind: 'gift',  gift: 'firework', chance: 3  }
    ]
  }
};
const CASE_IDS = ['standart', 'wood', 'release'];
const isCaseId = (k) => CASE_IDS.includes(String(k));

/* Шансы обязаны давать ровно 100%: ошибка в таблице — это нечестная
   рулетка, поэтому падаем сразу при запуске, а не втихую. */
for (const c of Object.values(CASES)) {
  const sum = c.drops.reduce((s, d) => s + d.chance, 0);
  if (sum !== 100) throw new Error(`[cases] «${c.name}»: сумма шансов ${sum}, должно быть 100`);
}

/** Витрина кейсов для клиента: цены и шансы видны заранее. */
function caseList() {
  return CASE_IDS.map(id => {
    const c = CASES[id];
    return {
      id: c.id, name: c.name, price: c.price, image: c.image,
      drops: c.drops.map(d => ({
        kind: d.kind,
        chance: d.chance,
        amount: d.kind === 'coins' ? d.amount : null,
        gift: d.kind === 'gift' ? GIFTS[d.gift].id : null,
        name: d.kind === 'coins' ? `${d.amount} Kotocoin` : GIFTS[d.gift].name,
        name_en: d.kind === 'gift' ? (GIFTS[d.gift].name_en || null) : null,
        image: d.kind === 'gift' ? GIFTS[d.gift].image : null,
        sell: d.kind === 'gift' ? GIFTS[d.gift].sell : null,
        /* Редкость нужна витрине, чтобы нарисовать подарку такую же рамку,
           как в инвентаре и в окне дарения. */
        tier: d.kind === 'gift' ? giftTier(GIFTS[d.gift].sell) : null,
        shine: d.kind === 'gift' && GIFTS[d.gift].shine === true
      }))
    };
  });
}

/**
 * Честный выбор дропа.
 * Берём случайное целое в диапазоне 0..9999 (шаг 0.01%) криптостойким
 * генератором и идём по накопленной сумме шансов. Никаких «подкруток»
 * под баланс игрока: результат зависит только от таблицы и случайного числа.
 */
function rollDrop(box) {
  const roll = crypto.randomInt(0, 10000);      // 0..9999
  let acc = 0;
  for (const d of box.drops) {
    acc += d.chance * 100;                       // 60% -> 6000
    if (roll < acc) return { drop: d, roll };
  }
  return { drop: box.drops[box.drops.length - 1], roll };
}

/** Открытие кейса. Списывает цену, выдаёт приз, пишет в историю. */
function openCase(userId, caseId) {
  if (!isCaseId(caseId)) throw new DbError('CASE_UNKNOWN', 'Такого кейса нет.', 404);
  const box = CASES[caseId];
  const g = gameProfile(userId);
  accrueAuto(g);

  if (g.balance < box.price) {
    throw new DbError('NOT_ENOUGH', `Не хватает ${box.price - g.balance} Kotocoin.`, 409);
  }
  g.balance -= box.price;
  g.cases = (g.cases || 0) + 1;
  logGameOp(userId, 'case', -box.price, `Открытие кейса: ${box.name}`);

  const { drop, roll } = rollDrop(box);
  const result = { caseId: box.id, caseName: box.name, roll };

  if (drop.kind === 'coins') {
    g.balance += drop.amount;
    g.earned += drop.amount;
    logGameOp(userId, 'case-win', drop.amount, `Выигрыш из «${box.name}»`);
    Object.assign(result, {
      kind: 'coins', amount: drop.amount, chance: drop.chance,
      name: `${drop.amount} Kotocoin`, image: null
    });
  } else {
    const gift = GIFTS[drop.gift];
    const item = addGift(userId, gift.id, box.name);
    logGameOp(userId, 'case-gift', 0, `Подарок из «${box.name}»: ${gift.name}`);
    Object.assign(result, {
      kind: 'gift', gift: gift.id, itemId: item.id, chance: drop.chance,
      name: gift.name, name_en: gift.name_en || null, image: gift.image, shine: gift.shine === true,
      sell: sellPrice(gift.sell),
      price: gift.sell, tier: giftTier(gift.sell), amount: null
    });
  }
  save();
  return { result, state: gameState(userId) };
}

/* ---- Инвентарь подарков ---- */
function addGift(userId, giftId, from = '', extra = {}) {
  if (!isGiftId(giftId)) throw new DbError('GIFT_UNKNOWN', 'Такого подарка нет.', 404);
  const gift = giftById(giftId);
  const id = uid('gift');
  const item = {
    id, user_id: userId, gift: gift.id, from, at: now(),
    giver: extra.giver || null, note: String(extra.note || '').slice(0, GIFT_NOTE_MAX)
  };
  T.gifts.set(id, item);
  save();
  return item;
}

/* Пожелание к подарку: необязательное, не длиннее 100 символов */
const GIFT_NOTE_MAX = 100;

/**
 * Купить подарок и вручить — себе или другому.
 * Платит покупатель со своего ИГРОВОГО баланса, цена равна полной
 * стоимости подарка (комиссия берётся только при обратной продаже).
 */
function sendGift(fromUserId, toUserId, giftId, noteRaw = '', countRaw = 1) {
  if (!isGiftId(giftId)) throw new DbError('GIFT_UNKNOWN', 'Такого подарка нет.', 404);
  const gift = giftById(giftId);

  const to = T.users.get(String(toUserId));
  if (!to) throw new DbError('USER_NOT_FOUND', 'Получатель не найден.', 404);
  if (to.is_bot === 1) throw new DbError('GIFT_TO_BOT', 'Боту подарок не вручить.', 400);
  if (isBanned(to.id)) throw new DbError('USER_BANNED', 'Этот аккаунт заблокирован.', 403);
  const self = String(fromUserId) === String(to.id);
  /* Заблокированному человеку подарки не носим — иначе это обход блокировки */
  if (!self && isBlockedEither(fromUserId, to.id)) {
    throw new DbError('BLOCKED', 'Отправка этому пользователю недоступна.', 403);
  }

  const note = String(noteRaw || '').trim().slice(0, GIFT_NOTE_MAX);

  /* Количество подарков: целое от 1 до 50. По умолчанию — один. */
  let count = Math.floor(Number(countRaw));
  if (!Number.isFinite(count) || count < 1) count = 1;
  if (count > 50) count = 50;

  /* Платим со СЧЁТА АККАУНТА (u.coins), а не с игрового баланса.
     Игровой баланс — это добыча внутри KotoCLICKER; чтобы ей можно было
     распоряжаться в мессенджере, коины сперва выводят на счёт (withdraw).
     Подарок — покупка в мессенджере, значит и деньги берём со счёта. */
  const giver = T.users.get(String(fromUserId));
  if (!giver) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  const coins = Math.max(0, Math.floor(num(giver.coins)));
  const total = gift.sell * count;
  if (coins < total) {
    throw new DbError('NOT_ENOUGH',
      `Не хватает ${total - coins} Kotocoin на счёте. Выведите коины из KotoCLICKER.`, 409);
  }

  giver.coins = coins - total;
  logGameOp(fromUserId, 'gift-buy', -total,
    self ? `Подарок себе: ${gift.name} x${count}` : `Подарок для ${to.display_name}: ${gift.name} x${count}`);
  let item = null;
  for (let i = 0; i < count; i++) {
    item = addGift(to.id, gift.id, self ? 'Себе' : `От ${giver?.display_name || ''}`.trim(),
      { giver: fromUserId, note });
  }

  /* Рейтинг: опыт даёт каждый подарок от 100 котокоинов — по +10 за штуку.
     Подарил 50 штук сразу — получил 500 опыта. Дешёвые не считаются. */
  const xp = gift.sell >= RATING.GIFT_MIN
    ? addRatingXp(fromUserId, RATING.XP_GIFT * count, 'gift')
    : null;

  save();
  return {
    item: { id: item.id, gift: gift.id, name: gift.name, name_en: gift.name_en || null, image: gift.image, at: item.at },
    count,
    gift: { gift: gift.id, name: gift.name, name_en: gift.name_en || null, image: gift.image, shine: gift.shine === true,
            price: gift.sell, tier: giftTier(gift.sell) },
    to: { id: to.id, display_name: to.display_name, username: to.username },
    from: { id: giver?.id || fromUserId, display_name: giver?.display_name || '', username: giver?.username || '' },
    note, self, coins: giver.coins, state: gameState(fromUserId),
    rating: xp ? ratingLevel(giver.rating_xp) : null
  };
}

/** Подарки человека. Одинаковые складываем в стопки — так список читаемее. */
function listGifts(userId) {
  const mine = [...T.gifts.values()].filter(x => x.user_id === userId);
  const byKind = new Map();
  for (const it of mine) {
    const g = giftById(it.gift);
    if (!g) continue;
    if (!byKind.has(it.gift)) {
      byKind.set(it.gift, {
        gift: g.id, name: g.name, name_en: g.name_en || null, image: g.image, shine: g.shine === true,
        animated: g.animated === true,
        price: g.sell,            // сколько стоит подарить
        sell: sellPrice(g.sell),  // сколько дадут при продаже, за вычетом комиссии
        tier: giftTier(g.sell),
        count: 0, items: []
      });
    }
    const row = byKind.get(it.gift);
    row.count += 1;
    row.items.push({ id: it.id, from: it.from, at: it.at, note: it.note || '', giver: it.giver || null });
  }
  /* От дешёвых к дорогим — так витрина читается привычнее */
  const list = [...byKind.values()].sort((a, b) => a.price - b.price || a.name.localeCompare(b.name, 'ru'));
  return { total: mine.length, value: mine.reduce((s, i) => s + (giftById(i.gift)?.sell || 0), 0), list };
}

const giftsCount = (userId) =>
  [...T.gifts.values()].filter(x => x.user_id === userId).length;

/** Продажа подарка: монеты идут на ИГРОВОЙ баланс, вывести их можно как обычно. */
function sellGift(userId, itemId) {
  const it = T.gifts.get(String(itemId));
  if (!it || it.user_id !== userId) throw new DbError('GIFT_NOT_FOUND', 'Подарок не найден.', 404);
  const gift = giftById(it.gift);
  if (!gift) throw new DbError('GIFT_UNKNOWN', 'Такого подарка нет.', 404);

  T.gifts.delete(it.id);
  const amount = sellPrice(gift.sell);      // за вычетом комиссии 15%
  /* Деньги идут на РЕАЛЬНЫЙ баланс (счёт аккаунта), а не в игру */
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  u.coins = Math.max(0, Math.floor(num(u.coins))) + amount;
  logGameOp(userId, 'gift-sell', amount, `Продажа: ${gift.name}`);
  save();
  return {
    sold: gift.id, amount, price: gift.sell, fee: gift.sell - amount,
    coins: u.coins, state: gameState(userId), gifts: listGifts(userId)
  };
}

/** Продать все одинаковые сразу — удобно, когда накопилась стопка. */
function sellGiftsOfKind(userId, giftId) {
  if (!isGiftId(giftId)) throw new DbError('GIFT_UNKNOWN', 'Такого подарка нет.', 404);
  const mine = [...T.gifts.values()].filter(x => x.user_id === userId && x.gift === giftId);
  if (!mine.length) throw new DbError('GIFT_NOT_FOUND', 'Подарков этого вида нет.', 404);
  const gift = giftById(giftId);
  for (const it of mine) T.gifts.delete(it.id);
  const total = sellPrice(gift.sell) * mine.length;
  /* Деньги идут на РЕАЛЬНЫЙ баланс (счёт аккаунта) */
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  u.coins = Math.max(0, Math.floor(num(u.coins))) + total;
  logGameOp(userId, 'gift-sell', total, `Продажа: ${gift.name} x${mine.length}`);
  save();
  return {
    sold: giftId, count: mine.length, amount: total,
    price: gift.sell * mine.length, fee: gift.sell * mine.length - total,
    coins: u.coins, state: gameState(userId), gifts: listGifts(userId)
  };
}

/** Баланс счёта аккаунта и последние операции — для окна «Kotocoin». */
/* Операции СЧЁТА АККАУНТА. Внутренняя кухня кликера (клики, покупка
   улучшений, открытие кейсов) сюда не относится: там ходит игровой баланс,
   а здесь — коины аккаунта. В выписку попадает только то, что реально
   меняло счёт: вывод из игры и траты вне бота. */
const ACCOUNT_OP_KINDS = new Set(['withdraw', 'purchase', 'stars', 'gift-buy', 'refund-account',
  /* Реакция котокоинами, вывод дохода канала, оплата Premium, продажа подарков,
     вход в категорию ограниченных подарков, плата за сообщение и возврат за
     удалённый подарок двигают счёт */
  'coin-react', 'channel', 'premium', 'gift-sell', 'limited-pass', 'message-fee', 'gift-delete-refund']);

/* ------------------------------------------------------------------ */
/*  КАТЕГОРИЯ ОГРАНИЧЕННЫХ ПОДАРКОВ                                     */
/*  Лот с ОБЩИМ стоком и таймером: цена падает каждые 30 с, по истечении */
/*  5 минут лот сгорает. Сток общий на всех — купил один, стало 499/500. */
/* ------------------------------------------------------------------ */
const LIMITED_LOT_DURATION = 300;       // 5 минут
const LIMITED_STEP = 1000;              // минус столько каждые 5 с
const LIMITED_INTERVAL = 5;
const LIMITED_STOCK = 500;
const LIMITED_START_PRICE = 1000000;
const LIMITED_MIN_PRICE = 10000;
const LIMITED_BUY_CD = 30;              // покупка раз в 30 с
const LIMITED_PASS_COST = 100000;       // вход без Premium (счёт аккаунта)
const LIMITED_LOT_KEY = 'limited-lot';

/* --- Аукцион: ручной лот, который выставляет владелец в админ-панели --- */
const ADMIN_AUCTION_KEY = 'admin-auction-lot';
const AUCTION_PRICE_MIN = 10000;         // от 10 тысяч
const AUCTION_PRICE_MAX = 10000000;      // до 10 миллионов
const AUCTION_STOCK_MAX = 500;           // максимум единиц в лоте

/* Подарки, из которых по кругу формируется лот */
const LIMITED_POOL = ['heart', 'plush', 'balloon', 'diamond', 'firework', 'icecream'];

function limitedLotRaw() {
  return T.settings.get(LIMITED_LOT_KEY) || null;
}

/* Ручной лот владельца (если выставлен) */
function auctionLotRaw() {
  return T.settings.get(ADMIN_AUCTION_KEY) || null;
}

/* Активный лот аукциона: сперва ручной (владелец), затем авто.
   Возвращает { raw, giftId, price, fromAdmin } или null; заодно чистит
   истёкшие/распроданные лоты, чтобы пустые слоты не копились. */
function currentLot() {
  const t = now();
  const adminLot = auctionLotRaw();
  if (adminLot) {
    if (t >= adminLot.expiresAt || adminLot.stock <= 0) {
      T.settings.delete(ADMIN_AUCTION_KEY);
      save();
    } else {
      return { raw: adminLot, giftId: adminLot.giftId, price: adminLot.price, fromAdmin: true };
    }
  }
  const autoLot = limitedLotRaw();
  if (autoLot) {
    if (t >= autoLot.expiresAt || autoLot.stock <= 0) {
      T.settings.delete(LIMITED_LOT_KEY);
      save();
    } else {
      const elapsed = Math.max(0, t - autoLot.startedAt);
      const price = Math.max(LIMITED_MIN_PRICE,
        autoLot.initialPrice - Math.floor(elapsed / LIMITED_INTERVAL) * LIMITED_STEP);
      return { raw: autoLot, giftId: autoLot.giftId, price, fromAdmin: false };
    }
  }
  return null;
}

/* Активный лот для показа в игре (или null) */
function limitedLotState() {
  const lot = currentLot();
  if (!lot) return null;
  const t = now();
  const g = giftById(lot.giftId);
  return {
    giftId: lot.giftId,
    name: g ? g.name : lot.giftId,
    name_en: g && g.name_en ? g.name_en : null,
    image: g ? g.image : null,
    animated: g ? g.animated === true : false,
    stock: lot.raw.stock,
    maxStock: lot.raw.maxStock,
    price: lot.price,
    endsIn: Math.max(0, lot.raw.expiresAt - t),
    /* У ручного лота цена фиксированная — не падает */
    nextDrop: lot.fromAdmin
      ? 0
      : Math.max(0, LIMITED_INTERVAL - ((Math.max(0, t - lot.raw.startedAt)) % LIMITED_INTERVAL)),
    manual: lot.fromAdmin
  };
}

/* Новый лот создаётся, когда предыдущий истёк или распродан */
function ensureLimitedLot() {
  const cur = limitedLotState();
  if (cur) return cur;
  const giftId = LIMITED_POOL[Math.floor(Math.random() * LIMITED_POOL.length)];
  const t = now();
  T.settings.set(LIMITED_LOT_KEY, {
    giftId,
    stock: LIMITED_STOCK,
    maxStock: LIMITED_STOCK,
    initialPrice: LIMITED_START_PRICE,
    startedAt: t,
    expiresAt: t + LIMITED_LOT_DURATION
  });
  save();
  return limitedLotState();
}

/* Текущий лот для админ-панели (не чистит истёкшее — просто показывает) */
function auctionLotView() {
  const lot = auctionLotRaw();
  if (!lot) return null;
  const t = now();
  if (t >= lot.expiresAt || lot.stock <= 0) return null;
  const g = giftById(lot.giftId);
  return {
    giftId: lot.giftId,
    name: g ? g.name : lot.giftId,
    name_en: g && g.name_en ? g.name_en : null,
    image: g ? g.image : null,
    animated: g ? g.animated === true : false,
    shine: g ? g.shine === true : false,
    stock: lot.stock,
    maxStock: lot.maxStock,
    price: lot.price,
    endsIn: Math.max(0, lot.expiresAt - t)
  };
}

/* Владелец выставляет подарок на аукцион: фиксированная цена, 5 минут */
function adminSetAuctionLot({ giftId, stock, price }) {
  if (!isGiftId(giftId)) throw new DbError('GIFT_UNKNOWN', 'Такого подарка нет.', 404);
  const n = Math.trunc(num(stock));
  if (n < 1 || n > AUCTION_STOCK_MAX) {
    throw new DbError('AUCTION_STOCK', `Сток от 1 до ${AUCTION_STOCK_MAX}.`, 400);
  }
  const p = Math.trunc(num(price));
  if (p < AUCTION_PRICE_MIN || p > AUCTION_PRICE_MAX) {
    throw new DbError('AUCTION_PRICE', 'Цена от 10 000 до 10 000 000.', 400);
  }
  const t = now();
  T.settings.set(ADMIN_AUCTION_KEY, {
    giftId, stock: n, maxStock: n, price: p, fixed: true,
    startedAt: t, expiresAt: t + LIMITED_LOT_DURATION
  });
  save();
  return auctionLotView();
}

/* Доступ: Premium или купленный пропуск */
function limitedAccess(userId) {
  const u = T.users.get(userId);
  if (!u) return false;
  if (premiumActive(u)) return true;
  const g = gameProfile(userId);
  return g.limited_pass === 1;
}

function limitedShopState(userId) {
  return {
    access: limitedAccess(userId),
    pass_cost: LIMITED_PASS_COST,
    lot: ensureLimitedLot()
  };
}

/* Вход без Premium: 100 000 со счёта аккаунта (разово) */
function unlockLimitedPass(userId) {
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  if (premiumActive(u)) throw new DbError('ALREADY_PREMIUM', 'С Premium вход уже открыт.', 409);
  const g = gameProfile(userId);
  if (g.limited_pass === 1) throw new DbError('ALREADY_UNLOCKED', 'Категория уже открыта.', 409);
  const coins = Math.max(0, Math.floor(num(u.coins)));
  if (coins < LIMITED_PASS_COST) {
    throw new DbError('NOT_ENOUGH',
      `Не хватает ${LIMITED_PASS_COST - coins} Kotocoin на счёте.`, 409);
  }
  u.coins = coins - LIMITED_PASS_COST;
  g.limited_pass = 1;
  logGameOp(userId, 'limited-pass', -LIMITED_PASS_COST, 'Вход в категорию подарков');
  save();
  return { coins: u.coins, shop: limitedShopState(userId) };
}

/* Покупка лота: игровой валютой, раз в 30 с, общий сток */
function buyLimitedGift(userId) {
  if (!limitedAccess(userId)) throw new DbError('NO_ACCESS', 'Откройте категорию, чтобы покупать.', 403);
  const g = gameProfile(userId);
  const t = now();
  const cdLeft = (g.limited_last_buy || 0) + LIMITED_BUY_CD - t;
  if (cdLeft > 0) {
    throw new DbError('LIMITED_BUY_CD', `Покупка раз в 30 секунд. Подождите ${cdLeft} с.`, 429, { retryAfter: cdLeft });
  }
  const lot = currentLot();
  if (!lot) {
    throw new DbError('LOT_EMPTY', 'Этот подарок уже разобрали.', 409);
  }
  const price = lot.price;
  if (g.balance < price) {
    throw new DbError('NOT_ENOUGH', `Не хватает ${price - g.balance} Kotocoin на игровом балансе.`, 409);
  }
  g.balance -= price;
  lot.raw.stock -= 1;
  g.limited_last_buy = t;
  addGift(userId, lot.giftId, 'Аукцион');
  logGameOp(userId, 'limited-buy', -price, `Покупка: ${giftById(lot.giftId) ? giftById(lot.giftId).name : lot.giftId}`);
  if (lot.raw.stock <= 0) {
    if (lot.fromAdmin) T.settings.delete(ADMIN_AUCTION_KEY);
    else T.settings.delete(LIMITED_LOT_KEY);
  }
  save();
  return {
    price,
    coins: g.balance,
    stock: Math.max(0, lot.raw.stock),
    gifts: listGifts(userId),
    state: gameState(userId),
    lot: limitedLotState()
  };
}

function coinAccount(userId) {
  const u = T.users.get(userId);
  if (!u) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  const ops = [...T.gameOps.values()]
    .filter(o => o.user_id === userId && ACCOUNT_OP_KINDS.has(o.kind))
    .sort((a, b) => b.at - a.at)
    .slice(0, 60);
  return { coins: u.coins || 0, ops };
}

/* ---- Экономика целиком: для второй вкладки статистики в админке ---- */
function coinEconomy() {
  const day = 86400, t = now();
  const profiles = [...T.game.values()];
  const ops = [...T.gameOps.values()];

  const inGame = profiles.reduce((s, g) => s + (g.balance || 0), 0);
  const onAccounts = [...T.users.values()].reduce((s, u) => s + (u.coins || 0), 0);
  const mined = profiles.reduce((s, g) => s + (g.earned || 0), 0);
  const withdrawn = profiles.reduce((s, g) => s + (g.withdrawn || 0), 0);
  const clicks = profiles.reduce((s, g) => s + (g.clicks || 0), 0);
  const spent = ops.filter(o => o.kind === 'upgrade').reduce((s, o) => s + Math.abs(o.amount), 0);

  const players = profiles.filter(g => g.started && !isBot(g.user_id)).length;
  const active = profiles.filter(g => !isBot(g.user_id) && t - (g.last_click || 0) < day).length;

  const minedToday = ops.filter(o => t - o.at < day && ['click', 'auto'].includes(o.kind))
    .reduce((s, o) => s + o.amount, 0);
  const withdrawToday = ops.filter(o => t - o.at < day && o.kind === 'withdraw')
    .reduce((s, o) => s + o.amount, 0);

  const top = profiles
    .filter(g => !isBot(g.user_id))
    .map(g => {
      const u = T.users.get(g.user_id);
      return u ? {
        id: u.id, username: u.username, display_name: u.display_name,
        avatar: u.avatar, avatar_color: u.avatar_color,
        balance: g.balance, earned: g.earned, coins: u.coins || 0, clicks: g.clicks
      } : null;
    })
    .filter(Boolean)
    .sort((a, b) => (b.balance + b.coins) - (a.balance + a.coins))
    .slice(0, 10);

  /* Кейсы и подарки — часть той же экономики */
  const casesOpened = profiles.reduce((s, g) => s + (g.cases || 0), 0);
  const casesSpent = ops.filter(o => o.kind === 'case').reduce((s, o) => s + Math.abs(o.amount), 0);
  const casesWon = ops.filter(o => o.kind === 'case-win').reduce((s, o) => s + o.amount, 0);
  const giftsSold = ops.filter(o => o.kind === 'gift-sell').reduce((s, o) => s + o.amount, 0);
  const giftsOwned = T.gifts.size;
  const giftsValue = [...T.gifts.values()].reduce((s, i) => s + (giftById(i.gift)?.sell || 0), 0);
  const giftsByKind = {};
  for (const gid of GIFT_IDS) {
    giftsByKind[gid] = [...T.gifts.values()].filter(i => i.gift === gid).length;
  }

  const levels = {};
  for (const kind of UPGRADE_KINDS) {
    levels[kind] = profiles.reduce((s, g) => s + (g.up?.[kind] || 0), 0);
  }

  return {
    supply: inGame + onAccounts,          // всего котокоинов в мире
    inGame, onAccounts, mined, withdrawn, spent, clicks,
    players, active, minedToday, withdrawToday,
    avg: players ? Math.round((inGame + onAccounts) / players) : 0,
    top, levels,
    casesOpened, casesSpent, casesWon, giftsOwned, giftsValue, giftsSold, giftsByKind,
    /* Сходится ли касса кейсов: сколько внесли против того, сколько выдали */
    casesMargin: casesSpent - casesWon
  };
}

/* ---- Системный аккаунт бота ---- */
/** Бот создаётся один раз при старте сервера и живёт как обычный
 *  пользователь с флагом is_bot: так он попадает в поиск и в чаты,
 *  но получает особые запреты (контакты, звонки, дата рождения). */
function ensureBot(avatar = null) {
  let bot = getUserByUsername(BOT_USERNAME);
  if (!bot) {
    const id = uid('usr');
    T.users.set(id, {
      id, username: BOT_USERNAME, display_name: BOT_NAME,
      bio: BOT_ABOUT, email: null,
      avatar_color: '#E5A03D', avatar: avatar || null,
      pw_salt: null, pw_hash: null, pw_changed_at: null,
      public_key: null, last_seen: now(), online: 1,
      privacy_last_seen: 'everybody', privacy_calls: 'nobody', privacy_search: 1,
      theme: 'dark', created_at: now(),
      is_admin: 0, verified: 1,      // синяя галочка: официальный бот
      silenced_until: null,
      is_bot: 1, premium_until: 0, birthday: null, coins: 0
    });
    claimUsername(BOT_USERNAME, 'user', id);
    save();
    bot = T.users.get(id);
  }
  /* Каждый запуск чиним то, что могли испортить: бот всегда онлайн,
     всегда с синей галочкой и без даты рождения. */
  let ch = false;
  if (bot.is_bot !== 1) { bot.is_bot = 1; ch = true; }
  if (bot.verified !== 1) { bot.verified = 1; ch = true; }
  if (bot.online !== 1) { bot.online = 1; ch = true; }
  if (bot.birthday) { bot.birthday = null; ch = true; }
  if (bot.privacy_calls !== 'nobody') { bot.privacy_calls = 'nobody'; ch = true; }
  if (avatar && !bot.avatar) { bot.avatar = avatar; ch = true; }
  if (bot.display_name !== BOT_NAME) { bot.display_name = BOT_NAME; ch = true; }
  if (ch) save();
  return bot;
}

const getBot = () => getUserByUsername(BOT_USERNAME) || null;
const isBot = (u) => {
  const rec = typeof u === 'string' ? T.users.get(u) : u;
  return !!rec && rec.is_bot === 1;
};

/* ------------------------------------------------------------------ */
/*  KOTO ASSISTANT — бот-нейросеть (Alpha v1.0)                        */
/* ------------------------------------------------------------------ */
const ASSISTANT_USERNAME = ASSISTANT_USERNAME_RESERVED;
const ASSISTANT_NAME = 'Koto Assistant';
const ASSISTANT_ABOUT = 'Искусственный интеллект Kotogram. Отвечает на вопросы, решает математику, '
  + 'пишет код и делится проверенными ссылками. Альфа версия v1.0.';

function ensureAssistantBot(avatar = null) {
  let bot = getUserByUsername(ASSISTANT_USERNAME);
  if (!bot) {
    const id = uid('usr');
    T.users.set(id, {
      id, username: ASSISTANT_USERNAME, display_name: ASSISTANT_NAME,
      bio: ASSISTANT_ABOUT, email: null,
      avatar_color: '#5B3FA8', avatar: avatar || null,
      pw_salt: null, pw_hash: null, pw_changed_at: null,
      public_key: null, last_seen: now(), online: 1,
      privacy_last_seen: 'everybody', privacy_calls: 'nobody', privacy_search: 1,
      theme: 'dark', created_at: now(),
      is_admin: 0, verified: 1,      // синяя галочка: официальный бот, снять нельзя
      silenced_until: null,
      is_bot: 1, premium_until: 0, birthday: null, coins: 0
    });
    claimUsername(ASSISTANT_USERNAME, 'user', id);
    save();
    bot = T.users.get(id);
  }
  let ch = false;
  if (bot.is_bot !== 1) { bot.is_bot = 1; ch = true; }
  if (bot.verified !== 1) { bot.verified = 1; ch = true; }
  if (bot.online !== 1) { bot.online = 1; ch = true; }
  if (bot.birthday) { bot.birthday = null; ch = true; }
  if (bot.privacy_calls !== 'nobody') { bot.privacy_calls = 'nobody'; ch = true; }
  if (avatar && !bot.avatar) { bot.avatar = avatar; ch = true; }
  if (bot.display_name !== ASSISTANT_NAME) { bot.display_name = ASSISTANT_NAME; ch = true; }
  if (bot.bio !== ASSISTANT_ABOUT) { bot.bio = ASSISTANT_ABOUT; ch = true; }
  if (ch) save();
  return bot;
}
const getAssistant = () => getUserByUsername(ASSISTANT_USERNAME) || null;

function adminStats() {
  /* Боты — не пользователи: в статистике их не считаем, иначе не отличить
     реальных игроков от служебных аккаунтов. */
  const users = [...T.users.values()].filter(u => u.is_bot !== 1);
  const day = 86400, t = now();
  return {
    users: users.length,
    online: users.filter(u => u.online).length,
    banned: [...T.bans.keys()].filter(id => isBanned(id)).length,
    verified: users.filter(u => u.verified).length,
    chats: T.chats.size,
    messages: T.messages.size,
    newToday: users.filter(u => t - u.created_at < day).length,
    newWeek: users.filter(u => t - u.created_at < day * 7).length
  };
}

/* ------------------------------------------------------------------ */
/*  ИМЕНИННИКИ СРЕДИ КОНТАКТОВ                                         */
/* ------------------------------------------------------------------ */
const greetKey = (fromId, toId, year) => `${fromId}|${toId}|${year}`;

/* Поздравлять можно только тех, кто есть в контактах */
function birthdaysToday(viewerId) {
  const out = [];
  const year = new Date().getFullYear();
  for (const c of T.contacts.values()) {
    if (c.owner_id !== viewerId) continue;
    const u = T.users.get(c.user_id);
    if (!u || !isBirthdayToday(u.birthday)) continue;
    if (isBlockedEither(viewerId, u.id)) continue;
    out.push({
      id: u.id, username: u.username, display_name: u.display_name,
      avatar: u.avatar, avatar_color: u.avatar_color,
      birthday: u.birthday, age: ageOf(u.birthday),
      greeted: T.greetings.has(greetKey(viewerId, u.id, year))
    });
  }
  return out.sort((a, b) => a.display_name.localeCompare(b.display_name, 'ru'));
}

/* Отмечаем поздравление. false — значит в этом году уже поздравляли. */
function markGreeted(fromId, toId) {
  const year = new Date().getFullYear();
  const key = greetKey(fromId, toId, year);
  if (T.greetings.has(key)) return false;
  T.greetings.set(key, { at: now() });
  save();
  return true;
}

const wasGreeted = (fromId, toId) =>
  T.greetings.has(greetKey(fromId, toId, new Date().getFullYear()));

function listUsers(exceptId, limit = 200) {
  return [...T.users.values()]
    .filter(u => u.id !== exceptId && !isBanned(u.id))
    .sort((a, b) => a.display_name.localeCompare(b.display_name, 'ru'))
    .slice(0, limit)
    .map(u => ({ id: u.id, username: u.username, display_name: u.display_name,
      bio: u.bio, avatar_color: u.avatar_color, avatar: u.avatar,
      avatar_frame: u.avatar_frame || null,
      online: u.is_bot === 1 ? 1 : u.online, last_seen: u.last_seen,
      verified: u.verified || 0, is_admin: isAdmin(u), is_bot: u.is_bot === 1,
      premium: premiumActive(u) }));
}

/* ------------------------------------------------------------------ */
/*  РОЗЫГРЫШИ (канал): приз — подарок или котокоины                    */
/* ------------------------------------------------------------------ */
const GIVEAWAY_GIFT_MIN = 1, GIVEAWAY_GIFT_MAX = 10;
const GIVEAWAY_COINS_MIN = 100, GIVEAWAY_COINS_MAX = 1000000;
const GIVEAWAY_WINNERS_MIN = 1, GIVEAWAY_WINNERS_MAX = 100;
const GIVEAWAY_SUBSCRIBE_MAX = 3;
const GIVEAWAY_RUSH_COST = 100;       // плата, чтобы запустить второй розыгрыш, пока идёт первый

const giveawayIsActive = (g) => g && g.status === 'active' && g.ends_at > now();

function activeGiveaway(chatId) {
  for (const g of T.giveaways.values()) if (g.chat_id === chatId && giveawayIsActive(g)) return g;
  return null;
}

/* Сколько подарков данного вида в инвентаре владельца */
function giftCountOf(userId, giftId) {
  return [...T.gifts.values()].filter(x => x.user_id === userId && x.gift === giftId).length;
}

/* Изъять count подарков из инвентаря. false — если не хватает. */
function takeGifts(userId, giftId, count) {
  const mine = [...T.gifts.values()].filter(x => x.user_id === userId && x.gift === giftId);
  if (mine.length < count) return false;
  mine.slice(0, count).forEach(it => T.gifts.delete(it.id));
  return true;
}

/* Превратить ссылку вида «t.me/name», «@name», «name» или код приглашения в чат */
function resolveChatLink(link) {
  let s = String(link || '').trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '').replace(/^www\./, '');
  s = s.replace(/^(t\.me|telegram\.me|tg\.me)\//, '').replace(/^\+/, '');
  s = s.replace(/^@/, '');
  const rec = IDX.usernames.get(s);
  if (rec && rec.kind === 'chat') return T.chats.get(rec.id);
  if (T.invites.has(s)) return T.chats.get(T.invites.get(s).chatId);
  return null;
}

/* Представление розыгрыша для клиента */
function giveawayView(gaId, viewerId) {
  const g = T.giveaways.get(gaId);
  if (!g) return null;
  const entries = [...T.giveawayEntries.values()].filter(e => e.giveaway_id === gaId);
  const participantIds = new Set(entries.map(e => e.user_id));
  return {
    id: g.id, message_id: g.message_id, chat_id: g.chat_id, owner_id: g.owner_id,
    title: g.title, description: g.description,
    prize: g.prize,
    prize_name: g.prize.type === 'gift' ? (giftById(g.prize.giftId)?.name || '') : null,
    prize_image: g.prize.type === 'gift' ? (giftById(g.prize.giftId)?.image || null) : null,
    prize_animated: g.prize.type === 'gift' ? (giftById(g.prize.giftId)?.animated === true) : false,
    prize_shine: g.prize.type === 'gift' ? (giftById(g.prize.giftId)?.shine === true) : false,
    ends_at: g.ends_at,
    subscribe_channels: g.subscribe_channels || [],
    winners_count: g.winners_count,
    participants: entries.length,
    status: g.status,
    entered: participantIds.has(viewerId),
    winners: g.winners,
    is_owner: String(viewerId) === String(g.owner_id),
    ends_in: Math.max(0, g.ends_at - now())
  };
}

function getGiveawayByMessage(messageId, viewerId) {
  for (const g of T.giveaways.values()) if (g.message_id === messageId) return giveawayView(g.id, viewerId);
  return null;
}

/* Создание розыгрыша. Приз — на каждого победителя. */
function createGiveaway({ ownerId, chatId, prizeType, giftId, giftCount, coinsAmount,
                         title, description, endsAt, subscribeChannels, winnersCount, allowActive = false }) {
  const chat = T.chats.get(chatId);
  if (!chat || chat.type !== 'channel') throw new DbError('CHAT_NOT_FOUND', 'Канал не найден.', 404);
  if (String(chat.owner_id) !== String(ownerId)) {
    throw new DbError('FORBIDDEN', 'Розыгрыш может создать только владелец канала.', 403);
  }
  if (activeGiveaway(chatId) && !allowActive) {
    throw new DbError('GIVEAWAY_ACTIVE', 'В канале уже идёт розыгрыш. Дождитесь завершения или оплатите 100 Kotocoin.', 409);
  }

  const t = String(title || '').trim();
  if (!t) throw new DbError('GIVEAWAY_TITLE', 'Укажите название розыгрыша.', 400);

  const winners = Math.trunc(num(winnersCount)) || 0;
  if (winners < GIVEAWAY_WINNERS_MIN || winners > GIVEAWAY_WINNERS_MAX) {
    throw new DbError('GIVEAWAY_WINNERS', 'Победителей от 1 до 100.', 400);
  }

  let prize;
  if (prizeType === 'gift') {
    if (!isGiftId(giftId)) throw new DbError('GIFT_UNKNOWN', 'Такого подарка нет.', 404);
    const n = Math.trunc(num(giftCount)) || 0;
    if (n < GIVEAWAY_GIFT_MIN || n > GIVEAWAY_GIFT_MAX) {
      throw new DbError('GIVEAWAY_GIFT_COUNT', 'Подарков от 1 до 10.', 400);
    }
    prize = { type: 'gift', giftId, count: n };
  } else if (prizeType === 'coins') {
    const n = Math.trunc(num(coinsAmount)) || 0;
    if (n < GIVEAWAY_COINS_MIN || n > GIVEAWAY_COINS_MAX) {
      throw new DbError('GIVEAWAY_COINS', 'Котокоинов от 100 до 1 000 000.', 400);
    }
    prize = { type: 'coins', amount: n };
  } else {
    throw new DbError('GIVEAWAY_PRIZE', 'Выберите приз: подарок или котокоины.', 400);
  }

  if (Number(endsAt) <= now()) throw new DbError('GIVEAWAY_TIME', 'Время окончания уже прошло.', 400);

  const subs = (Array.isArray(subscribeChannels) ? subscribeChannels : [])
    .map(s => String(s || '').trim()).filter(Boolean).slice(0, GIVEAWAY_SUBSCRIBE_MAX);

  /* Списание приза у владельца: на каждого победителя */
  const owner = T.users.get(ownerId);
  if (!owner) throw new DbError('USER_NOT_FOUND', 'Пользователь не найден.', 404);
  if (prize.type === 'gift') {
    const total = prize.count * winners;
    if (giftCountOf(ownerId, prize.giftId) < total) {
      throw new DbError('NOT_ENOUGH_GIFTS', `Нужно ${total} подарков — у вас их не хватает.`, 409);
    }
    if (!takeGifts(ownerId, prize.giftId, total)) {
      throw new DbError('NOT_ENOUGH_GIFTS', 'У вас не хватает таких подарков.', 409);
    }
  } else {
    const total = prize.amount * winners;
    if ((Number(owner.coins) || 0) < total) {
      throw new DbError('NOT_ENOUGH_COINS', `Нужно ${total} Kotocoin — на счёте не хватает.`, 409);
    }
    owner.coins = (Number(owner.coins) || 0) - total;
    logGameOp(ownerId, 'giveaway', -total, `Розыгрыш «${t}»`);
  }

  const messageId = uid('msg'), gaId = uid('ga');
  const row = {
    id: messageId, chat_id: chatId, sender_id: ownerId, kind: 'giveaway',
    body: t, encrypted: 0, iv: null, media_url: null, media_name: null,
    media_size: null, mime: null, duration: null, reply_to: null, edited: 0, views: 1,
    created_at: now(), seq: ++seqCounter
  };
  T.messages.set(messageId, row);
  listAdd(IDX.chatMessages, chatId, messageId);

  T.giveaways.set(gaId, {
    id: gaId, message_id: messageId, chat_id: chatId, owner_id: ownerId,
    prize, title: t, description: String(description || '').trim().slice(0, 500),
    ends_at: Number(endsAt), subscribe_channels: subs, winners_count: winners,
    status: 'active', winners: null, created_at: now()
  });

  save();
  return { message: hydrate(row), giveaway: giveawayView(gaId, ownerId) };
}

/* Участие в розыгрыше */
function enterGiveaway(userId, gaId) {
  const g = T.giveaways.get(gaId);
  if (!g) throw new DbError('GIVEAWAY_NOT_FOUND', 'Розыгрыш не найден.', 404);
  if (g.status !== 'active' || g.ends_at <= now()) {
    finishGiveaway(gaId);
    throw new DbError('GIVEAWAY_ENDED', 'Розыгрыш завершён.', 409);
  }
  if (String(userId) === String(g.owner_id)) {
    throw new DbError('GIVEAWAY_OWNER', 'Владелец канала не может участвовать в своём розыгрыше.', 403);
  }
  if (!isMember(g.chat_id, userId)) {
    throw new DbError('GIVEAWAY_NOT_SUB', 'Нужно быть подписчиком канала.', 403);
  }
  for (const link of (g.subscribe_channels || [])) {
    const target = resolveChatLink(link);
    if (!target || !isMember(target.id, userId)) {
      throw new DbError('GIVEAWAY_SUB_REQ', 'Для участия подпишитесь на все указанные каналы.', 403);
    }
  }
  const key = `${gaId}|${userId}`;
  if (T.giveawayEntries.has(key)) throw new DbError('GIVEAWAY_ENTERED', 'Вы уже участвуете.', 409);
  T.giveawayEntries.set(key, { giveaway_id: gaId, user_id: userId, at: now() });
  save();
  return giveawayView(gaId, userId);
}

/* Подведение итогов: случайные победители из участников */
function finishGiveaway(gaId) {
  const g = T.giveaways.get(gaId);
  if (!g) return null;
  if (g.status !== 'active') return giveawayView(gaId, null);

  const entries = [...T.giveawayEntries.values()].filter(e => e.giveaway_id === gaId);
  const pool = entries.map(e => e.user_id);
  const count = Math.min(g.winners_count, pool.length);

  /* Честный выбор через crypto.randomInt — как в рулетке */
  const winners = [];
  for (let i = 0; i < count; i++) {
    const idx = crypto.randomInt(pool.length);
    winners.push(pool[idx]);
    pool.splice(idx, 1);
  }

  const winRows = [];
  for (const wId of winners) {
    const u = T.users.get(wId);
    if (!u) continue;
    if (g.prize.type === 'gift') {
      for (let i = 0; i < g.prize.count; i++) addGift(wId, g.prize.giftId, `Розыгрыш «${g.title}»`);
    } else {
      u.coins = (Number(u.coins) || 0) + g.prize.amount;
      logGameOp(wId, 'giveaway', g.prize.amount, `Выигрыш в розыгрыше «${g.title}»`);
    }
    winRows.push({ userId: wId, username: u.username || null, display_name: u.display_name });
  }

  g.status = 'finished';
  g.winners = winRows;
  save();
  return giveawayView(gaId, null);
}

/* Все просроченные розыгрыши доводим до итогов (зовётся по таймеру) */
function settleDueGiveaways() {
  const due = [];
  for (const g of T.giveaways.values()) {
    if (g.status === 'active' && g.ends_at <= now()) due.push(g.id);
  }
  return due.map(finishGiveaway);
}

module.exports = {
  T, IDX, DbError, GROUP_MEMBER_LIMIT, uid, now, persistNow,
  createUser, getUser, getUserByUsername, updateUser, changeUsername, setPresence,
  isUsernameTaken, createSavedMessages,
  getOrCreatePrivateChat, createGroup, createChannel, getChat, isMember, memberCount, getRole,
  isChatAdmin, updateChat, memberIdsOf, CHANNEL_REACTIONS, CHANNEL_STYLES, styleColor,
  reactionsOf, toggleReaction, registerView, registerViews,
  /* закреплённые сообщения */
  pinMessage, unpinMessage, unpinAll, listPinned, pinnedIds, canPin, PIN_LIMIT,
  /* котокоин-реакции и монетизация каналов */
  coinReactionsOf, sendCoinReaction, channelStats, channelWithdraw, ownedChannel,
  COIN_REACT_MIN, COIN_REACT_MAX, CHAN_WITHDRAW_MIN, CHAN_WITHDRAW_MAX, CHAN_WITHDRAW_DELAY,
  inviteCodeOf, resetInvite, chatByInvite, deleteChat, generateChatUsername,
  addMember, removeMember, listChats,
  listMembers, listMemberIds, setMemberRole, kickMember, muteMember, unmuteMember, mutedUntil,
  TIMEOUT_OPTIONS, ROLE_RANK,
  insertMessage, getMessage, listMessages, markRead, deleteMessage,
  createPoll, getPoll, getPollByMessage, votePoll,
  globalSearch, ensureProfile, createProfile, hasUsers,
  /* KotoCLICKER */
  BOT_USERNAME, BOT_NAME, BOT_ABOUT, GAME, ensureBot, getBot, isBot, saveNow,
  ASSISTANT_USERNAME, ASSISTANT_NAME, ASSISTANT_ABOUT, ensureAssistantBot, getAssistant,
  gameState, gameClick, gameUpgrade, gameWithdraw, coinAccount, coinEconomy,
  gameProfile, upgradeCost, gameRepairAuto,
  limitedShopState, unlockLimitedPass, buyLimitedGift,
  adminSetAuctionLot, auctionLotView, AUCTION_PRICE_MIN, AUCTION_PRICE_MAX, AUCTION_STOCK_MAX,
  CASES, GIFTS, caseList, openCase, listGifts, giftsCount, sellGift, sellGiftsOfKind, addGift,
  giftCatalog, sendGift, giftTier, GIFT_NOTE_MAX, giftById, isGiftId,
  createCustomGift, listCustomGifts, deleteCustomGift,
  register, authenticate, validatePassword, hashPassword, verifyPassword,
  isEmailTaken, getUserByEmail, changeEmail, EMAIL_RE, normEmail,
  setAvatar, changePassword, passwordInfo, passwordCooldownLeft, PASSWORD_COOLDOWN, publicUser, validateAvatar, AVATAR_MAX_BYTES,
  setMuted, logCall, listCalls, listUsers, deleteAccount,
  addContact, removeContact, isContact, listContacts,
  canMessagePrivate, chargeMessageFee, addContactRequest, contactRequestsCount,
  listContactRequests, acceptContactRequest, declineContactRequest,
  MSG_PRIVACY_MODES, MSG_PRICE_MIN, MSG_PRICE_MAX, msgPriceOf,
  PROFILE_COLORS,
  /* розыгрыши */
  GIVEAWAY_GIFT_MIN, GIVEAWAY_GIFT_MAX, GIVEAWAY_COINS_MIN, GIVEAWAY_COINS_MAX,
  GIVEAWAY_WINNERS_MIN, GIVEAWAY_WINNERS_MAX, GIVEAWAY_SUBSCRIBE_MAX, GIVEAWAY_RUSH_COST,
  activeGiveaway, createGiveaway, enterGiveaway, finishGiveaway, settleDueGiveaways,
  giveawayView, getGiveawayByMessage, giftCountOf, resolveChatLink,
  blockUser, unblockUser, isBlocked, isBlockedEither, listBlocked,
  userProfile, editMessage, updateMessageBody,
  /* рейтинг */
  RATING, RATING_TIERS, RATING_XP_MAX, ratingLevel, ratingTier, ratingBadge,
  ratingOf, ratingStateOf, addRatingXp, awardChannelViews,
  validateBirthday, isBirthdayToday, ageOf, BIRTH_MIN_YEAR, birthMaxYear,
  birthdaysToday, markGreeted, wasGreeted,
  /* админка */
  ADMIN_USERNAME, isAdmin, isReservedUsername, adminKey, verifyAdminKey,
  banUser, unbanUser, activeBan, isBanned, banNotice, banDuration, BAN_UNITS,
  timeoutUser, clearUserTimeout, silencedLeft,
  setVerified, logActivity, listAudit,
  adminUserCard, adminListUsers, adminListChats, adminStats,
  /* Kotogram Premium */
  PREMIUM_PLANS, premiumActive, premiumState, premiumPlanPrice, getDiscount,
  subscribePremium, setPremium, setPremiumNameColor, setDiscount,
  groupLimitForUser, memberLimitFor, PREMIUM_GROUP_BONUS,
  BANNED_NAME, BANNED_USERNAME
};

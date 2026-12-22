/* =========================================================================
   Kotogram — app.js (renderer)
   Эмодзи: НАСТОЯЩИЕ (❤️ 💥 😭) — только в тексте сообщений и статусе.
   Интерфейс (кнопки, меню, панели) — исключительно SVG-иконки.
   ========================================================================= */
'use strict';

const MAX_UPLOAD = 50 * 1024 * 1024;         // без Premium — 50 МБ
const PREMIUM_UPLOAD = 1024 * 1024 * 1024;   // Kotogram Premium — 1 ГБ

/* Лимит загрузки текущего пользователя: подписчики Premium — до 1 ГБ. */
const uploadLimit = () => (state.me?.is_premium ? PREMIUM_UPLOAD : MAX_UPLOAD);

/* Вид вложения по типу и расширению — запасной вариант для старых записей
   и на случай, если сервер вида не прислал. Те же правила, что и на сервере. */
const MEDIA_EXT = {
  audio: ['.mp3', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.flac', '.weba'],
  video: ['.mp4', '.webm', '.mov', '.mkv', '.avi', '.m4v'],
  image: ['.jpg', '.jpeg', '.png', '.gif', '.webp']
};
function mediaKindOf(mime, name) {
  const m = String(mime || '').toLowerCase();
  if (m.startsWith('image/') && m !== 'image/svg+xml') return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  const n = String(name || '').toLowerCase();
  const dot = n.lastIndexOf('.');
  const ext = dot === -1 ? '' : n.slice(dot);
  for (const kind of ['audio', 'video', 'image']) {
    if (MEDIA_EXT[kind].includes(ext)) return kind;
  }
  return 'file';
}
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const svg = (id, cls = 'icon') => `<svg class="${cls}"><use href="#${id}"/></svg>`;
/* Служебное событие (модерация, звонок) хранится в body как JSON.
   Такое тело нельзя показывать как текст и нельзя искать по нему. */
function isServiceJson(body) {
  const v = String(body || '').trim();
  if (v.length < 2 || v[0] !== '{' || v[v.length - 1] !== '}') return false;
  try {
    const o = JSON.parse(v);
    return !!o && typeof o === 'object' && !Array.isArray(o) &&
      ['event', 'by', 'byName', 'userName', 'duration', 'reason'].some(k => k in o);
  } catch (_) { return false; }
}

const state = {
  me: null, chats: [], activeChat: null, messages: [], filter: 'all',
  socket: null, attachment: null,
  recorder: null, recStream: null, recCtx: null, chunks: [], recStart: 0,
  recTimer: null, recCancelled: false,
  keys: new Map(), call: null, searchMode: false,
  accounts: [], health: null,
  incomingCall: null, replyTo: null, editing: null, viewUser: null, blocked: [],
  birthdays: [], outbox: [], upload: null, appVersion: null
};

/* ------------------------------------------------------------------ */
/*  НАСТОЯЩИЕ ЭМОДЗИ                                                   */
/* ------------------------------------------------------------------ */
const EMOJI_SETS = {
  'Смайлы': ['😀','😃','😄','😁','😆','😅','🤣','😂','🙂','🙃','😉','😊','😇','🥰','😍','🤩',
             '😘','😗','😚','😙','🥲','😋','😛','😜','🤪','😝','🤗','🤭','🤫','🤔','🤐','🤨',
             '😐','😑','😶','😏','😒','🙄','😬','😮‍💨','🤥','😌','😔','😪','🤤','😴','😷',
             '🤒','🤕','🤢','🤮','🥵','🥶','😵','🤯','🤠','🥳','😎','🤓','🧐','😕','😟','🙁',
             '😮','😯','😲','😳','🥺','😦','😧','😨','😰','😥','😢','😭','😱','😖','😣','😞',
             '😓','😩','😫','🥱','😤','😡','😠','🤬','😈','👿','💀','☠️','💩','🤡','👻','👽'],
  'Жесты': ['👍','👎','👌','🤌','🤏','✌️','🤞','🤟','🤘','🤙','👈','👉','👆','👇','☝️','✋',
            '🤚','🖐️','🖖','👋','🤝','🙏','✍️','💅','🤳','💪','🦾','👏','🙌','👐','🤲','🫶'],
  'Сердца': ['❤️','🧡','💛','💚','💙','💜','🖤','🤍','🤎','💔','❣️','💕','💞','💓','💗','💖',
             '💘','💝','💟','♥️','💋','😻','🥰','😍'],
  'Природа': ['🐶','🐱','🐭','🐹','🐰','🦊','🐻','🐼','🐨','🐯','🦁','🐮','🐷','🐸','🐵','🙈',
              '🐔','🐧','🐦','🐤','🦆','🦅','🦉','🦇','🐺','🐗','🐴','🦄','🐝','🐛','🦋','🐌',
              '🌵','🎄','🌲','🌳','🌴','🌱','🌿','☘️','🍀','🍁','🍂','🍃','🌸','🌺','🌻','🌹'],
  'Еда': ['🍏','🍎','🍐','🍊','🍋','🍌','🍉','🍇','🍓','🫐','🍈','🍒','🍑','🥭','🍍','🥥',
          '🥑','🍆','🥔','🥕','🌽','🌶️','🥒','🥬','🥦','🧄','🧅','🍄','🥜','🌰','🍞','🥐',
          '🍕','🍔','🍟','🌭','🥪','🌮','🌯','🥗','🍝','🍜','🍲','🍣','🍱','🍤','🍰','🎂'],
  'Объекты': ['💥','✨','🔥','🌟','⭐','⚡','☄️','💫','💦','💨','🎉','🎊','🎈','🎁','🏆','🥇',
              '⚽','🏀','🏈','🎾','🎯','🎮','🎲','🎸','🎹','🎤','🎧','📱','💻','⌨️','🖥️','🖨️',
              '💡','🔋','🔌','💰','💎','⚙️','🔧','🔨','🔑','🔒','📌','📎','✂️','📅','⏰','⌛'],
  'Символы': ['✅','❌','❗','❓','💯','🆗','🔞','⛔','🚫','♻️','⚠️','🔴','🟠','🟡','🟢','🔵',
              '🟣','⚫','⚪','🟥','🟧','🟨','🟩','🟦','🟪','⬛','⬜','🔺','🔻','🔷','🔶','💠']
};

/* Определение «только эмодзи» — для крупного отображения, как в Telegram */
const EMOJI_RE = /(\p{Extended_Pictographic}(\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*)/gu;
function isJumbo(text) {
  const stripped = text.replace(EMOJI_RE, '').trim();
  if (stripped.length) return false;
  return (text.match(EMOJI_RE) || []).length <= 3;
}
/** Оборачивает эмодзи в span для корректного шрифта и размера. */
const wrapEmoji = (escaped) => escaped.replace(EMOJI_RE, m => `<span class="emoji">${m}</span>`);

/* Ссылки в тексте: внутренние k.me открывают канал, внешние — браузер.
   Работает по уже экранированному тексту, поэтому разметку не сломает. */
const LINK_RE = /((?:https?:\/\/|www\.)[^\s<>"']+|k\.me\/[^\s<>"']+|@[A-Za-z][A-Za-z0-9_]{2,31})/g;

function linkify(escaped) {
  return escaped.replace(LINK_RE, (raw) => {
    const href = raw.startsWith('@') ? raw
      : raw.startsWith('http') ? raw
      : 'https://' + raw;
    const internal = /(^|\/\/)([a-z0-9.-]*\.)?k\.me\//i.test(href) || raw.startsWith('@');
    return `<a class="msg-link" data-link="${esc(href)}"${internal ? ' data-internal="1"' : ''}>${raw}</a>`;
  });
}

/* ------------------------------------------------------------------ */
/*  E2E ШИФРОВАНИЕ                                                     */
/* ------------------------------------------------------------------ */
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

const E2E = {
  pair: null,
  available: false,
  async init() {
    /* Web Crypto доступен только в защищённом контексте (https или localhost).
       Если его нет — мессенджер работает, но без сквозного шифрования. */
    if (!globalThis.crypto?.subtle) {
      this.available = false;
      console.warn('[e2e] шифрование недоступно в этом окружении');
      return;
    }
    try { await this._load(); this.available = true; }
    catch (e) { this.available = false; console.warn('[e2e] ключи не созданы:', e.message); }
  },
  async _load() {
    const store = `kg_e2e_${state.me.id}`;
    const saved = localStorage.getItem(store);
    if (saved) {
      const { pub, priv } = JSON.parse(saved);
      this.pair = {
        publicKey: await crypto.subtle.importKey('jwk', pub, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
        privateKey: await crypto.subtle.importKey('jwk', priv, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey'])
      };
    } else {
      this.pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey']);
      localStorage.setItem(store, JSON.stringify({
        pub: await crypto.subtle.exportKey('jwk', this.pair.publicKey),
        priv: await crypto.subtle.exportKey('jwk', this.pair.privateKey)
      }));
    }
  },
  /**
   * Ключ диалога. Детерминированный общий секрет от пары ID —
   * обе стороны получают одинаковый ключ, поэтому сообщения читаются у всех участников.
   */
  async sharedKey(peerId) {
    if (!this.available) return null;
    if (state.keys.has(peerId)) return state.keys.get(peerId);
    const seed = [state.me.id, peerId].sort().join(':');
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
    const key = await crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['encrypt', 'decrypt']);
    state.keys.set(peerId, key);
    return key;
  },
  async encrypt(key, text) {
    if (!key || !this.available) return null;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
    return { body: b64(ct), iv: b64(iv) };
  },
  async decrypt(key, body, iv) {
    if (!key || !this.available) return body;
    try {
      return new TextDecoder().decode(
        await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(body)));
    } catch { return 'Сообщение не удалось расшифровать'; }
  }
};

/* ------------------------------------------------------------------ */
/*  HTTP                                                               */
/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */
/*  ХРАНЕНИЕ СЕССИИ                                                    */
/*  В Electron дублируем токен в файл: localStorage привязан к порту,  */
/*  и при его смене сессия иначе терялась бы («вылет из аккаунта»).    */
/* ------------------------------------------------------------------ */
const Session = {
  get: () => localStorage.getItem('kg_token'),
  set(token) {
    localStorage.setItem('kg_token', token);
    window.kotogram?.session?.set(token).catch(() => {});
  },
  clear() {
    localStorage.removeItem('kg_token');
    window.kotogram?.session?.set(null).catch(() => {});
  },
  /* Восстановление при запуске: если в localStorage пусто — берём из файла */
  async restore() {
    const local = localStorage.getItem('kg_token');
    if (local) {
      window.kotogram?.session?.set(local).catch(() => {});
      return local;
    }
    try {
      const saved = await window.kotogram?.session?.get();
      if (saved) { localStorage.setItem('kg_token', saved); return saved; }
    } catch {}
    return null;
  }
};

async function api(path, { method = 'GET', body, raw } = {}) {
  const opts = { method, headers: {} };
  const token = Session.get();
  if (token) opts.headers['X-Session'] = token;
  if (raw) opts.body = raw;
  else if (body) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw Object.assign(new Error(data.message || 'Ошибка запроса'), data);
  return data;
}

/* ------------------------------------------------------------------ */
/*  УТИЛИТЫ                                                            */
/* ------------------------------------------------------------------ */
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type ? 'toast--' + type : ''}`;
  el.innerHTML = `${svg(type === 'error' ? 'i-shield' : 'i-check', 'icon icon-sm')}<span>${esc(msg)}</span>`;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 3400);
}
const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();

/* Анимированный аватар Premium: GIF и видео проигрываются, пока подписка
   активна. Когда подписка закончилась, показывается статичный первый кадр
   (avatar_frame) — аватар «замирает» на месте, даже у формата .GIF. */
function avatarMediaHtml(avatar, frame, premium) {
  if (!avatar) return '';
  const animated = !!frame;   // есть статичный кадр => аватар анимированный
  if (animated && premium) {
    if (String(avatar).startsWith('data:video/')) {
      return `<video class="avatar__anim" src="${esc(avatar)}" autoplay muted loop playsinline></video>`;
    }
    return `<img class="avatar__anim" src="${esc(avatar)}" alt="">`;
  }
  return `<img src="${esc(animated ? frame : avatar)}" alt="">`;
}

/* Признаки Premium в разных источниках данных (publicUser, чат, участник, поиск) */
const anyPremium = (u) => !!(u?.premium || u?.is_premium || u?.peer_premium);
const anyAvatar = (u) => u?.avatar || u?.peer_avatar;
const anyFrame = (u) => u?.avatar_frame || u?.peer_avatar_frame;

/** Содержимое аватара: фото (или анимация) либо заглавная буква имени. */
const avatarInner = (u) => {
  const avatar = anyAvatar(u);
  if (avatar) return avatarMediaHtml(avatar, anyFrame(u), anyPremium(u));
  return esc(initials(u?.display_name || u?.name || u?.title));
};
/* Размер файла: Б, КБ, МБ, ГБ, ТБ */
function fmtSize(b) {
  const n = Number(b) || 0;
  if (n < 1024) return n + ' Б';
  const units = ['КБ', 'МБ', 'ГБ', 'ТБ'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
const fmtTime = (ts) => new Date(ts * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
function fmtDay(ts) {
  const d = new Date(ts * 1000), t = new Date();
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, t)) return 'Сегодня';
  if (same(d, new Date(t - 864e5))) return 'Вчера';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}
const chatIcon = (t) => ({ saved: 'i-bookmark', channel: 'i-megaphone', group: 'i-users', private: 'i-user' }[t] || 'i-user');

function openModal(id) {
  $$('#overlay .modal').forEach(m => m.hidden = true);
  $('#' + id).hidden = false;
  $('#overlay').classList.add('is-open');
}
function closeModal() {
  $('#overlay').classList.remove('is-open');
  /* Прячем и сами окна, иначе следующее открытие мигает прошлым содержимым */
  $$('#overlay .modal').forEach(m => m.hidden = true);
  /* Если были запущены проверки микрофона/камеры — гасим потоки */
  stopAllMediaTests();
}

/* ------------------------------------------------------------------ */
/*  ТЕМА                                                               */
/* ------------------------------------------------------------------ */
function applyTheme(theme, persist = true) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('kg_theme', theme);
  const dark = theme === 'dark';
  $('#swNight')?.classList.toggle('is-on', dark);
  $('#swThemeSetting')?.classList.toggle('is-on', dark);
  if (persist && state.me) api('/api/me', { method: 'PATCH', body: { theme } }).catch(() => {});
}
const toggleTheme = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

/* ------------------------------------------------------------------ */
/*  ВЫДВИЖНОЕ МЕНЮ                                                     */
/* ------------------------------------------------------------------ */
function openDrawer() {
  renderDrawer();
  $('#drawer').classList.add('is-open');
  $('#drawerScrim').classList.add('is-open');
}
function closeDrawer() {
  $('#drawer').classList.remove('is-open');
  $('#drawerScrim').classList.remove('is-open');
  $('#drawerAccounts').hidden = true;
  $('#btnAccounts').classList.remove('is-flipped');
}

function renderDrawer() {
  const me = state.me;
  refreshAdminButton();
  const av = $('#drawerAvatar');
  av.style.background = me.avatar_color;
  av.innerHTML = me.avatar
    ? avatarMediaHtml(me.avatar, me.avatar_frame, me.is_premium)
    : `<span class="drawer__initials">${esc(initials(me.display_name))}</span>`;
  $('#drawerName').innerHTML =
    premiumMark(me.is_premium) + verifyMark(me.verified)
    + `<span class="${nameColorCls(me)}">${esc(me.display_name)}</span>`;

  /* Под именем — юзернейм, всегда с @ */
  $('#drawerStatus').textContent = '@' + me.username;

  renderAccounts();
}

/* ------------------------------------------------------------------ */
/*  ПЕРЕКЛЮЧЕНИЕ АККАУНТОВ                                             */
/*  Список аккаунтов, с которых входили на этом устройстве. Хранится   */
/*  локально: токен, имя и аватар. Клик по строке мгновенно входит.    */
/* ------------------------------------------------------------------ */
const ACCOUNTS_STORE = 'kg_accounts';

function listAccounts() {
  try { return JSON.parse(localStorage.getItem(ACCOUNTS_STORE) || '[]'); }
  catch (_) { return []; }
}
function persistAccounts(list) {
  try { localStorage.setItem(ACCOUNTS_STORE, JSON.stringify(list)); } catch (_) {}
}

/* Запомнить аккаунт после входа/регистрации */
function saveAccount(user) {
  const token = Session.get();
  if (!token || !user?.username) return;
  const list = listAccounts().filter(a => a.username !== user.username);
  list.unshift({
    token, username: user.username, name: user.display_name,
    avatar: user.avatar || null, avatar_color: user.avatar_color || null,
    avatar_frame: user.avatar_frame || null, is_premium: !!user.is_premium
  });
  persistAccounts(list.slice(0, 12));
}

function renderAccounts() {
  const box = $('#drawerAccounts'), btn = $('#btnAccounts');
  if (!box || !btn) return;
  const me = state.me;
  const list = listAccounts().filter(a => a.username !== (me?.username || null));
  /* Одна запись — прячем стрелку, показывать нечего */
  btn.hidden = !list.length;
  if (!list.length) { box.hidden = true; box.innerHTML = ''; return; }

  box.innerHTML = list.map(a => {
    const ava = avatarMediaHtml(a.avatar, a.avatar_frame, a.is_premium)
      || `<span>${esc(initials(a.name || a.username))}</span>`;
    return `<button class="account-row" data-account="${esc(a.username)}">
      <span class="account-row__ava" style="background:${esc(a.avatar_color || '#4EA1F2')}">${ava}</span>
      <span class="account-row__body">
        <span class="account-row__name">${esc(a.name || a.username)}</span>
        <span class="account-row__sub">@${esc(a.username)}</span>
      </span>
    </button>`;
  }).join('');
  $$('[data-account]', box).forEach(b => {
    b.onclick = () => switchAccount(b.dataset.account);
  });
}

function switchAccount(username) {
  const acc = listAccounts().find(a => a.username === username);
  if (!acc) return;
  Session.set(acc.token);
  location.reload();
}



/* ------------------------------------------------------------------ */
/*  СПИСОК ЧАТОВ                                                       */
/* ------------------------------------------------------------------ */
async function loadChats() {
  const { chats } = await api('/api/chats');
  state.chats = chats;
  if (!state.searchMode) await renderChats();
  renderDrawer();
  pushUnreadCount();
}

/* Значок верификации: 2 — золотая печать владельца, 1 — обычная синяя.
   Объявлен функцией и здесь, а не в модуле админки: шапка чата и профиль
   рисуются раньше, а const из-за временной мёртвой зоны давал ReferenceError. */
function verifyMark(v, title) {
  const n = Number(v) || 0;
  if (!n) return '';
  const gold = n === 2;
  const tip = title || (gold ? (typeof t === 'function' ? t('admin.gold') : '') : '');
  return `<svg class="verify verify--before${gold ? ' verify--gold' : ''}"${tip ? ` title="${esc(tip)}"` : ''}><use href="#i-verified"/></svg>`;
}

/* Тег «БОТ» с синей рамкой — чтобы отличать ботов от обычных пользователей. */
function botTag() {
  return `<span class="bot-tag">БОТ</span>`;
}

/* Значок Kotogram Premium: кристальный кот с блёстками. Ставится ПЕРЕД
   галочкой верификации и виден всем — и самому владельцу профиля.
   Клик открывает окно подписки. */
function premiumMark(p, clickable = true) {
  if (!p) return '';
  /* stopPropagation нужен, чтобы клик по значку не открывал чат/профиль,
     внутри которого он стоит. */
  /* Значок рисуем через <span>, а не <button>: в списках (например, в
     «Инструментах» админки) он оказывается ВНУТРИ другого <button>, а
     вложенные кнопки ломают разметку — аватарка «уезжала» вверх. */
  return `<span class="premium premium--before" role="button" tabindex="0" title="Kotogram Premium"
      ${clickable ? `onclick="event.stopPropagation();openPremium()"` : ''} aria-label="Kotogram Premium">
    <svg class="premium__cat"><use href="#i-premium"/></svg>
    <i class="premium__spark premium__spark--1"></i>
    <i class="premium__spark premium__spark--2"></i>
    <i class="premium__spark premium__spark--3"></i>
  </span>`;
}

/* Класс «переливание цвета имени»: фиолетово-розовый градиент, бегущий
   вправо. Включается у Premium-подписчика и отключается по его желанию. */
function nameColorCls(u) {
  const premium = !!(u?.premium || u?.is_premium || u?.peer_premium);
  const on = u?.name_color !== false && u?.premium_name_color !== false && u?.peer_name_color !== 0;
  return premium && on ? ' name-color' : '';
}

/* Мгновенное применение галочки во всех открытых местах.
   Правим state на месте и перерисовываем — без перезагрузки и без похода на сервер. */
function applyVerify(id, kind, verified) {
  const v = Number(verified) || 0;

  if (kind === 'chat') {
    const c = state.chats.find(x => x.id === id);
    if (c) c.verified = v;
    if (state.activeChat?.id === id) {
      state.activeChat.verified = v;
      renderChatHeader(state.activeChat);
      /* Открытая карточка канала/группы: подставляем значок под именем на месте */
      if (!$('#modalInfo').hidden) {
        const nameEl = $('#infoBody .profile__name');
        if (nameEl) nameEl.innerHTML = verifyMark(v) + `<span>${esc(chatDisplayName(state.activeChat))}</span>`;
      }
    }
  } else {
    /* Человек: он мог быть и собеседником в личном чате, и автором постов */
    for (const c of state.chats) if (c.peer_id === id) c.peer_verified = v;
    if (state.activeChat?.peer_id === id) {
      state.activeChat.peer_verified = v;
      renderChatHeader(state.activeChat);
    }
    if (state.me?.id === id) { state.me.verified = v; renderDrawer(); }
    if (state.viewUser?.id === id) {
      state.viewUser.verified = v;
      const el = $('#upName');
      if (el && !$('#modalUser').hidden) {
        el.innerHTML = premiumMark(state.viewUser.is_premium) + verifyMark(v)
          + `<span class="${nameColorCls(state.viewUser)}">${esc(state.viewUser.display_name)}</span>`;
      }
    }
    /* membersState объявлен ниже по файлу: обращаемся только когда список жив */
    const m = typeof membersState !== 'undefined' && membersState.list.find(x => x.id === id);
    if (m) { m.verified = v; if (!$('#modalMembers').hidden) renderMembers(); }
    /* Посты в открытой переписке подписаны автором */
    let touched = false;
    for (const msg of state.messages) if (msg.sender_id === id) { msg.sender_verified = v; touched = true; }
    if (touched) renderMessages();
  }

  if (!state.searchMode) renderChats();
}

/* Мгновенное применение подписки Premium во всех открытых местах. */
function applyPremium(id, premium, nameColor) {
  const p = Number(premium) ? 1 : 0;
  if (state.me?.id === id) {
    state.me.is_premium = !!p;
    if (typeof nameColor === 'boolean') state.me.premium_name_color = nameColor;
    renderDrawer();
  }
  for (const c of state.chats) {
    if (c.peer_id === id) {
      c.peer_premium = p;
      if (typeof nameColor === 'boolean') c.peer_name_color = nameColor ? 1 : 0;
    }
  }
  if (state.activeChat?.peer_id === id) {
    state.activeChat.peer_premium = p;
    if (typeof nameColor === 'boolean') state.activeChat.peer_name_color = nameColor ? 1 : 0;
    renderChatHeader(state.activeChat);
  }
  if (state.viewUser?.id === id) {
    state.viewUser.is_premium = !!p;
    if (typeof nameColor === 'boolean') state.viewUser.name_color = nameColor;
    const el = $('#upName');
    if (el && !$('#modalUser').hidden) {
      el.innerHTML = premiumMark(state.viewUser.is_premium) + verifyMark(state.viewUser.verified)
        + `<span class="${nameColorCls(state.viewUser)}">${esc(state.viewUser.display_name)}</span>`;
    }
  }
  const m = typeof membersState !== 'undefined' && membersState.list.find(x => x.id === id);
  if (m) {
    m.premium = !!p;
    if (typeof nameColor === 'boolean') m.name_color = nameColor;
    if (!$('#modalMembers').hidden) renderMembers();
  }
  let touched = false;
  for (const msg of state.messages) {
    if (msg.sender_id === id) {
      msg.sender_premium = p;
      if (typeof nameColor === 'boolean') msg.sender_name_color = nameColor ? 1 : 0;
      touched = true;
    }
  }
  if (touched) renderMessages();
  if (!state.searchMode) renderChats();
  if (typeof refreshPremiumRow === 'function') refreshPremiumRow();
  if (!$('#modalPremium').hidden) renderPremium();
}

const chatDisplayName = (c) =>
  c.type === 'saved' ? 'Избранное' : c.type === 'private' ? (c.peer_name || c.title) : c.title;

async function previewText(c) {
  if (!c.last_at) return c.type === 'channel' ? 'Канал' : c.type === 'group' ? 'Группа' : '';
  if (c.last_kind === 'poll') return 'Опрос';
  if (c.last_kind === 'system') {
    return systemMessageText({ body: c.last_body }) || '';
  }
  if (c.last_kind === 'call') {
    return callMessageText({ body: c.last_body, sender_name: '' }) || t('gcall.title');
  }
  const media = { image: 'Фотография', video: 'Видео', file: 'Файл', voice: 'Голосовое сообщение' };
  if (media[c.last_kind]) return media[c.last_kind];
  if (c.last_encrypted && c.peer_id) {
    const key = await E2E.sharedKey(c.peer_id);
    return await E2E.decrypt(key, c.last_body, c.last_iv);
  }
  return c.last_body || '';
}

/* Содержимое аватара чата: своя картинка важнее стандартной иконки.
   Одна функция на список, шапку и карточку — иначе они расходятся. */
function chatAvatarInner(c, size = 'icon-sm') {
  const name = chatDisplayName(c);
  if (c.type === 'private') {
    return c.peer_avatar
      ? avatarMediaHtml(c.peer_avatar, c.peer_avatar_frame, c.peer_premium)
      : esc(initials(name));
  }
  if (c.type !== 'saved' && c.avatar) return `<img src="${esc(c.avatar)}" alt="">`;
  if (['saved', 'group', 'channel'].includes(c.type)) return svg(chatIcon(c.type), 'icon ' + size);
  return esc(initials(name));
}

async function renderChats() {
  const list = $('#chatList');
  let items = [...state.chats];
  if (state.filter !== 'all') {
    items = items.filter(c => state.filter === 'private' ? ['private', 'saved'].includes(c.type) : c.type === state.filter);
  }

  if (!items.length) {
    list.innerHTML = `<div class="list-empty">${svg('i-cat')}
      <div>Нет чатов</div></div>`;
    return;
  }

  const html = await Promise.all(items.map(async (c) => {
    const name = chatDisplayName(c);
    /* Недописанное показываем вместо последнего сообщения — как в Telegram */
    const draft = c.id !== state.activeChat?.id ? DRAFTS[c.id] : null;
    const prev = draft
      ? `<span class="draft-mark">${esc(t('chats.draft'))}</span>${wrapEmoji(esc(draft.slice(0, 64)))}`
      : wrapEmoji(esc((await previewText(c)).slice(0, 64)));
    const online = c.type === 'private' && c.peer_online;
    const inner = chatAvatarInner(c, 'icon-lg');
    return `
      <div class="chat-item ${state.activeChat?.id === c.id ? 'is-active' : ''}" data-id="${c.id}">
        <div class="avatar ${c.type === 'saved' ? 'avatar--system' : ''}"
             style="${c.type !== 'saved' ? `background:${c.avatar_color}` : ''}">
          ${inner}${online ? '<span class="avatar__badge"></span>' : ''}
        </div>
        <div class="chat-item__body">
          <div class="chat-item__row">
            ${premiumMark(c.type === 'private' ? c.peer_premium : 0)}${verifyMark(c.verified || (c.type === 'private' ? c.peer_verified : 0))}
            <span class="chat-item__name${c.type === 'private' && c.peer_premium && c.peer_name_color ? ' name-color' : ''}">${esc(name)}</span>
            ${c.last_at ? `<span class="chat-item__time">${fmtTime(c.last_at)}</span>` : ''}
          </div>
          <div class="chat-item__row">
            <span class="chat-item__preview">${prev}</span>
            ${c.unread > 0 ? `<span class="badge ${c.muted ? 'badge--muted' : ''}">${c.unread}</span>` : ''}
          </div>
        </div>
      </div>`;
  }));
  list.innerHTML = html.join('');
  $$('.chat-item', list).forEach(el =>
    el.onclick = () => openChat(state.chats.find(c => c.id === el.dataset.id)));
}

/* ------------------------------------------------------------------ */
/*  ПОИСК                                                              */
/* ------------------------------------------------------------------ */
let searchTimer = null, unameTimer = null;
function onSearchInput(e) {
  const q = e.target.value.trim();
  $('#btnClearSearch').hidden = !q;
  clearTimeout(searchTimer);
  if (!q) { state.searchMode = false; return renderChats(); }
  searchTimer = setTimeout(() => runSearch(q), 220);
}

async function runSearch(q) {
  state.searchMode = true;
  let data;
  try { data = await api('/api/search?q=' + encodeURIComponent(q)); }
  catch (e) { return toast(e.message, 'error'); }

  const { users, chats, messages } = data;
  const parts = [];

  if (users.length) {
    parts.push('<div class="list-title">Пользователи</div>');
    parts.push(users.map(u => `
      <div class="chat-item" data-user="${u.id}">
        <div class="avatar" style="background:${u.avatar_color}">${avatarInner(u)}
          ${u.online ? '<span class="avatar__badge"></span>' : ''}</div>
        <div class="chat-item__body">
          <div class="chat-item__name">${premiumMark(u.premium)}${verifyMark(u.verified)}${esc(u.display_name)}</div>
          <div class="chat-item__preview">@${esc(u.username)}${u.bio ? ' — ' + esc(u.bio) : ''}</div>
        </div>
      </div>`).join(''));
  }
  if (chats.length) {
    parts.push('<div class="list-title">Каналы и группы</div>');
    parts.push(chats.map(c => `
      <div class="chat-item" data-join="${c.id}">
        <div class="avatar" style="background:${c.avatar_color}">${svg(chatIcon(c.type), 'icon icon-lg')}</div>
        <div class="chat-item__body">
          <div class="chat-item__name">${verifyMark(c.verified)}${esc(c.title)}</div>
          <div class="chat-item__preview">${c.username && c.type !== 'channel' ? '@' + esc(c.username) + ' • ' : ''}${c.members_count} ${c.type === 'channel' ? t('chat.subscribers') : t('chat.members')}${c.joined ? ' • вы участник' : ''}</div>
        </div>
      </div>`).join(''));
  }
  if (messages.length) {
    parts.push('<div class="list-title">Сообщения</div>');
    parts.push(messages.map(m => `
      <div class="chat-item" data-goto="${m.chat_id}">
        <div class="avatar avatar--sm">${svg('i-search', 'icon icon-sm')}</div>
        <div class="chat-item__body"><div class="chat-item__preview">${m.snippet}</div></div>
      </div>`).join(''));
  }
  if (!parts.length) parts.push(`<div class="list-empty">${svg('i-search')}<div>Ничего не найдено</div></div>`);

  const list = $('#chatList');
  list.innerHTML = parts.join('');

  $$('[data-user]', list).forEach(el => {
    /* Обычный клик открывает переписку, правый — карточку профиля */
    el.onclick = async () => {
      try {
        const { chatId } = await api('/api/chats/private', { method: 'POST', body: { userId: el.dataset.user } });
        await loadChats(); clearSearch();
        openChat(state.chats.find(c => c.id === chatId));
      } catch (e) { toast(e.message, 'error'); }
    };
    el.oncontextmenu = (ev) => { ev.preventDefault(); openUserProfile(el.dataset.user); };
  });
  $$('[data-join]', list).forEach(el => el.onclick = async () => {
    try {
      await api(`/api/chats/${el.dataset.join}/join`, { method: 'POST' });
      await loadChats(); clearSearch();
      openChat(state.chats.find(c => c.id === el.dataset.join));
    } catch (e) { toast(e.message, 'error'); }
  });
  $$('[data-goto]', list).forEach(el => el.onclick = async () => {
    const id = el.dataset.goto;
    let chat = state.chats.find(c => c.id === id);
    /* Список чатов мог устареть (например, чат создан на другом устройстве) */
    if (!chat) { await loadChats(); chat = state.chats.find(c => c.id === id); }
    if (!chat) return toast('Чат недоступен', 'error');
    clearSearch(); openChat(chat);
  });
}
function clearSearch() {
  $('#searchInput').value = ''; $('#btnClearSearch').hidden = true;
  state.searchMode = false; renderChats();
}

/* ------------------------------------------------------------------ */
/*  ЧАТ                                                                */
/* ------------------------------------------------------------------ */
/* Шапка чата отдельно: её надо перерисовывать при переименовании
   и смене иконки, не трогая уже загруженную переписку. */
function renderChatHeader(chat) {
  if (!chat) return;
  const name = chatDisplayName(chat);
  $('#chatHeader').hidden = false;
  $('#composer').hidden = false;
  $('#chatAvatar').style.background = chat.avatar_color;
  $('#chatAvatar').innerHTML = chatAvatarInner(chat, 'icon-sm');
  $('#chatTitle').innerHTML =
    (chat.type === 'private' && chat.peer_is_bot ? botTag() : '')
    + premiumMark(chat.type === 'private' ? chat.peer_premium : 0)
    + verifyMark(chat.verified || (chat.type === 'private' ? chat.peer_verified : 0))
    + `<span class="${chat.type === 'private' && chat.peer_premium && chat.peer_name_color ? 'name-color' : ''}">${esc(name)}</span>`;

  const status = chat.type === 'saved' ? t('chat.savedSub')
    : chat.type === 'private' ? (chat.peer_online ? 'в сети'
        : (chat.peer_hidden_seen ? 'был(а) недавно' : 'не в сети'))
    : chat.type === 'channel' ? `${chat.members_count} ${t('chat.subscribers')}`
    : t('chat.membersOf', { n: chat.members_count, max: chat.member_limit || 50 });
  $('#chatStatus').textContent = status;
  $('#chatStatus').classList.toggle('is-online', chat.type === 'private' && !!chat.peer_online);

  const dialog = chat.type === 'private';
  const groupCallable = chat.type === 'group';
  /* Боту нельзя позвонить: кнопки звонка в его чате не показываем */
  const bot = isBotChat(chat);
  $('#btnCallAudio').hidden = bot || (!dialog && !groupCallable);
  $('#btnCallVideo').hidden = bot || (!dialog && !groupCallable);
  /* В канале писать может только владелец или админ. Роль берём из списка
     чатов: у объекта из поиска её нет, и поле ввода пропадало бы зря. */
  const known = state.chats.find(c => c.id === chat.id);
  const role = chat.role || known?.role || null;
  /* Опросы: в группе — любому участнику, в канале — только админам */
  const canPoll = chat.type === 'group'
    || (chat.type === 'channel' && ['owner', 'admin'].includes(role));
  $('#btnPoll').hidden = !canPoll;
  const readOnly = chat.type === 'channel' && role !== null
    && !['owner', 'admin'].includes(role);
  /* Помечаем причину: полоса тайм-аута не должна вернуть поле ввода
     в канале, где писать нельзя по роли. */
  $('#composer').dataset.readonly = readOnly ? '1' : '0';
  const muted = myTimeout.chatId === chat.id
    && myTimeout.until > Math.floor(Date.now() / 1000);
  $('#composer').hidden = readOnly || muted;
  const tb = $('#timeoutBar');
  if (tb) tb.hidden = !muted;
  $('#input').placeholder = chat.type === 'channel' ? 'Опубликовать' : 'Написать сообщение';
  syncBotComposer(chat);
  syncPaySend(chat);
}

async function openChat(chat) {
  if (!chat) return;
  /* Уходим из чата — недописанное остаётся за ним */
  if (state.activeChat && state.activeChat.id !== chat.id) {
    stashDraft(state.activeChat.id);
    clearCompose();
  }
  state.activeChat = chat;
  chat.unread = 0;
  /* Сброс счётчика на панели задач сразу, не дожидаясь ответа сервера */
  pushUnreadCount();
  state.socket.emit('chat:open', chat.id);
  closeDrawer();

  renderChatHeader(chat);
  restoreDraft(chat.id);
  syncMyTimeout(chat);

  let messages = [];
  try {
    ({ messages } = await api(`/api/chats/${chat.id}/messages`));
  } catch (e) {
    /* Без перехвата любая заминка обрывала открытие чата на полпути:
       шапка уже нарисована, а список сообщений оставался от прошлого чата. */
    state.messages = [];
    await renderMessages();
    return toast(e.message || 'Не удалось загрузить переписку', 'error');
  }
  state.messages = messages;
  await renderMessages();
  renderChats();
  /* Панель закрепа принадлежит чату: сбрасываем прошлую и грузим свою */
  pinState.chatId = chat.id;
  pinState.items = [];
  pinState.index = 0;
  renderPinBar();
  loadPinned(chat.id);
  /* История загружена — теперь ясно, показывать ли кнопку СТАРТ */
  syncBotComposer(chat);

  /* Идёт ли в этом чате групповой звонок: от этого зависит кнопка «Зайти» */
  if (['group', 'channel'].includes(chat.type) && state.socket?.connected) {
    state.socket.emit('group-call:sync', { chatId: chat.id }, (ack) => {
      if (ack?.call) gcRooms.set(chat.id, ack.call); else gcRooms.delete(chat.id);
      renderCallCards();
    });
  }
}

async function messageText(m) {
  if (!m.encrypted) return m.body;
  const peer = state.activeChat?.peer_id;
  if (!peer) return m.body;
  return E2E.decrypt(await E2E.sharedKey(peer), m.body, m.iv);
}

async function renderMessages() {
  const box = $('#messages');
  if (!state.messages.length) {
    box.innerHTML = `<div class="empty">${svg('i-cat', 'icon empty__icon')}
      <div class="empty__title">${esc(t('chat.emptyTitle'))}</div><div>${esc(t('chat.emptySub'))}</div></div>`;
    return;
  }
  const out = []; let lastDay = '';
  for (const m of state.messages) {
    const day = fmtDay(m.created_at);
    if (day !== lastDay) { out.push(`<div class="day-sep"><span>${day}</span></div>`); lastDay = day; }
    out.push(await renderMessage(m));
  }
  box.innerHTML = out.join('');
  bindMessageEvents();
  box.scrollTop = box.scrollHeight;
}

/* Индикатор доставки: кружок пока грузится, галочки когда ушло,
   значок ошибки с возможностью повторить. */
function sendStatus(m) {
  if (m.pending) return `<span class="spinner" title="${esc(t('chat.sendingHint'))}"></span>`;
  if (m.failed) {
    return `<span class="bubble__retry" data-retry="${esc(m.id)}" title="${esc(t('chat.retryHint'))}">
      ${svg('i-retry', 'icon')}Повторить</span>`;
  }
  /* Две галочки = сообщение принято сервером и разослано. Подпись нужна,
     чтобы значок доставки не путали с замком шифрования рядом. */
  return `<svg class="icon bubble__ticks"><title>${esc(t('chat.sentHint'))}</title><use href="#i-checks"/></svg>`;
}

async function renderMessage(m) {
  const mine = m.sender_id === state.me.id;
  const showAuthor = !mine && ['group', 'channel'].includes(state.activeChat?.type);
  let inner = '';

  if (m.kind === 'call') return renderCallMessage(m);
  if (m.kind === 'system') return renderSystemMessage(m);
  /* Записи из старых версий: служебный JSON сохранён как обычный текст.
     Показываем его человеческой фразой, а не сырыми скобками. */
  if (!m.encrypted && isServiceJson(m.body)) {
    let ev = null;
    try { ev = JSON.parse(m.body); } catch (_) { ev = null; }
    if (ev) return ['started', 'finished'].includes(ev.event)
      ? renderCallMessage({ ...m, kind: 'call' })
      : renderSystemMessage({ ...m, kind: 'system' });
  }
  if (m.kind === 'giveaway') inner = renderGiveaway(m.giveaway, m);
  else if (m.kind === 'poll' && m.poll) inner = renderPoll(m.poll);
  else if (m.kind === 'image')
    inner = `<img class="media" src="${esc(m.media_url)}" alt="" loading="lazy">`;
  else if (m.kind === 'video' || (m.kind === 'file' && mediaKindOf(m.mime, m.media_name) === 'video'))
    inner = `<video class="media" src="${esc(m.media_url)}" controls preload="metadata"></video>`;
  else if (m.kind === 'voice')
    inner = `<div class="voice" data-src="${esc(m.media_url)}">
        <button class="voice__play">${svg('i-play', 'icon icon-sm')}</button>
        <div class="voice__wave">${Array.from({ length: 30 },
          (_, i) => `<span class="voice__bar" style="height:${7 + ((i * 41) % 17)}px"></span>`).join('')}</div>
        <span class="voice__time">${fmtDur(m.duration || 1)}</span></div>`;
  else if (m.kind === 'audio' || (m.kind === 'file' && mediaKindOf(m.mime, m.media_name) === 'audio'))
    /* Музыка: свой плеер с кнопкой, названием и полосой перемотки.
       Старые записи могли сохраниться как 'file' — узнаём их по типу. */
    inner = `<div class="audio" data-audio="${esc(m.media_url)}">
        <button class="audio__play" type="button" aria-label="${esc(t('media.play'))}">
          ${svg('i-play', 'icon')}</button>
        <div class="audio__body">
          <div class="audio__name">${esc(m.media_name || t('media.audio'))}</div>
          <div class="audio__seek"><div class="audio__fill"></div></div>
          <div class="audio__meta"><span class="audio__time">0:00</span>
            <span class="audio__size">${fmtSize(m.media_size || 0)}</span></div>
        </div></div>`;
  else if (m.kind === 'file')
    inner = `<a class="file-card" href="${esc(m.media_url)}" download="${esc(m.media_name || '')}">
        <span class="file-card__icon">${svg('i-file', 'icon')}</span>
        <span><span class="file-card__name">${esc(m.media_name)}</span><br>
        <span class="file-card__size">${fmtSize(m.media_size || 0)}</span></span></a>`;

  const text = (m.kind === 'poll' || m.kind === 'giveaway') ? '' : await messageText(m);
  const jumbo = text && isJumbo(text) && !inner;
  /* В чате с ботом команды вида /start показываем синим и кликабельным:
     нажатие отправляет команду заново (перезапуск бота). */
  const isBot = isBotChat(state.activeChat);
  const cmd = isBot && /^\/[A-Za-zА-Яа-яЁё][\w]*/.test(text) ? text : null;
  const renderedText = cmd
    ? `<button class="botcmd" data-cmd="${esc(cmd)}">${esc(cmd)}</button>`
    : linkify(wrapEmoji(esc(text)));
  const body = text
    ? `<div class="bubble__text ${jumbo ? 'is-jumbo' : ''}">${renderedText}</div>` : '';

  /* Публикация канала: подпись, реакции и просмотры */
  const chColor = m.channel_color || null;
  const chHead = m.channel_post && m.channel_title
    ? `<div class="bubble__channel">${esc(m.channel_title)}</div>` : '';
  const reactions = (m.reactions_list || []).length ? '1' : '';
  const views = m.channel_post
    ? `<span class="bubble__views">${svg('i-eye', 'icon')}${m.views || 1}</span>` : '';
  /* Котокоин-реакция: своя кнопка перед обычными реакциями. Монета в
     золотой обводке, счётчик — сколько коинов собрал пост. */
  const coinReact = m.channel_post ? coinReactBtn(m) : '';

  /* Цитата сообщения, на которое отвечают */
  let quote = '';
  if (m.reply_to) {
    const src = state.messages.find(x => x.id === m.reply_to);
    const qName = src
      ? (src.sender_id === state.me.id ? 'Вы' : (src.sender_name || 'Собеседник'))
      : 'Сообщение';
    const qText = src ? (await plainTextOf(src)) || mediaLabel(src) : 'недоступно';
    quote = `<div class="msg__reply" data-jump="${esc(m.reply_to)}">
      <div class="msg__reply-name">${esc(qName)}</div>
      <div class="msg__reply-text">${wrapEmoji(esc(String(qText).slice(0, 90)))}</div></div>`;
  }

  const stateCls = m.pending ? ' msg--pending' : m.failed ? ' msg--failed' : '';
  return `<div class="msg msg--${mine ? 'out' : 'in'}${stateCls}" data-id="${m.id}"
       ${chColor ? `style="--ch-color:${esc(chColor)};--link-color:${esc(chColor)}"` : ''}>
    <div class="bubble">
      ${chHead}
      ${showAuthor && !m.channel_post ? `<div class="bubble__author">${premiumMark(m.sender_premium)}${verifyMark(m.sender_verified)}<span class="${m.sender_premium && m.sender_name_color ? 'name-color' : ''}">${esc(m.sender_name || 'Участник')}</span></div>` : ''}
      ${quote}${inner}${body}${botButtonsHtml(m)}
      <span class="bubble__meta">
        ${m.edited_at ? '<span class="msg__edited">изменено</span>' : ''}
        ${views}
        ${fmtTime(m.created_at)}
        ${mine && !m.channel_post ? sendStatus(m) : ''}
      </span>
      ${coinReact || reactions ? `<div class="reactions">${coinReact}${reactionsInner(m)}</div>` : ''}
    </div></div>`;
}

/* Ряд обычных реакций без обёртки: обёртку рисуем снаружи вместе
   с котокоин-кнопкой, чтобы всё лежало в одну строку. */
function reactionsInner(m) {
  return (m.reactions_list || []).map(r => `
    <button class="reaction ${r.mine ? 'is-mine' : ''}" data-react="${esc(m.id)}" data-emoji="${esc(r.emoji)}">
      <span class="reaction__emoji">${r.emoji}</span>
      <span class="reaction__count">${r.count}</span>
    </button>`).join('');
}

/* Кнопка котокоин-реакции поста канала */
function coinReactBtn(m) {
  const c = m.coin_react || { total: 0, count: 0, mine: 0 };
  return `<button class="creact ${c.mine ? 'is-mine' : ''}" data-coinreact="${esc(m.id)}"
      title="${esc(t('creact.hint'))}">
    <span class="creact__ring">${svg('i-coin', 'icon')}</span>
    ${c.total
      ? `<span class="creact__count">${fmtCoins(c.total)}</span>`
      : `<span class="creact__label">${esc(t('creact.short'))}</span>`}
  </button>`;
}

/* Сообщение о звонке: пока звонок идёт — приглашение с кнопкой входа,
   после завершения ЭТО ЖЕ сообщение превращается в итог с длительностью. */
function renderCallMessage(m) {
  let d = {};
  try { d = JSON.parse(m.body || '{}'); } catch {}
  const mine = m.sender_id === state.me.id;
  const over = d.event === 'finished';
  const live = !over && gcRooms.has(m.chat_id);
  const title = callMessageText(m);
  const sub = over ? '' : (live ? t('gcall.join') : t('gcall.ended'));

  return `<div class="msg msg--${mine ? 'out' : 'in'} msg--call" data-id="${esc(m.id)}">
    <div class="bubble">
      <div class="callmsg ${over ? 'callmsg--over' : ''}" data-call-chat="${esc(m.chat_id)}" data-event="${esc(d.event || '')}">
        <span class="callmsg__icon">${svg(over ? 'i-phone-off' : 'i-phone', 'icon')}</span>
        <span class="callmsg__body">
          <span class="callmsg__title">${esc(title)}</span>
          ${sub ? `<span class="callmsg__sub">${esc(sub)}</span>` : ''}
        </span>
        ${over ? '' : `<button class="btn btn--primary callmsg__join" data-join-call="${esc(m.chat_id)}" ${live ? '' : 'hidden'}>${esc(t('gcall.joinBtn'))}</button>`}
      </div>
      <span class="bubble__meta">${fmtTime(m.created_at)}</span>
    </div></div>`;
}

function renderPoll(p) {
  const opts = p.options.map(o => {
    const pct = p.total ? Math.round(o.votes / p.total * 100) : 0;
    return `<div class="poll__opt" data-poll="${p.id}" data-opt="${o.id}">
      <span class="poll__pct">${pct}%</span>
      <div><div>${wrapEmoji(esc(o.text))}</div>
      <div class="poll__bar"><div class="poll__fill" style="width:${pct}%"></div></div></div></div>`;
  }).join('');
  return `<div class="poll">
    <div class="poll__q">${wrapEmoji(esc(p.question))}</div>
    <div class="poll__type">${p.anonymous ? 'Анонимный опрос' : 'Открытый опрос'}${p.multiple ? ' • несколько ответов' : ''}</div>
    ${opts}<div class="poll__total">Проголосовало: ${p.total}</div></div>`;
}

function bindMessageEvents() {
  /* Синяя команда бота (/start и т.п.): клик отправляет её заново */
  $$('.botcmd').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.onclick = (ev) => {
      ev.stopPropagation();
      const chat = state.activeChat;
      if (!chat || !isBotChat(chat)) return;
      queueOutgoing({ chatId: chat.id, kind: 'text', body: el.dataset.cmd });
    };
  });

  /* Кнопка «Зайти» в приглашении на групповой звонок */
  $$('[data-join-call]').forEach(b => {
    if (b.dataset.bound) return;
    b.dataset.bound = '1';
    b.onclick = () => gcJoin(b.dataset.joinCall, false);
  });

  /* Правый клик и долгое нажатие — меню сообщения */
  $$('.msg').forEach(el => {
    if (el.dataset.ctxBound) return;
    el.dataset.ctxBound = '1';
    const id = el.dataset.id;
    el.addEventListener('contextmenu', (ev) => showMessageMenu(ev, id));

    let touchTimer = null;
    el.addEventListener('touchstart', (ev) => {
      touchTimer = setTimeout(() => {
        const t = ev.touches[0];
        showMessageMenu({ preventDefault: () => {}, clientX: t.clientX, clientY: t.clientY }, id);
      }, 480);
    }, { passive: true });
    const cancel = () => clearTimeout(touchTimer);
    el.addEventListener('touchend', cancel);
    el.addEventListener('touchmove', cancel);
  });

  /* Повторная отправка сообщения */
  $$('[data-retry]').forEach(el => el.onclick = (ev) => {
    ev.stopPropagation();
    retryOutgoing(el.dataset.retry);
  });

  /* Кнопка «Участвовать» в розыгрыше */
  bindGiveawayCardEvents();

  /* Реакции: обычные эмодзи и котокоин-реакция поста канала */
  bindReactionButtons();

  /* Ссылки: внутренние открывают канал, внешние — браузер */
  $$('.msg-link').forEach(el => el.onclick = (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    const href = el.dataset.link;
    if (el.dataset.internal) openByLink(href);
    else window.open(href, '_blank', 'noopener');
  });

  /* Просмотры постов канала — с окном 24 часа на стороне сервера */
  scheduleViews();

  /* Переход к процитированному сообщению */
  $$('.msg__reply').forEach(el => el.onclick = (ev) => {
    ev.stopPropagation();
    const target = $(`.msg[data-id="${el.dataset.jump}"]`);
    if (!target) return toast('Сообщение выше по истории');
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('is-flash');
    void target.offsetWidth;
    target.classList.add('is-flash');
  });

  $$('.poll__opt').forEach(el => el.onclick = async () => {
    try { await api(`/api/polls/${el.dataset.poll}/vote`, { method: 'POST', body: { optionId: el.dataset.opt } }); }
    catch (e) { toast(e.message, 'error'); }
  });

  /* Голосовые: воспроизведение с прогрессом по волне */
  $$('.voice').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    const btn = $('.voice__play', el);
    const timeEl = $('.voice__time', el);
    const total = timeEl.textContent;
    const audio = new Audio(el.dataset.src);
    audio.preload = 'metadata';
    btn.onclick = () => {
      $$('audio').forEach(a => a !== audio && a.pause());
      if (audio.paused) { audio.play().catch(() => toast('Не удалось воспроизвести', 'error')); }
      else audio.pause();
    };
    audio.onplay = () => btn.innerHTML = svg('i-pause', 'icon icon-sm');
    audio.onpause = () => btn.innerHTML = svg('i-play', 'icon icon-sm');
    audio.ontimeupdate = () => {
      const bars = $$('.voice__bar', el);
      const dur = isFinite(audio.duration) && audio.duration ? audio.duration : 1;
      const n = Math.floor(audio.currentTime / dur * bars.length);
      bars.forEach((b, i) => b.classList.toggle('is-played', i <= n));
      timeEl.textContent = fmtDur(audio.currentTime);
    };
    audio.onended = () => {
      btn.innerHTML = svg('i-play', 'icon icon-sm');
      timeEl.textContent = total;
      $$('.voice__bar', el).forEach(b => b.classList.remove('is-played'));
    };
  });

  /* Музыка: плеер с перемоткой. Играет что-то одно — начав новый трек,
     останавливаем прежний, иначе получится каша из нескольких дорожек. */
  $$('.audio').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    const btn = $('.audio__play', el);
    const fill = $('.audio__fill', el);
    const seek = $('.audio__seek', el);
    const timeEl = $('.audio__time', el);
    const audio = new Audio(el.dataset.audio);
    audio.preload = 'metadata';
    /* Ссылка на дорожку рядом с разметкой: так её видно и снаружи —
       например, чтобы остановить чужой трек при запуске нового. */
    el._audio = audio;

    const paint = () => {
      const dur = isFinite(audio.duration) && audio.duration ? audio.duration : 0;
      fill.style.width = dur ? (audio.currentTime / dur * 100) + '%' : '0%';
      timeEl.textContent = dur
        ? `${fmtDur(audio.currentTime)} / ${fmtDur(dur)}`
        : fmtDur(audio.currentTime);
    };

    btn.onclick = (ev) => {
      ev.stopPropagation();
      $$('audio').forEach(a => a !== audio && a.pause());
      document.querySelectorAll('video').forEach(v => v.pause());
      if (audio.paused) {
        audio.play().catch(() => toast(t('media.playFail'), 'error'));
      } else audio.pause();
    };

    /* Перемотка щелчком по полосе */
    seek.onclick = (ev) => {
      ev.stopPropagation();
      const dur = isFinite(audio.duration) && audio.duration ? audio.duration : 0;
      if (!dur) return;
      const r = seek.getBoundingClientRect();
      const ratio = Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 1);
      audio.currentTime = ratio * dur;
      paint();
    };

    audio.onplay = () => { btn.innerHTML = svg('i-pause', 'icon'); el.classList.add('is-playing'); };
    audio.onpause = () => { btn.innerHTML = svg('i-play', 'icon'); el.classList.remove('is-playing'); };
    audio.onloadedmetadata = paint;
    audio.ontimeupdate = paint;
    audio.onerror = () => { timeEl.textContent = t('media.playFail'); };
    audio.onended = () => {
      btn.innerHTML = svg('i-play', 'icon');
      el.classList.remove('is-playing');
      audio.currentTime = 0;
      fill.style.width = '0%';
      paint();
    };
  });
}

/* ------------------------------------------------------------------ */
/*  ЧЕРНОВИКИ                                                          */
/*  Недописанное сообщение остаётся за чатом: ушли в другой чат —      */
/*  текст ждёт на месте, а в списке видно пометку «Черновик».          */
/* ------------------------------------------------------------------ */
const DRAFT_STORE = 'kg_drafts';

function loadDrafts() {
  try { return JSON.parse(localStorage.getItem(DRAFT_STORE) || '{}'); }
  catch { return {}; }
}
let DRAFTS = loadDrafts();

function saveDrafts() {
  try { localStorage.setItem(DRAFT_STORE, JSON.stringify(DRAFTS)); } catch {}
}

/* Черновик хранится только пока в поле есть текст. Правка чужого
   сообщения черновиком не считается — это другой режим. */
function stashDraft(chatId) {
  if (!chatId || state.editing) return;
  const text = ($('#input')?.value || '').trim();
  const had = DRAFTS[chatId];
  if (text) DRAFTS[chatId] = text; else delete DRAFTS[chatId];
  if (had !== DRAFTS[chatId]) { saveDrafts(); renderChats(); }
}

function restoreDraft(chatId) {
  const input = $('#input');
  if (!input) return;
  input.value = DRAFTS[chatId] || '';
  input.style.height = 'auto';
  if (input.value) input.style.height = Math.min(input.scrollHeight, 168) + 'px';
}

function clearDraft(chatId) {
  if (!chatId || !DRAFTS[chatId]) return;
  delete DRAFTS[chatId];
  saveDrafts();
  renderChats();
}

/* ------------------------------------------------------------------ */
/*  ОТПРАВКА                                                           */
/* ------------------------------------------------------------------ */
async function sendMessage() {
  const chat = state.activeChat;
  if (!chat) return;
  const input = $('#input');
  const text = input.value.trim();
  if (!text && !state.attachment) return;

  /* Режим правки — уходит отдельным событием */
  if (state.editing) {
    if (!text) return toast('Текст не может быть пустым', 'error');
    const id = state.editing.id;
    let out = text, ivOut = null;
    if (chat.type === 'private' && chat.peer_id && state.editing.encrypted) {
      const enc = await E2E.encrypt(await E2E.sharedKey(chat.peer_id), text);
      if (!enc) return toast('Не удалось сохранить правку', 'error');
      out = enc.body; ivOut = enc.iv;
    }
    state.socket.emit('message:edit', { id, text: out, iv: ivOut });
    input.value = ''; input.style.height = 'auto';
    clearCompose();
    return;
  }

  const payload = { chatId: chat.id, kind: 'text', body: text };
  if (state.replyTo) payload.replyTo = state.replyTo.id;
  if (state.attachment) {
    const a = state.attachment;
    Object.assign(payload, {
      kind: a.kind, mediaUrl: a.url, mediaName: a.name,
      mediaSize: a.size, mime: a.mime, duration: a.duration
    });
  }
  /* Чат с ботом не шифруется: команды читает сервер, а не человек.
     Личные переписки между людьми по-прежнему E2E. */
  if (chat.type === 'private' && chat.peer_id && text && !isBotChat(chat)) {
    const enc = await E2E.encrypt(await E2E.sharedKey(chat.peer_id), text);
    if (enc) { payload.body = enc.body; payload.iv = enc.iv; payload.encrypted = true; }
  }

  queueOutgoing(payload);
  clearDraft(chat.id);
  input.value = ''; input.style.height = 'auto';
  clearAttachment();
  clearCompose();
}

/* ------------------------------------------------------------------ */
/*  ОЧЕРЕДЬ ИСХОДЯЩИХ                                                  */
/*  Сообщение видно сразу; уходит, когда связь восстановится.          */
/* ------------------------------------------------------------------ */
const SEND_TIMEOUT = 12000;

function queueOutgoing(payload) {
  const localId = 'local_' + Math.random().toString(36).slice(2, 11);
  const draft = {
    id: localId, local_id: localId, chat_id: payload.chatId,
    sender_id: state.me.id, sender_name: state.me.display_name,
    kind: payload.kind, body: payload.body, iv: payload.iv || null,
    encrypted: payload.encrypted ? 1 : 0,
    media_url: payload.mediaUrl || null, media_name: payload.mediaName || null,
    media_size: payload.mediaSize || null, mime: payload.mime || null,
    duration: payload.duration || null, reply_to: payload.replyTo || null,
    created_at: Math.floor(Date.now() / 1000),
    pending: true, failed: false
  };
  state.outbox.push({ localId, payload, draft, tries: 0 });

  if (state.activeChat?.id === payload.chatId) {
    state.messages.push(draft);
    renderMessages();
  }
  flushOutbox();
}

function flushOutbox() {
  if (!state.outbox.length) return;
  /* Ориентируемся на реальное соединение, а не на navigator.onLine:
     в Electron и за прокси этот флаг часто врёт и блокировал бы отправку. */
  if (!state.socket?.connected) { updateNetBar(); return; }

  for (const item of state.outbox) {
    if (item.sending) continue;
    item.sending = true;
    item.tries++;

    const timer = setTimeout(() => {
      /* Ответа нет — вернём в очередь и попробуем позже */
      item.sending = false;
      markOutgoing(item.localId, { pending: true, failed: false });
    }, SEND_TIMEOUT);

    state.socket.emit('message:send', item.payload, (res) => {
      clearTimeout(timer);
      state.outbox = state.outbox.filter(x => x.localId !== item.localId);
      if (res?.ok && res.message) replaceLocalMessage(item.localId, res.message);
      else markOutgoing(item.localId, { pending: false, failed: true });
    });
  }
}

/* Локальный черновик заменяем настоящим сообщением с сервера */
function replaceLocalMessage(localId, real) {
  const i = state.messages.findIndex(m => m.id === localId);
  if (i >= 0) {
    /* Сервер уже мог прислать это сообщение через message:new */
    if (state.messages.some(m => m.id === real.id)) state.messages.splice(i, 1);
    else state.messages[i] = real;
    renderMessages();
  }
}

function markOutgoing(localId, flags) {
  const m = state.messages.find(x => x.id === localId);
  if (!m) return;
  Object.assign(m, flags);
  renderMessages();
}

/* Удаление недоставленного сообщения: оно есть только на клиенте */
function removeLocalMessage(id) {
  state.messages = state.messages.filter(x => x.id !== id);
  state.outbox = state.outbox.filter(x => x.localId !== id);
  renderMessages();
}

/* Повторная отправка после сбоя */
function retryOutgoing(localId) {
  const m = state.messages.find(x => x.id === localId);
  if (!m) return;
  Object.assign(m, { pending: true, failed: false });
  const known = state.outbox.find(x => x.localId === localId);
  if (known) { known.sending = false; }
  else {
    const payload = {
      chatId: m.chat_id, kind: m.kind, body: m.body,
      iv: m.iv, encrypted: !!m.encrypted,
      mediaUrl: m.media_url, mediaName: m.media_name, mediaSize: m.media_size,
      mime: m.mime, duration: m.duration, replyTo: m.reply_to
    };
    state.outbox.push({ localId, payload, draft: m, tries: 0 });
  }
  renderMessages();
  flushOutbox();
}

/* ------------------------------------------------------------------ */
/*  ЗАГРУЗКА ФАЙЛОВ С ПРОГРЕССОМ                                       */
/* ------------------------------------------------------------------ */
/* fetch не умеет сообщать прогресс отправки, поэтому XMLHttpRequest */
function uploadWithProgress(file, onProgress) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    const token = Session.get();
    if (token) xhr.setRequestHeader('X-Session', token);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded, e.total);
    };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) {
        onProgress?.(file.size, file.size);
        resolve(data);
      } else {
        reject(new Error(data.message || 'Не удалось загрузить файл'));
      }
    };
    xhr.onerror = () => reject(new Error(navigator.onLine
      ? 'Проблема с доступом к серверу'
      : 'Нет подключения к интернету'));
    xhr.ontimeout = () => reject(new Error('Превышено время ожидания'));
    xhr.onabort = () => reject(Object.assign(new Error('Загрузка отменена'), { aborted: true }));

    state.upload = { xhr, file };
    xhr.send(fd);
  });
}

async function uploadFile(file) {
  const limit = uploadLimit();
  if (file.size > limit) {
    return toast(state.me?.is_premium
      ? 'Файл больше 1 ГБ'
      : 'Файл больше 50 МБ. С Kotogram Premium можно загружать до 1 ГБ', 'error');
  }
  if (state.socket && !state.socket.connected) {
    return toast('Нет связи с сервером. Попробуйте ещё раз', 'error');
  }

  /* Показываем панель сразу, ещё до окончания загрузки */
  $('#attachName').textContent = file.name;
  $('#attachSize').hidden = true;
  $('#attachProgress').hidden = false;
  $('#attachProgressFill').style.width = '0%';
  $('#attachProgressText').textContent = `0 Б / ${fmtSize(file.size)}`;
  $('#attachPreview').hidden = false;
  state.attachment = null;

  const report = (loaded, total) => {
    const pct = total ? Math.round((loaded / total) * 100) : 0;
    $('#attachProgressFill').style.width = pct + '%';
    $('#attachProgressText').textContent = `${fmtSize(loaded)} / ${fmtSize(total)}`;
  };

  try {
    let r;
    /* Premium: большие файлы летят параллельно кусками (быстрая загрузка).
       Мелкие и обычные аккаунты — как раньше, одним запросом. */
    if (state.me?.is_premium && file.size > UPLOAD_CHUNK) {
      r = await uploadChunked(file, report);
    } else {
      r = await uploadWithProgress(file, (loaded, total) => report(loaded, total));
    }

    /* Вид определяет сервер: он же чинит имя и уточняет тип по расширению,
       когда браузер прислал application/octet-stream. */
    const kind = r.kind || mediaKindOf(r.mime, r.name);
    state.attachment = { url: r.url, name: r.name, size: r.size, mime: r.mime, kind };
    $('#attachProgress').hidden = true;
    $('#attachSize').hidden = false;
    $('#attachSize').textContent = fmtSize(r.size);
  } catch (e) {
    clearAttachment();
    if (!e.aborted) toast(e.message || 'Ошибка загрузки', 'error');
  } finally {
    state.upload = null;
  }
}

/* Размер одного куска и число одновременных потоков (Premium) */
const UPLOAD_CHUNK = 4 * 1024 * 1024;   // 4 МБ
const UPLOAD_PARALLEL = 5;

/* Параллельная загрузка кусками: файл режется, куски уходят сразу пачкой */
async function uploadChunked(file, onProgress) {
  const totalChunks = Math.max(1, Math.ceil(file.size / UPLOAD_CHUNK));

  const init = await api('/api/upload/init', { method: 'POST', body: {
    name: file.name, size: file.size, mime: file.type
  } });
  const uploadId = init.uploadId;

  /* Считаем, сколько байт уже ушло, для прогресса */
  let doneBytes = 0;
  const bump = (n) => { doneBytes += n; onProgress?.(Math.min(doneBytes, file.size), file.size); };

  const sendChunk = async (index) => {
    const start = index * UPLOAD_CHUNK;
    const end = Math.min(file.size, start + UPLOAD_CHUNK);
    const blob = file.slice(start, end);
    const fd = new FormData();
    fd.append('uploadId', uploadId);
    fd.append('index', String(index));
    fd.append('chunk', blob, 'chunk');
    /* raw: fetch сам выставит multipart-заголовок с границей */
    await api('/api/upload/chunk', { method: 'POST', raw: fd });
    bump(end - start);
  };

  /* Пул из UPLOAD_PARALLEL потоков разбирает очередь кусков */
  const queue = Array.from({ length: totalChunks }, (_, i) => i);
  const workers = Array.from({ length: Math.min(UPLOAD_PARALLEL, totalChunks) }, async () => {
    while (queue.length) {
      const i = queue.shift();
      await sendChunk(i);
    }
  });
  await Promise.all(workers);

  const r = await api('/api/upload/finalize', { method: 'POST', body: { uploadId } });
  onProgress?.(file.size, file.size);
  return r;
}

function clearAttachment() {
  /* Незавершённую загрузку обрываем, чтобы не занимала канал */
  if (state.upload?.xhr) { try { state.upload.xhr.abort(); } catch {} }
  state.upload = null;
  state.attachment = null;
  $('#attachPreview').hidden = true;
  $('#attachProgress').hidden = true;
  $('#attachSize').hidden = false;
  $('#fileInput').value = '';
}

/* ------------------------------------------------------------------ */
/*  ГОЛОСОВЫЕ СООБЩЕНИЯ                                                */
/* ------------------------------------------------------------------ */
function pickMime() {
  const list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  for (const m of list) if (window.MediaRecorder?.isTypeSupported(m)) return m;
  return '';
}

async function startRecord() {
  if (!state.activeChat) return toast('Откройте чат', 'error');
  if (!navigator.mediaDevices?.getUserMedia) return toast('Микрофон недоступен', 'error');
  if (!window.MediaRecorder) return toast('Запись не поддерживается', 'error');

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    state.recStream = stream;

    /* Web Audio API — индикация уровня сигнала на кнопке */
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    ctx.createMediaStreamSource(stream).connect(analyser);
    state.recCtx = ctx;
    const data = new Uint8Array(analyser.frequencyBinCount);
    const meter = () => {
      if (!state.recorder) return;
      analyser.getByteFrequencyData(data);
      const level = data.reduce((a, b) => a + b, 0) / data.length / 255;
      $('#btnSend').style.transform = `scale(${1 + Math.min(level, .5) * .3})`;
      requestAnimationFrame(meter);
    };

    const mime = pickMime();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    state.recorder = rec; state.chunks = []; state.recStart = Date.now(); state.recCancelled = false;

    rec.ondataavailable = (e) => { if (e.data && e.data.size) state.chunks.push(e.data); };
    rec.onerror = () => { toast('Ошибка записи', 'error'); cleanupRecord(); };
    rec.onstop = async () => {
      const dur = Math.round((Date.now() - state.recStart) / 1000);
      const blob = new Blob(state.chunks, { type: rec.mimeType || 'audio/webm' });
      cleanupRecord();
      if (state.recCancelled) return;
      if (dur < 1 || blob.size < 512) return toast('Слишком короткая запись', 'error');

      const ext = (rec.mimeType || '').includes('mp4') ? 'm4a' : (rec.mimeType || '').includes('ogg') ? 'ogg' : 'webm';
      const file = new File([blob], `voice_${Date.now()}.${ext}`, { type: blob.type });
      const chatId = state.activeChat.id;
      try {
        /* Голосовое тоже показывает прогресс отправки */
        const r = await uploadWithProgress(file, (loaded, total) => {
          const pct = total ? Math.round((loaded / total) * 100) : 0;
          $('#recTime').textContent = `отправка ${pct}%`;
        });
        queueOutgoing({
          chatId, kind: 'voice', body: '',
          mediaUrl: r.url, mediaName: r.name, mediaSize: r.size, mime: r.mime, duration: dur
        });
      } catch (e) {
        if (!e.aborted) toast(e.message || 'Не удалось отправить', 'error');
      } finally { state.upload = null; }
    };

    rec.start(200);
    meter();
    $('#btnSend').classList.add('is-recording');
    $('#recBar').hidden = false;
    $('#input').disabled = true;
    state.recTimer = setInterval(() => {
      const s = Math.floor((Date.now() - state.recStart) / 1000);
      $('#recTime').textContent = fmtDur(s);
      if (s >= 300) stopRecord();                 // максимум 5 минут
    }, 200);
  } catch (e) {
    toast(e.name === 'NotAllowedError' ? 'Доступ к микрофону запрещён' : 'Микрофон недоступен', 'error');
  }
}

function stopRecord() { if (state.recorder?.state === 'recording') state.recorder.stop(); }
function cancelRecord() { state.recCancelled = true; stopRecord(); }

function cleanupRecord() {
  clearInterval(state.recTimer); state.recTimer = null;
  state.recStream?.getTracks().forEach(t => t.stop());
  state.recCtx?.close().catch(() => {});
  state.recorder = null; state.recStream = null; state.recCtx = null; state.chunks = [];
  $('#btnSend').classList.remove('is-recording');
  $('#btnSend').style.transform = '';
  $('#recBar').hidden = true;
  $('#recTime').textContent = '0:00';
  $('#input').disabled = false;
}




/* ------------------------------------------------------------------ */
/*  ПРОСМОТРЫ И ССЫЛКИ                                                 */
/* ------------------------------------------------------------------ */
let viewsTimer = null;

/* Считаем просмотренными только те посты, что реально попали на экран */
function scheduleViews() {
  if (state.activeChat?.type !== 'channel') return;
  clearTimeout(viewsTimer);
  viewsTimer = setTimeout(() => {
    const box = $('#messages');
    if (!box) return;
    const seen = [];
    const top = box.scrollTop, bottom = top + box.clientHeight;
    $$('.msg', box).forEach(el => {
      const y = el.offsetTop, h = el.offsetHeight;
      if (y + h >= top && y <= bottom) seen.push(el.dataset.id);
    });
    if (seen.length) state.socket?.emit('message:view', { chatId: state.activeChat.id, ids: seen });
  }, 700);
}

/* Открытие ссылки вида k.me/имя или k.me/+код */
async function openByLink(raw) {
  const q = String(raw || '').trim();
  try {
    const r = await api('/api/resolve?q=' + encodeURIComponent(q));
    if (r.kind === 'user') return openUserProfile(r.user.id);

    const chat = r.chat;
    if (r.joined) {
      await loadChats();
      const local = state.chats.find(c => c.id === chat.id);
      if (local) { closeModal(); return openChat(local); }
    }
    confirmDialog({
      title: chat.title,
      text: chat.type === 'channel'
        ? `Подписаться на канал? ${chat.members_count || 1} подписчиков.`
        : `Вступить в группу? ${chat.members_count || 1} участников.`,
      okText: chat.type === 'channel' ? 'Подписаться' : 'Вступить',
      onOk: async () => {
        try {
          await api(`/api/chats/${chat.id}/join`, { method: 'POST' });
          await loadChats();
          const local = state.chats.find(c => c.id === chat.id);
          if (local) openChat(local);
          toast(chat.type === 'channel' ? 'Вы подписались' : 'Вы вступили', 'ok');
        } catch (e) { toast(e.message, 'error'); }
      }
    });
  } catch (e) {
    toast(e.message || 'Ссылка не найдена', 'error');
  }
}

/* ------------------------------------------------------------------ */
/*  ПРОФИЛЬ ДРУГОГО ПОЛЬЗОВАТЕЛЯ (только просмотр)                     */
/* ------------------------------------------------------------------ */
function lastSeenText(p) {
  if (p.online) return 'в сети';
  if (p.hidden_last_seen || !p.last_seen) return 'был(а) недавно';
  const d = new Date(p.last_seen);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const yest = new Date(now); yest.setDate(now.getDate() - 1);
  const hhmm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `был(а) сегодня в ${hhmm}`;
  if (d.toDateString() === yest.toDateString()) return `был(а) вчера в ${hhmm}`;
  return `был(а) ${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} в ${hhmm}`;
}

async function openUserProfile(userId) {
  let p;
  try { p = (await api(`/api/users/${userId}/profile`)).profile; }
  catch (e) { return toast(e.message || 'Профиль недоступен', 'error'); }

  state.viewUser = p;

  $('#upAvatar').innerHTML = p.avatar ? avatarMediaHtml(p.avatar, p.avatar_frame, p.is_premium) : esc(initials(p.display_name));
  $('#upAvatar').style.background = p.avatar ? 'transparent' : p.avatar_color;
  /* Рядом с именем — галочка: золотая у владельца, синяя у верифицированных.
     Перед ней — значок Premium, если подписка активна. */
  $('#upName').innerHTML = (p.is_bot ? botTag() : '') + premiumMark(p.is_premium) + verifyMark(p.verified)
    + `<span class="${nameColorCls(p)}">${esc(p.display_name)}</span>`;

  const st = $('#upStatus');
  st.textContent = lastSeenText(p);
  st.classList.toggle('is-online', !!p.online);

  const bio = $('#upBio');
  bio.hidden = !p.bio;
  bio.textContent = p.bio || '';

  /* Оформление профиля: цвет и фоновое эмодзи видны всем */
  applyProfileBg($('#upHero'), p.profile_color, p.profile_emoji);

  /* Рейтинг человека виден всем, кто открыл его профиль */
  $('#upUsername').innerHTML = ratingBadgeHtml(p.rating, p.id) + `<span>@${esc(p.username)}</span>`;

  /* Дата рождения и поздравление — только для людей из контактов */
  const bRow = $('#upBirthdayRow');
  bRow.hidden = !p.birthday;
  if (p.birthday) {
    $('#upBirthday').textContent = fmtBirthday(p.birthday)
      + (p.age != null ? ` — ${p.age} ${yearsWord(p.age)}` : '');
    $('#upBirthdaySub').textContent = p.birthday_today
      ? 'Сегодня день рождения 🎉' : 'Дата рождения';
  }

  const greet = $('#btnUpGreet');
  const canGreet = p.birthday_today && p.is_contact && !p.is_blocked && !p.blocked_me;
  greet.hidden = !canGreet;
  if (canGreet) {
    const done = (state.birthdays || []).find(u => u.id === p.id)?.greeted;
    $('#upGreetText').textContent = done ? 'Вы уже поздравили' : 'Поздравить с днём рождения';
    greet.disabled = !!done;
  }

  /* Контакты */
  $('#upContactText').textContent = p.is_contact ? 'Удалить из контактов' : 'Добавить в контакты';
  $('#btnUpContact').querySelector('use')
    .setAttribute('href', p.is_contact ? '#i-user-minus' : '#i-user-plus');

  /* Бот: в контакты не добавляется, даты рождения нет, звонить нельзя.
     Сервер это тоже запрещает — здесь просто убираем бесполезные кнопки. */
  const bot = !!p.is_bot;
  $('#btnUpContact').hidden = bot;
  /* Боту можно «Остановить»: он исчезнет из списка и перестанет отвечать */
  $('#btnUpStop').hidden = !bot;

  /* Подарки: кнопку показываем, только если они есть */
  const gcount = Number(p.gifts_count) || 0;
  const gbtn = $('#btnUpGifts');
  gbtn.hidden = bot || !gcount;
  $('#upGiftsText').textContent = `${gcount} ${plural(gcount, 'подарок', 'подарка', 'подарков')}`;
  gbtn.onclick = () => openUserGifts(p.id, p.display_name);

  /* Подарить этому человеку: бот и заблокированные исключены */
  const sbtn = $('#btnUpGiftSend');
  sbtn.hidden = bot || !!p.is_blocked;
  sbtn.onclick = () => { gsendFromProfile = true; openGiftSend(p); };
  if (bot) { bRow.hidden = true; greet.hidden = true; }

  /* Уведомления по чату с этим человеком */
  const chat = state.chats.find(c => c.peer_id === p.id);
  const muted = !!chat?.muted;
  $('#swUpMute').classList.toggle('is-on', !muted);
  $('#upMuteSub').textContent = muted ? 'Отключены' : 'Включены';

  /* Блокировка */
  $('#upBlockText').textContent = p.is_blocked ? 'Разблокировать' : 'Заблокировать';
  $('#upBlockSub').textContent = p.is_blocked
    ? 'Сейчас переписка недоступна'
    : 'Переписка станет недоступна';

  $('#btnUpMessage').disabled = p.is_blocked || p.blocked_me;

  openModal('modalUser');
}

function bindUserProfile() {
  $('#btnCopyUsername').onclick = async () => {
    const u = '@' + (state.viewUser?.username || '');
    try { await navigator.clipboard.writeText(u); toast('Скопировано: ' + u, 'ok'); }
    catch { toast('Не удалось скопировать', 'error'); }
  };

  $('#btnUpMessage').onclick = async () => {
    const p = state.viewUser; if (!p) return;
    try {
      const { chatId } = await api('/api/chats/private', { method: 'POST', body: { userId: p.id } });
      closeModal(); await loadChats();
      openChat(state.chats.find(c => c.id === chatId));
    } catch (e) { toast(e.message, 'error'); }
  };

  $('#btnUpContact').onclick = async () => {
    const p = state.viewUser; if (!p) return;
    try {
      if (p.is_contact) {
        await api(`/api/contacts/${p.id}`, { method: 'DELETE' });
        toast('Удалён из контактов', 'ok');
      } else {
        await api('/api/contacts', { method: 'POST', body: { userId: p.id } });
        toast('Добавлен в контакты', 'ok');
      }
      await loadBirthdays();
      openUserProfile(p.id);
    } catch (e) { toast(e.message, 'error'); }
  };

  $('#swUpMute').onclick = async () => {
    const p = state.viewUser; if (!p) return;
    const chat = state.chats.find(c => c.peer_id === p.id);
    if (!chat) return toast('Сначала начните переписку', 'error');
    const nextMuted = $('#swUpMute').classList.contains('is-on');
    try {
      await api(`/api/chats/${chat.id}/mute`, { method: 'POST', body: { muted: nextMuted } });
      $('#swUpMute').classList.toggle('is-on', !nextMuted);
      $('#upMuteSub').textContent = nextMuted ? 'Отключены' : 'Включены';
      await loadChats();
    } catch (e) { toast(e.message, 'error'); }
  };

  $('#btnUpBlock').onclick = () => {
    const p = state.viewUser; if (!p) return;
    if (p.is_blocked) {
      doBlock(p.id, false);
    } else {
      confirmDialog({
        title: `Заблокировать ${p.display_name}?`,
        text: 'Вы перестанете получать его сообщения и звонки. Переписка станет недоступна обеим сторонам.',
        okText: 'Заблокировать', danger: true,
        onOk: () => doBlock(p.id, true)
      });
    }
  };

  /* Остановить бота: он исчезает из списка, снова общаться — через поиск */
  $('#btnUpStop').onclick = () => {
    const p = state.viewUser; if (!p) return;
    confirmDialog({
      title: `Остановить ${p.display_name}?`,
      text: 'Бот исчезнет из списка чатов и перестанет отвечать. Чтобы снова с ним общаться — найдите его через поиск.',
      okText: 'Остановить',
      danger: true,
      onOk: () => doStopBot(p.id)
    });
  };
}

async function doStopBot(botId) {
  try {
    await api(`/api/bots/${botId}/stop`, { method: 'POST' });
    closeModal();
    await loadChats();
    toast('Бот остановлен', 'ok');
  } catch (e) { toast(e.message || 'Не удалось остановить', 'error'); }
}

async function doBlock(userId, on) {
  try {
    await api(`/api/users/${userId}/block`, { method: 'POST', body: { blocked: on } });
    toast(on ? 'Пользователь заблокирован' : 'Пользователь разблокирован', 'ok');
    await loadChats();
    await refreshBlockedCount();
    openUserProfile(userId);
  } catch (e) { toast(e.message, 'error'); }
}

async function showBlockedList() {
  let users = [];
  try { users = (await api('/api/blocked')).users; } catch { return; }
  $('#listTitle').textContent = 'Заблокированные';
  $('#listBody').innerHTML = users.length ? users.map(u => `
    <div class="row" data-unblock="${u.id}">
      <div class="avatar avatar--sm" style="background:${u.avatar_color}">${avatarInner(u)}</div>
      <div class="row__body"><div class="row__title">${esc(u.display_name)}</div>
        <div class="row__sub">@${esc(u.username)}</div></div>
      <button class="btn btn--ghost btn--tiny">Разблокировать</button>
    </div>`).join('')
    : `<div class="list-empty">${svg('i-block')}<div>Список пуст</div></div>`;
  openModal('modalList');
  $$('[data-unblock]').forEach(el => el.onclick = async () => {
    await api(`/api/users/${el.dataset.unblock}/block`, { method: 'POST', body: { blocked: false } });
    toast('Разблокирован', 'ok');
    await refreshBlockedCount();
    showBlockedList();
  });
}

/* ------------------------------------------------------------------ */
/*  КОНТЕКСТНОЕ МЕНЮ СООБЩЕНИЯ                                         */
/* ------------------------------------------------------------------ */
function closeCtxMenu() {
  const m = $('#ctxMenu');
  m.classList.remove('is-open');
  m.innerHTML = '';
}

/* Служебное сообщение о звонке хранит JSON. Наружу — только человеческий
   текст: иначе он утекает в копирование, цитаты, уведомления и поиск. */
function callMessageText(m) {
  let d = {};
  try { d = JSON.parse(m.body || '{}'); } catch { return t('gcall.title'); }
  const time = fmtDur(d.duration || 0);
  if (d.event === 'finished') {
    return d.noAnswer ? t('gcall.noAnswer', { time }) : t('gcall.lasted', { time });
  }
  return d.by && d.by === state.me?.id
    ? t('gcall.youStarted')
    : t('gcall.started', { name: d.name || m.sender_name || '' });
}

/* Расшифрованный текст нужен и для копирования, и для правки */
async function plainTextOf(m) {
  if (m.kind === 'poll') return m.poll?.question || '';
  if (m.kind === 'call') return callMessageText(m);
  if (m.kind === 'system') return systemMessageText(m);
  return await messageText(m);
}

function openCtxMenu(x, y, items) {
  const menu = $('#ctxMenu');
  menu.innerHTML = items.map(it => it.sep
    ? '<div class="ctx-sep"></div>'
    : `<button class="ctx-item ${it.danger ? 'ctx-item--danger' : ''}" data-act="${it.act}">
         ${svg(it.icon, 'icon')}<span>${esc(it.label)}</span></button>`).join('');
  menu.classList.add('is-open');

  /* Держим меню в пределах окна */
  const r = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - r.width - 8);
  const top = Math.min(y, window.innerHeight - r.height - 8);
  menu.style.left = Math.max(8, left) + 'px';
  menu.style.top = Math.max(8, top) + 'px';

  $$('.ctx-item', menu).forEach(btn => {
    btn.onclick = () => {
      const act = items.find(i => i.act === btn.dataset.act);
      closeCtxMenu();
      act?.run?.();
    };
  });
}

/** Сохранить вложение на диск. В приложении открывается системное окно
    «Сохранить как…»; в обычном браузере — обычное скачивание. */
async function saveAttachment(m) {
  if (!m?.media_url) return;
  const name = m.media_name || defaultFileName(m);
  /* Electron: настоящий выбор папки и имени */
  if (window.kotogram?.saveAs) {
    try {
      const r = await window.kotogram.saveAs({ url: m.media_url, name });
      if (r?.ok) return toast(t('media.saved'), 'ok');
      if (r?.canceled) return;                 // человек передумал — молчим
      return toast(t('media.saveFail'), 'error');
    } catch (_) { return toast(t('media.saveFail'), 'error'); }
  }
  /* Запасной путь для браузера */
  const a = document.createElement('a');
  a.href = m.media_url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}

/** Имя по умолчанию, когда вложение пришло без него (голосовые, старые записи). */
function defaultFileName(m) {
  const url = String(m.media_url || '');
  const tail = url.split('/').pop() || '';
  /* Файлы на диске лежат как «время_код_имя» — отрезаем служебный префикс */
  const clean = tail.replace(/^\d+_[a-f0-9]{6,}_/i, '');
  if (clean) return decodeURIComponent(clean);
  const ext = { voice: '.ogg', audio: '.mp3', video: '.mp4', image: '.jpg' }[m.kind] || '';
  return 'kotogram' + ext;
}

async function showMessageMenu(ev, msgId) {
  ev.preventDefault();
  const m = state.messages.find(x => x.id === msgId);
  if (!m) return;

  const mine = m.sender_id === state.me.id;
  const isText = !m.kind || m.kind === 'text';
  const text = await plainTextOf(m);
  const items = [];

  /* Ответить — на любое сообщение */
  items.push({
    act: 'reply', icon: 'i-reply', label: 'Ответить',
    run: () => startReply(m)
  });

  /* Закрепить / Открепить — сразу под «Ответить», как в Telegram.
     Пункт виден только тем, кто вправе закреплять: в личке обоим,
     в группе и канале — администраторам. Служебные записи пропускаем. */
  if (pinState.canPin && pinState.chatId === m.chat_id && m.kind !== 'system') {
    const isPinned = pinState.items.some(x => x.id === m.id);
    items.push(isPinned
      ? { act: 'unpin', icon: 'i-pin-off', label: t('pin.unpin'), run: () => unpinMessage(m) }
      : { act: 'pin', icon: 'i-pin', label: t('pin.pin'), run: () => pinMessage(m) });
  }

  /* «Сохранить как…» — сразу под закрепом. Есть у всего, что приложено:
     файлы, картинки, видео, музыка и голосовые. */
  if (m.media_url && ['file', 'image', 'video', 'audio', 'voice'].includes(m.kind)) {
    items.push({
      act: 'saveas', icon: 'i-download', label: t('media.saveAs'),
      run: () => saveAttachment(m)
    });
  }

  /* Копировать — можно и чужое */
  if (text) {
    items.push({
      act: 'copy', icon: 'i-copy', label: 'Копировать текст',
      run: async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast('Текст скопирован', 'ok');
        } catch {
          const ta = document.createElement('textarea');
          ta.value = text; document.body.appendChild(ta); ta.select();
          document.execCommand('copy'); ta.remove();
          toast('Текст скопирован', 'ok');
        }
      }
    });
  }

  /* Редактировать — только своё текстовое */
  if (mine && isText && text) {
    items.push({
      act: 'edit', icon: 'i-edit', label: 'Редактировать',
      run: () => startEdit(m, text)
    });
  }

  /* Удалить — только своё, у всех сразу */
  if (mine) {
    items.push({ sep: true, act: 'sep1' });
    /* Недоставленное сообщение (сбой/не хватило коинов) живёт только локально:
       сервер о нём не знает, поэтому удаляем на месте, не дёргая сокет. */
    const localOnly = m.failed || m.pending || String(m.id).startsWith('local_');
    items.push({
      act: 'delete', icon: 'i-trash', label: 'Удалить', danger: true,
      run: () => confirmDialog({
        title: 'Удалить сообщение?',
        text: localOnly ? 'Сообщение будет удалено.' : 'Сообщение исчезнет у всех участников чата.',
        okText: 'Удалить', danger: true,
        onOk: () => {
          if (localOnly) removeLocalMessage(m.id);
          else state.socket.emit('message:delete', m.id);
        }
      })
    });
  }

  openCtxMenu(ev.clientX, ev.clientY, items);
}

/* ------------------------------------------------------------------ */
/*  ОТВЕТ И РЕДАКТИРОВАНИЕ                                             */
/* ------------------------------------------------------------------ */
function composeBar() { return $('#composeBar'); }

function showComposeBar(mode, title, text) {
  const bar = composeBar();
  $('#composeBarTitle').textContent = title;
  $('#composeBarText').textContent = text;
  $('#composeBarIcon').querySelector('use')
    .setAttribute('href', mode === 'edit' ? '#i-edit' : '#i-reply');
  bar.classList.add('is-open');
}

function clearCompose() {
  state.replyTo = null;
  state.editing = null;
  composeBar()?.classList.remove('is-open');
}

function startReply(m) {
  state.editing = null;
  state.replyTo = m;
  plainTextOf(m).then(t => {
    showComposeBar('reply', m.sender_name || (m.sender_id === state.me.id ? 'Вы' : 'Собеседник'),
      t || mediaLabel(m));
  });
  $('#input').focus();
}

function startEdit(m, text) {
  state.replyTo = null;
  state.editing = m;
  showComposeBar('edit', 'Редактирование', text);
  const input = $('#input');
  input.value = text;
  input.focus();
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 180) + 'px';
}

const mediaLabel = (m) => m.kind === 'call' ? callMessageText(m)
  : m.kind === 'system' ? systemMessageText(m) : ({
  image: 'Фотография', video: 'Видео', voice: 'Голосовое сообщение',
  file: m.media_name || 'Файл', poll: 'Опрос'
}[m.kind] || 'Сообщение');

/* ------------------------------------------------------------------ */
/*  ДИАЛОГ ПОДТВЕРЖДЕНИЯ                                               */
/* ------------------------------------------------------------------ */
function confirmDialog({ title, text, okText = 'Подтвердить', danger = false, onOk, onCancel }) {
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  const yes = $('#btnConfirmYes');
  yes.textContent = okText;
  yes.className = 'btn ' + (danger ? 'btn--danger' : 'btn--primary');
  openModal('modalConfirm');
  yes.onclick = () => { closeModal(); onOk?.(); };
  $('#btnConfirmNo').onclick = () => { closeModal(); onCancel?.(); };
}

/* ------------------------------------------------------------------ */
/*  ЗВОНКИ (WebRTC): аудио и видео в обе стороны                       */
/* ------------------------------------------------------------------ */
const RTC_CFG = {
  iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }]
};

/* Единое состояние звонка */
let callTimerId = null;

function callEls() {
  return {
    overlay: $('#callOverlay'), remoteV: $('#remoteVideo'), localV: $('#localVideo'),
    remoteA: $('#remoteAudio'), poster: $('#callPoster'), pAvatar: $('#callPosterAvatar'),
    pName: $('#callPosterName'), pState: $('#callPosterState'), timer: $('#callTimer'),
    btnMic: $('#btnCallMic'), btnCam: $('#btnCallCam'),
    btnAccept: $('#btnCallAcceptBig'), btnHangup: $('#btnCallHangup')
  };
}

function openCallUI({ name, avatar, color, stateText, incoming, video }) {
  const e = callEls();
  e.pName.textContent = name || 'Звонок';
  e.pState.textContent = stateText || 'соединение…';
  e.pAvatar.innerHTML = avatar ? `<img src="${esc(avatar)}" alt="">` : esc(initials(name));
  if (color && !avatar) e.pAvatar.style.background = color;
  /* Зелёная трубка только у входящего вызова. В остальных случаях
     в панели одна красная кнопка — завершить. */
  e.btnAccept.hidden = !incoming;
  e.btnHangup.title = incoming ? 'Отклонить звонок' : 'Завершить звонок';
  e.btnCam.hidden = false;
  e.btnCam.classList.toggle('is-off', !video);
  e.btnMic.classList.remove('is-off');
  e.timer.hidden = true;
  e.remoteV.classList.add('is-hidden');
  e.localV.classList.add('is-hidden');
  e.poster.classList.remove('is-hidden');
  e.overlay.classList.add('is-open');
}

function closeCallUI() {
  /* Звонок кончился — демонстрация не должна пережить его */
  if (screenShare.mode === 'call' && screenShare.stream) {
    screenShare.stream.getTracks().forEach(tr => tr.stop());
    screenShare.stream = null; screenShare.track = null;
    screenShare.mode = null; screenShare.camTrack = null;
  }
  stopShareMeter();
  closeScreenView();
  /* Окно выбора источника могло остаться открытым — снимаем его и
     отпускаем ожидающий промис, иначе оно всплывёт поверх списка чатов. */
  closeScreenPick(null);
  syncShareButtons(false);
  const hud = $('#callScrHud');
  if (hud) hud.hidden = true;

  stopRing();                            // окно закрылось — звук не переживает его
  const e = callEls();
  e.overlay.classList.remove('is-open');
  e.remoteV.srcObject = null;
  e.localV.srcObject = null;
  e.remoteA.srcObject = null;
  clearInterval(callTimerId); callTimerId = null;
  e.timer.hidden = true;
}

function startCallTimer() {
  const e = callEls();
  const t0 = Date.now();
  e.timer.hidden = false;
  clearInterval(callTimerId);
  callTimerId = setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    e.timer.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }, 500);
}

/* Показ входящего потока: видео в <video>, звук в <audio> */
function attachRemote(stream) {
  const e = callEls();
  e.remoteA.srcObject = stream;
  e.remoteV.srcObject = stream;
  const hasVideo = stream.getVideoTracks().length > 0;
  const show = () => {
    const live = stream.getVideoTracks().some(t => t.readyState === 'live' && !t.muted);
    e.remoteV.classList.toggle('is-hidden', !live);
    e.poster.classList.toggle('is-hidden', live);
  };
  if (hasVideo) {
    show();
    stream.getVideoTracks().forEach(t => {
      t.onunmute = show; t.onmute = show; t.onended = show;
    });
  }
  e.remoteV.play?.().catch(() => {});
}

function attachLocal(stream, video) {
  const e = callEls();
  e.localV.srcObject = stream;
  e.localV.classList.toggle('is-hidden', !video);
  e.localV.play?.().catch(() => {});
}

/* Создание peer-соединения с общими обработчиками */
function makePC(peerId) {
  const pc = new RTCPeerConnection(RTC_CFG);
  const remote = new MediaStream();

  pc.ontrack = (ev) => {
    /* Складываем все дорожки в один поток, иначе видео теряется */
    ev.streams[0]?.getTracks().forEach(t => {
      if (!remote.getTracks().includes(t)) remote.addTrack(t);
    });
    if (!ev.streams.length) remote.addTrack(ev.track);
    attachRemote(remote);
  };
  pc.onicecandidate = (ev) => {
    if (ev.candidate) state.socket.emit('call:ice', { to: peerId, candidate: ev.candidate });
  };
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(pc.connectionState)) hangUp(false);
    if (pc.connectionState === 'connected') {
      /* Соединение установлено — гудки снимаем и здесь: сигнал «ответили»
         мог не дойти, а звук обязан прекратиться в любом случае. */
      stopRing();
      callEls().pState.textContent = 'разговор';
      startCallTimer();
    }
  };
  return { pc, remote };
}

async function getMedia(video) {
  /* Берём устройства, выбранные в разделе «Звук и камера» */
  const audio = { echoCancellation: true, noiseSuppression: true };
  if (media.mic) audio.deviceId = { exact: media.mic };
  const videoCfg = { width: { ideal: 1280 }, height: { ideal: 720 } };
  if (media.cam) videoCfg.deviceId = { exact: media.cam };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio, video: video ? videoCfg : false });
  } catch (e) {
    /* Выбранное устройство исчезло — не срываем звонок, берём любое */
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: video ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false
    });
  }
}

/* ------------------------------------------------------------------ */
/*  ДЕМОНСТРАЦИЯ ЭКРАНА                                                */
/*  Общая часть для личного и группового звонка: выбор источника,      */
/*  захват, подмена видеодорожки и показатели кадров и задержки.       */
/* ------------------------------------------------------------------ */
const screenShare = {
  stream: null,          // поток экрана
  track: null,           // его видеодорожка
  mode: null,            // 'call' | 'gcall'
  camTrack: null,        // камера, снятая на время показа — вернём после
  meter: null,           // таймер счётчика кадров и задержки
  view: { pc: null, uid: null, meter: null }   // увеличенный просмотр
};

/* Настройки качества из окна выбора */
function screenConstraints(sourceId, quality) {
  const [h, fps] = String(quality || '720').split('-');
  const height = Number(h) || 720;
  const frameRate = Number(fps) || 30;
  /* Electron отдаёт конкретное окно только через chromeMediaSource */
  if (sourceId) {
    return {
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          maxWidth: Math.round(height * 16 / 9),
          maxHeight: height,
          maxFrameRate: frameRate
        }
      }
    };
  }
  return {
    audio: false,
    video: { height: { ideal: height }, frameRate: { ideal: frameRate } }
  };
}

/* Захват выбранного источника. В Electron — по id, в браузере — обычный запрос. */
async function grabScreen(sourceId, quality, withAudio) {
  if (sourceId) {
    const c = screenConstraints(sourceId, quality);
    if (withAudio) {
      /* Системный звук: если не выйдет, показываем без него, а не падаем */
      try {
        return await navigator.mediaDevices.getUserMedia({
          ...c,
          audio: { mandatory: { chromeMediaSource: 'desktop' } }
        });
      } catch { /* дальше без звука */ }
    }
    return navigator.mediaDevices.getUserMedia(c);
  }
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('UNSUPPORTED');
  const [h, fps] = String(quality || '720').split('-');
  return navigator.mediaDevices.getDisplayMedia({
    video: { height: { ideal: Number(h) || 720 }, frameRate: { ideal: Number(fps) || 30 } },
    audio: !!withAudio
  });
}

/* ---- Окно выбора источника ---- */
const scrPick = { tab: 'window', sources: [], selected: null, resolve: null };

async function pickScreenSource() {
  const box = $('#scrPick');
  if (!box) return null;

  /* В браузере своего окна выбора нет — его рисует сам Chromium */
  if (!window.kotogram?.screen) {
    return { sourceId: null, quality: $('#scrPickQuality')?.value || '720', audio: false };
  }

  scrPick.selected = null;
  $('#btnScrPickGo').disabled = true;
  box.hidden = false;
  await loadScreenSources();

  return new Promise((resolve) => {
    scrPick.resolve = resolve;
  });
}

function closeScreenPick(result) {
  const box = $('#scrPick');
  if (box) box.hidden = true;
  const done = scrPick.resolve;
  scrPick.resolve = null;
  scrPick.sources = [];
  if (done) done(result || null);
}

async function loadScreenSources() {
  const grid = $('#scrPickGrid');
  if (!grid) return;
  grid.innerHTML = `<div class="scrpick__empty">${svg('i-refresh')}<div>${esc(t('screen.loading'))}</div></div>`;
  try {
    scrPick.sources = await window.kotogram.screen.sources();
  } catch {
    scrPick.sources = [];
  }
  renderScreenSources();
}

function renderScreenSources() {
  const grid = $('#scrPickGrid');
  if (!grid) return;
  const list = scrPick.sources.filter(s => s.kind === scrPick.tab);

  if (!list.length) {
    grid.innerHTML = `<div class="scrpick__empty">${svg('i-screen-off')}
      <div>${esc(t('screen.empty'))}</div></div>`;
    return;
  }

  grid.innerHTML = list.map(src => `
    <div class="scrsrc ${scrPick.selected === src.id ? 'is-active' : ''}" data-src-id="${esc(src.id)}">
      <div class="scrsrc__shot">
        ${src.thumbnail ? `<img src="${esc(src.thumbnail)}" alt="">` : svg(src.kind === 'screen' ? 'i-monitor' : 'i-window')}
      </div>
      <div class="scrsrc__row">
        ${src.icon ? `<img class="scrsrc__ico" src="${esc(src.icon)}" alt="">`
                   : svg(src.kind === 'screen' ? 'i-monitor' : 'i-window', 'icon scrsrc__ico')}
        <div class="scrsrc__name">${esc(src.name)}</div>
      </div>
    </div>`).join('');

  $$('.scrsrc', grid).forEach(el => {
    el.onclick = () => {
      scrPick.selected = el.dataset.srcId;
      $$('.scrsrc', grid).forEach(x => x.classList.toggle('is-active', x === el));
      $('#btnScrPickGo').disabled = false;
    };
    /* Двойной клик — сразу начать показ */
    el.ondblclick = () => {
      scrPick.selected = el.dataset.srcId;
      confirmScreenPick();
    };
  });
}

function confirmScreenPick() {
  if (!scrPick.selected) return;
  closeScreenPick({
    sourceId: scrPick.selected,
    quality: $('#scrPickQuality').value,
    audio: $('#scrPickAudio').checked
  });
}

function bindScreenPick() {
  const box = $('#scrPick');
  if (!box) return;
  $('#btnScrPickClose').onclick = () => closeScreenPick(null);
  $('#btnScrPickGo').onclick = confirmScreenPick;
  box.onclick = (ev) => { if (ev.target === box) closeScreenPick(null); };
  $$('.scrpick__tab', box).forEach(tab => {
    tab.onclick = () => {
      scrPick.tab = tab.dataset.src;
      scrPick.selected = null;
      $('#btnScrPickGo').disabled = true;
      $$('.scrpick__tab', box).forEach(x => x.classList.toggle('is-active', x === tab));
      renderScreenSources();
    };
  });
}

/* ---- Счётчик кадров и задержки ----
   Кадры берём из статистики WebRTC: framesPerSecond у исходящей дорожки,
   задержку — из round-trip time пары кандидатов. */
function startShareMeter(getPc, els) {
  stopShareMeter();
  let prevFrames = 0, prevAt = 0;

  screenShare.meter = setInterval(async () => {
    const pc = typeof getPc === 'function' ? getPc() : getPc;
    if (!pc || pc.connectionState === 'closed') return;
    let fps = 0, rtt = 0, res = '';
    try {
      const stats = await pc.getStats();
      stats.forEach(r => {
        if ((r.type === 'outbound-rtp' || r.type === 'inbound-rtp') && r.kind === 'video') {
          if (typeof r.framesPerSecond === 'number') fps = Math.round(r.framesPerSecond);
          else if (r.framesSent || r.framesDecoded) {
            /* Старые сборки не дают framesPerSecond — считаем сами */
            const f = r.framesSent || r.framesDecoded;
            const at = r.timestamp;
            if (prevAt && at > prevAt) fps = Math.round((f - prevFrames) * 1000 / (at - prevAt));
            prevFrames = f; prevAt = at;
          }
          if (r.frameWidth && r.frameHeight) res = `${r.frameWidth}×${r.frameHeight}`;
        }
        if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime != null) {
          rtt = Math.round(r.currentRoundTripTime * 1000);
        }
        if (r.type === 'remote-inbound-rtp' && !rtt && r.roundTripTime != null) {
          rtt = Math.round(r.roundTripTime * 1000);
        }
      });
    } catch { return; }

    for (const el of [].concat(els)) {
      if (!el || !el.hud) continue;
      if (el.fps) el.fps.textContent = String(fps);
      if (el.ping) el.ping.textContent = String(rtt);
      if (el.res && res) el.res.textContent = res;
      /* Цвет точки: зелёный — норма, жёлтый — заметная задержка, красный — плохо */
      el.hud.classList.toggle('is-warn', rtt >= 120 && rtt < 300);
      el.hud.classList.toggle('is-bad', rtt >= 300);
    }
  }, 1000);
}

function stopShareMeter() {
  clearInterval(screenShare.meter);
  screenShare.meter = null;
}

/* ---- Увеличенный просмотр ---- */
function openScreenView(stream, who, pc, localStream) {
  const box = $('#scrView');
  if (!box || !stream) return;
  const v = $('#scrViewVideo');
  v.srcObject = stream;
  v.play?.().catch(() => {});
  $('#scrViewWho').textContent = who || t('screen.share');
  box.hidden = false;

  /* Свои показатели для большого окна */
  clearInterval(screenShare.view.meter);
  screenShare.view.meter = setInterval(async () => {
    /* Пока в звонке никого нет, статистики WebRTC не существует —
       показываем параметры собственной дорожки, а не нули. */
    if (!pc) {
      const tr = localStream?.getVideoTracks?.()[0];
      const st = tr?.getSettings?.() || {};
      if (st.frameRate) $('#scrViewFps').textContent = String(Math.round(st.frameRate));
      if (st.width && st.height) $('#scrViewRes').textContent = `${st.width}×${st.height}`;
      $('#scrViewPing').textContent = '0';
      return;
    }
    try {
      const stats = await pc.getStats();
      let fps = 0, rtt = 0, res = '';
      stats.forEach(r => {
        if (r.type === 'inbound-rtp' && r.kind === 'video' && typeof r.framesPerSecond === 'number') fps = Math.round(r.framesPerSecond);
        if (r.type === 'outbound-rtp' && r.kind === 'video' && typeof r.framesPerSecond === 'number' && !fps) fps = Math.round(r.framesPerSecond);
        if (r.frameWidth && r.frameHeight) res = `${r.frameWidth}×${r.frameHeight}`;
        if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime != null) rtt = Math.round(r.currentRoundTripTime * 1000);
      });
      $('#scrViewFps').textContent = String(fps);
      $('#scrViewPing').textContent = String(rtt);
      if (res) $('#scrViewRes').textContent = res;
      const hud = $('#scrViewHud');
      hud.classList.toggle('is-warn', rtt >= 120 && rtt < 300);
      hud.classList.toggle('is-bad', rtt >= 300);
    } catch { /* соединение закрылось */ }
  }, 1000);
}

function closeScreenView() {
  const box = $('#scrView');
  if (!box) return;
  box.hidden = true;
  $('#scrViewVideo').srcObject = null;
  clearInterval(screenShare.view.meter);
  screenShare.view.meter = null;
}

/* ---- Личный звонок: включение и выключение показа ---- */
async function toggleScreenShare() {
  const c = state.call;
  if (!c) return;

  if (screenShare.stream && screenShare.mode === 'call') return stopScreenShare();

  const choice = await pickScreenSource();
  if (!choice) return;                      // отменили выбор

  let stream;
  try {
    stream = await grabScreen(choice.sourceId, choice.quality, choice.audio);
  } catch (e) {
    if (e && e.name === 'NotAllowedError') return;   // сам отказался — молчим
    return toast(t('screen.failed'), 'error');
  }

  const track = stream.getVideoTracks()[0];
  if (!track) return toast(t('screen.failed'), 'error');

  /* Подменяем видеодорожку у собеседника: камеру временно снимаем */
  const sender = c.pc.getSenders().find(s => s.track?.kind === 'video')
    || c.pc.getTransceivers().find(x => x.receiver.track?.kind === 'video')?.sender;

  screenShare.camTrack = sender?.track || null;
  screenShare.stream = stream;
  screenShare.track = track;
  screenShare.mode = 'call';

  try {
    if (sender) await sender.replaceTrack(track);
    else c.pc.addTrack(track, stream);
  } catch {
    stream.getTracks().forEach(tr => tr.stop());
    screenShare.stream = null; screenShare.mode = null;
    return toast(t('screen.failed'), 'error');
  }

  /* Пересогласование, иначе собеседник не увидит новую дорожку */
  try {
    const offer = await c.pc.createOffer();
    await c.pc.setLocalDescription(offer);
    state.socket.emit('call:offer', { to: c.peer, sdp: offer, video: true, renegotiate: true });
  } catch { /* соединение уже согласовано */ }

  state.socket.emit('call:screen', { to: c.peer, on: true });

  /* Показ прекратили системной кнопкой браузера или Windows */
  track.onended = () => stopScreenShare();

  attachLocal(stream, true);
  syncShareButtons(true);

  const hud = $('#callScrHud');
  if (hud) hud.hidden = false;
  startShareMeter(() => state.call?.pc, [{ hud, fps: $('#callScrFps'), ping: $('#callScrPing') }]);
  toast(t('screen.started'), 'ok');
}

async function stopScreenShare() {
  const c = state.call;
  const stream = screenShare.stream;
  if (!stream) return;

  screenShare.stream = null;
  screenShare.track = null;
  screenShare.mode = null;
  stopShareMeter();
  closeScreenView();

  const hud = $('#callScrHud');
  if (hud) hud.hidden = true;

  if (c) {
    const sender = c.pc.getSenders().find(s => s.track?.kind === 'video')
      || c.pc.getTransceivers().find(x => x.receiver.track?.kind === 'video')?.sender;
    /* Возвращаем камеру, если она была до показа */
    const back = screenShare.camTrack && screenShare.camTrack.readyState === 'live'
      ? screenShare.camTrack : null;
    try { if (sender) await sender.replaceTrack(back); } catch { /* звонок мог закончиться */ }
    try {
      const offer = await c.pc.createOffer();
      await c.pc.setLocalDescription(offer);
      state.socket.emit('call:offer', { to: c.peer, sdp: offer, video: !!back, renegotiate: true });
    } catch { /* уже закрыт */ }
    state.socket?.emit('call:screen', { to: c.peer, on: false });
    attachLocal(back ? c.stream : c.stream, !!back);
  }

  screenShare.camTrack = null;
  stream.getTracks().forEach(tr => tr.stop());
  syncShareButtons(false);
}

/* Обе кнопки (личный и групповой звонок) держим в одном состоянии */
function syncShareButtons(on) {
  for (const id of ['#btnCallScreen', '#btnGcScreen']) {
    const b = $(id);
    if (!b) continue;
    b.classList.toggle('is-sharing', !!on);
    $('use', b)?.setAttribute('href', on ? '#i-screen-off' : '#i-screen');
    b.title = on ? t('screen.stop') : t('screen.share');
  }
}

/* ---- Групповой звонок ---- */
async function gcToggleScreen() {
  if (!gcall.chatId) return;
  if (screenShare.stream && screenShare.mode === 'gcall') return gcStopScreen();

  const choice = await pickScreenSource();
  if (!choice) return;

  let stream;
  try {
    stream = await grabScreen(choice.sourceId, choice.quality, choice.audio);
  } catch (e) {
    if (e && e.name === 'NotAllowedError') return;
    return toast(t('screen.failed'), 'error');
  }
  const track = stream.getVideoTracks()[0];
  if (!track) return toast(t('screen.failed'), 'error');

  screenShare.stream = stream;
  screenShare.track = track;
  screenShare.mode = 'gcall';
  screenShare.camTrack = gcall.stream?.getVideoTracks()[0] || null;

  /* Меняем дорожку у каждого участника */
  for (const p of gcall.peers.values()) {
    if (!p.pc) continue;
    const sender = p.pc.getSenders().find(s => s.track?.kind === 'video');
    try {
      if (sender) await sender.replaceTrack(track);
      else p.pc.addTrack(track, gcall.stream || stream);
    } catch { /* участник вышел */ }
  }

  /* В своей плитке показываем экран вместо камеры */
  if (screenShare.camTrack) screenShare.camTrack.enabled = false;

  const me = gcall.peers.get(state.me.id);
  if (me) { me.video = true; me.sharing = true; me.screenStream = stream; }
  gcall.sharing = true;

  track.onended = () => gcStopScreen();

  gcRenderGrid();
  syncShareButtons(true);
  state.socket.emit('group-call:media', {
    chatId: gcall.chatId, micOn: gcall.micOn, camOn: gcall.camOn,
    speaking: gcall.speaking, sharing: true
  });

  startShareMeter(() => [...gcall.peers.values()].find(p => p.pc)?.pc || null, []);
  toast(t('screen.started'), 'ok');
}

async function gcStopScreen() {
  const stream = screenShare.stream;
  if (!stream || screenShare.mode !== 'gcall') return;

  screenShare.stream = null;
  screenShare.track = null;
  screenShare.mode = null;
  stopShareMeter();
  closeScreenView();

  const cam = screenShare.camTrack && screenShare.camTrack.readyState === 'live'
    ? screenShare.camTrack : null;
  if (cam) cam.enabled = gcall.camOn;

  for (const p of gcall.peers.values()) {
    if (!p.pc) continue;
    const sender = p.pc.getSenders().find(s => s.track?.kind === 'video');
    try { if (sender) await sender.replaceTrack(cam); } catch { /* вышел */ }
  }

  const track = stream.getVideoTracks()[0];
  try { if (track && gcall.stream) gcall.stream.removeTrack(track); } catch {}
  stream.getTracks().forEach(tr => tr.stop());
  screenShare.camTrack = null;

  const me = gcall.peers.get(state.me.id);
  if (me) { me.sharing = false; me.video = gcall.camOn; me.screenStream = null; }
  gcall.sharing = false;

  gcRenderGrid();
  syncShareButtons(false);
  state.socket?.emit('group-call:media', {
    chatId: gcall.chatId, micOn: gcall.micOn, camOn: gcall.camOn,
    speaking: gcall.speaking, sharing: false
  });
}

/* ------------------------------------------------------------------ */
/*  ЗВУКИ ЗВОНКА: гудки вызова и рингтон                               */
/*                                                                      */
/*  Всё синтезируется через Web Audio — внешних файлов нет, поэтому     */
/*  звук работает и без сети, и в собранном приложении. У звонящего     */
/*  идут длинные гудки ожидания, у того, кому звонят, — рингтон из      */
/*  двух нот. Через RING_TIMEOUT без ответа звонок снимается сам:       */
/*  тишина вместо бесконечного гудка, как в Telegram.                   */
/* ------------------------------------------------------------------ */
const RING_TIMEOUT = 60000;             // минута ожидания ответа

const ring = {
  ctx: null,
  master: null,      // общий регулятор громкости — им же и глушим
  timer: null,       // повтор мелодии
  timeout: null,     // тайм-аут «никто не ответил»
  mode: null         // 'out' — гудки вызова, 'in' — рингтон
};

function ringCtx() {
  if (!ring.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ring.ctx = new AC();
  }
  if (ring.ctx.state === 'suspended') ring.ctx.resume().catch(() => {});
  return ring.ctx;
}

/** Одна нота с мягкими краями: без щелчков на старте и в конце. */
function ringTone(at, freq, dur, vol) {
  const ctx = ring.ctx;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, at);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(vol, at + 0.04);
  gain.gain.setValueAtTime(vol, at + dur - 0.06);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(gain).connect(ring.master);
  osc.start(at);
  osc.stop(at + dur + 0.02);
}

/**
 * Включить звук звонка.
 * @param {'out'|'in'} mode  исходящий вызов или входящий рингтон
 * @param {Function} onTimeout  что сделать, если за минуту никто не ответил
 */
function startRing(mode, onTimeout) {
  stopRing();
  /* Уведомления без звука выключают и рингтон — иначе флаг из трея врёт */
  if (notifyMutedFlag) {
    if (onTimeout) ring.timeout = setTimeout(onTimeout, RING_TIMEOUT);
    ring.mode = mode;
    return;
  }
  const ctx = ringCtx();
  if (!ctx) return;

  ring.mode = mode;
  ring.master = ctx.createGain();
  ring.master.gain.value = mode === 'in' ? 0.16 : 0.10;
  ring.master.connect(ctx.destination);

  /* Исходящий: одиночный длинный гудок раз в 4 секунды.
     Входящий: две ноты подряд, повтор каждые 3 секунды. */
  const period = mode === 'in' ? 3000 : 4000;
  const play = () => {
    if (!ring.ctx || !ring.master) return;
    const t = ring.ctx.currentTime + 0.02;
    if (mode === 'in') {
      ringTone(t, 660, 0.36, 0.16);
      ringTone(t + 0.44, 880, 0.42, 0.16);
    } else {
      ringTone(t, 440, 1.1, 0.10);
    }
  };
  play();
  ring.timer = setInterval(play, period);

  /* Никто не подошёл — снимаем звонок сами */
  if (onTimeout) ring.timeout = setTimeout(onTimeout, RING_TIMEOUT);
}

/** Погасить звук звонка и снять тайм-аут ожидания. */
function stopRing() {
  clearInterval(ring.timer); ring.timer = null;
  clearTimeout(ring.timeout); ring.timeout = null;
  ring.mode = null;
  if (ring.master) {
    /* Плавно уводим громкость в ноль, иначе будет щелчок */
    try {
      const t = ring.ctx.currentTime;
      ring.master.gain.cancelScheduledValues(t);
      ring.master.gain.setValueAtTime(Math.max(ring.master.gain.value, 0.0001), t);
      ring.master.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      const m = ring.master;
      setTimeout(() => { try { m.disconnect(); } catch (_) {} }, 200);
    } catch (_) { try { ring.master.disconnect(); } catch (__) {} }
    ring.master = null;
  }
}

/* --- Исходящий звонок --- */
async function startCall(video = false) {
  const chat = state.activeChat;
  const peer = chat?.peer_id;
  if (!peer) return toast('Звонки доступны в личных чатах', 'error');
  if (state.call) return toast('Звонок уже идёт', 'error');

  let stream;
  try {
    stream = await getMedia(video);
  } catch (err) {
    return toast(err.name === 'NotAllowedError'
      ? 'Доступ к микрофону или камере запрещён'
      : 'Не найдено устройство записи', 'error');
  }

  const { pc } = makePC(peer);
  state.call = { pc, peer, stream, video, incoming: false, micOn: true, camOn: video,
    peerName: chat.peer_name || '', peerSharing: false };
  stream.getTracks().forEach(t => pc.addTrack(t, stream));

  /* Заранее резервируем место под видео — тогда камеру можно включить по ходу */
  if (!video) { try { pc.addTransceiver('video', { direction: 'sendrecv' }); } catch {} }

  openCallUI({
    name: chat.peer_name, avatar: chat.peer_avatar, color: chat.avatar_color,
    stateText: video ? 'видеовызов…' : 'вызов…', incoming: false, video
  });
  attachLocal(stream, video);

  const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
  await pc.setLocalDescription(offer);
  state.socket.emit('call:offer', { to: peer, sdp: offer, video });

  /* Гудки ожидания. Если за минуту не ответили — вешаем трубку сами
     и помечаем звонок пропущенным у обеих сторон. */
  startRing('out', () => {
    if (!state.call || state.call.peer !== peer) return;
    toast(t('call.noAnswer'), 'error');
    hangUp(true, 'missed');
  });
}

/* --- Приём входящего --- */
async function acceptCall() {
  const inc = state.incomingCall;
  if (!inc) return;
  stopRing();                          // трубку сняли — рингтон замолкает
  let stream;
  try {
    stream = await getMedia(inc.video);
  } catch (err) {
    toast('Нет доступа к микрофону или камере', 'error');
    state.socket.emit('call:end', { to: inc.from, video: inc.video, status: 'declined' });
    state.incomingCall = null; closeCallUI();
    return;
  }

  const { pc } = makePC(inc.from);
  state.call = { pc, peer: inc.from, stream, video: inc.video, incoming: true, micOn: true, camOn: inc.video,
    peerName: inc.name || '', peerSharing: false };
  stream.getTracks().forEach(t => pc.addTrack(t, stream));

  await pc.setRemoteDescription(inc.sdp);
  for (const c of inc.pending || []) { try { await pc.addIceCandidate(c); } catch {} }

  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  state.socket.emit('call:answer', { to: inc.from, sdp: answer });

  attachLocal(stream, inc.video);
  const e = callEls();
  e.btnAccept.hidden = true;
  e.btnHangup.title = 'Завершить звонок';
  e.pState.textContent = 'разговор';
  state.incomingCall = null;
}

/* --- Микрофон / камера --- */
function toggleMic() {
  if (!state.call) return;
  state.call.micOn = !state.call.micOn;
  state.call.stream.getAudioTracks().forEach(t => (t.enabled = state.call.micOn));
  const b = $('#btnCallMic');
  b.classList.toggle('is-off', !state.call.micOn);
  b.querySelector('use').setAttribute('href', state.call.micOn ? '#i-mic' : '#i-mic-off');
}

async function toggleCam() {
  if (!state.call) return;
  const c = state.call;
  const track = c.stream.getVideoTracks()[0];

  if (track && track.readyState === 'live') {
    c.camOn = !c.camOn;
    track.enabled = c.camOn;
    attachLocal(c.stream, c.camOn);
  } else {
    /* Камеры ещё не было — включаем и досылаем дорожку собеседнику */
    try {
      const vs = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 } } });
      const vt = vs.getVideoTracks()[0];
      c.stream.addTrack(vt);
      const sender = c.pc.getSenders().find(s => s.track?.kind === 'video')
        || c.pc.getTransceivers().find(t => t.receiver.track?.kind === 'video')?.sender;
      if (sender) await sender.replaceTrack(vt); else c.pc.addTrack(vt, c.stream);
      c.camOn = true; c.video = true;
      attachLocal(c.stream, true);
      /* Пересогласование: собеседник должен узнать о новой дорожке */
      const offer = await c.pc.createOffer();
      await c.pc.setLocalDescription(offer);
      state.socket.emit('call:offer', { to: c.peer, sdp: offer, video: true, renegotiate: true });
    } catch { return toast('Камера недоступна', 'error'); }
  }
  const b = $('#btnCallCam');
  b.classList.toggle('is-off', !c.camOn);
  b.querySelector('use').setAttribute('href', c.camOn ? '#i-video' : '#i-video-off');
}

/* --- Завершение --- */
function hangUp(notify = true, status = null) {
  const c = state.call, inc = state.incomingCall;
  stopRing();                          // любой конец звонка — тишина
  if (notify && (c || inc)) {
    state.socket.emit('call:end', {
      to: c?.peer || inc?.from, video: c?.video || inc?.video,
      status: status || (c ? 'ended' : 'declined')
    });
  }
  c?.pc?.close();
  c?.stream?.getTracks().forEach(t => t.stop());
  state.call = null;
  state.incomingCall = null;
  closeCallUI();
}

/* Обратная совместимость со старым кодом */
const endCall = () => hangUp(true);

/* ------------------------------------------------------------------ */
/*  СОКЕТЫ                                                             */
/* ------------------------------------------------------------------ */
function initSocket() {
  const socket = io({ auth: { token: Session.get() }, transports: ['websocket', 'polling'] });
  state.socket = socket;

  /* Связь появилась — убираем полосу и досылаем накопленное */
  socket.on('connect', () => {
    updateNetBar();
    if (state.activeChat) socket.emit('chat:open', state.activeChat.id);
    flushOutbox();
  });
  socket.on('disconnect', () => {
    /* Незавершённые попытки вернутся в очередь */
    state.outbox.forEach(x => { x.sending = false; });
    updateNetBar();
  });
  socket.io.on('reconnect_attempt', updateNetBar);

  socket.on('message:new', async (m) => {
    if (state.activeChat && m.chat_id === state.activeChat.id) {
      /* Своё сообщение уже нарисовано локально: заменяем черновик, не дублируем */
      if (m.sender_id === state.me?.id) {
        const draft = state.messages.find(x => x.pending && x.body === m.body && x.kind === m.kind);
        if (draft) {
          Object.assign(draft, m, { pending: false, failed: false });
          await renderMessages();
          socket.emit('chat:open', state.activeChat.id);
          loadChats();
          return;
        }
      }
      if (state.messages.some(x => x.id === m.id)) return;
      state.messages.push(m);
      const box = $('#messages');
      if ($('.empty', box)) await renderMessages();
      else {
        const last = state.messages[state.messages.length - 2];
        if (!last || fmtDay(last.created_at) !== fmtDay(m.created_at)) {
          box.insertAdjacentHTML('beforeend', `<div class="day-sep"><span>${fmtDay(m.created_at)}</span></div>`);
        }
        box.insertAdjacentHTML('beforeend', await renderMessage(m));
        bindMessageEvents();
        box.scrollTop = box.scrollHeight;
      }
      socket.emit('chat:open', state.activeChat.id);
      /* Первое сообщение в чате с ботом убирает кнопку СТАРТ */
      syncBotComposer(state.activeChat);
    }
    notifyMessage(m);
    loadChats();
  });

  socket.on('message:deleted', ({ id }) => {
    /* Убираем из DOM сразу — без перезагрузки страницы */
    const el = $(`.msg[data-id="${id}"]`);
    if (el) {
      el.style.transition = 'opacity 160ms ease, transform 160ms ease';
      el.style.opacity = '0';
      el.style.transform = 'scale(.96)';
      setTimeout(() => el.remove(), 160);
    }
    state.messages = state.messages.filter(m => m.id !== id);
    if (state.editing?.id === id) { $('#input').value = ''; clearCompose(); }
    if (state.replyTo?.id === id) clearCompose();
    loadChats();
  });

  socket.on('message:reactions', ({ id, reactions }) => {
    const m = state.messages.find(x => x.id === id);
    if (m) m.reactions_list = reactions;
    redrawReactions(id);
  });

  /* Кто-то поддержал пост котокоинами: обновляем счётчик на монете.
     Свою отметку (mine) сервер в общую рассылку не кладёт — это личная
     сумма, поэтому здесь её не трогаем. */
  socket.on('message:coins', ({ id, summary }) => {
    const m = state.messages.find(x => x.id === id);
    if (!m) return;
    m.coin_react = { ...(m.coin_react || { mine: 0 }), total: summary?.total || 0, count: summary?.count || 0 };
    redrawReactions(id);
  });

  /* Поступление на счёт канала — видит только его владелец */
  socket.on('channel:income', ({ chatId, amount, channel, from }) => {
    toast(t('monet.incomeToast', {
      sum: fmtCoins(amount), name: from?.display_name || '', channel: channel || ''
    }), 'ok');
    if (monet.chatId === chatId) loadMonet(chatId);
  });

  socket.on('message:views', ({ updated }) => {
    for (const u of updated || []) {
      const m = state.messages.find(x => x.id === u.id);
      if (m) m.views = u.views;
      const el = $(`.msg[data-id="${u.id}"] .bubble__views`);
      if (el) el.innerHTML = svg('i-eye', 'icon') + u.views;
    }
  });

  socket.on('chat:deleted', ({ id, type }) => {
    const gone = state.chats.find(x => x.id === id);
    const wasOpen = state.activeChat?.id === id;
    dropChatLocally(id);
    if (gone && wasOpen) {
      toast(type === 'channel' ? 'Канал удалён владельцем' : 'Группа удалена владельцем', 'info');
    }
  });

  socket.on('chat:updated', ({ chat }) => {
    const i = state.chats.findIndex(c => c.id === chat.id);
    /* Роль и счётчик непрочитанного приходят из списка чатов, из patch их брать нельзя */
    if (i >= 0) state.chats[i] = { ...state.chats[i], ...chat, role: state.chats[i].role, unread: state.chats[i].unread };
    if (state.activeChat?.id === chat.id) {
      state.activeChat = { ...state.activeChat, ...chat, role: state.activeChat.role };
      renderChatHeader(state.activeChat);
      /* Цвет оформления мог смениться — перерисовываем публикации */
      if (chat.type === 'channel') renderMessages();
    }
    renderChats();
  });

  socket.on('message:edited', async ({ id, body, iv, encrypted, edited_at }) => {
    const m = state.messages.find(x => x.id === id);
    if (!m) return;
    m.body = body; m.iv = iv; m.encrypted = encrypted; m.edited_at = edited_at;
    const el = $(`.msg[data-id="${id}"]`);
    if (el) {
      el.outerHTML = await renderMessage(m);
      bindMessageEvents();
    }
    loadChats();
  });

  socket.on('poll:update', (poll) => {
    const msg = state.messages.find(m => m.poll?.id === poll.id);
    if (!msg) return;
    msg.poll = poll;
    const el = $(`.msg[data-id="${msg.id}"] .poll`);
    if (el) { el.outerHTML = renderPoll(poll); bindMessageEvents(); }
  });

  socket.on('giveaway:update', ({ giveaway: g }) => {
    const msg = state.messages.find(x => x.giveaway?.id === g?.id);
    if (msg) { msg.giveaway = g; renderMessages(); }
  });

  socket.on('chats:refresh', () => loadChats());

  /* Кто-то удалил аккаунт: он должен исчезнуть у нас отовсюду сразу,
     без перезапуска — из списка чатов, контактов и открытой карточки. */
  socket.on('user:deleted', ({ userId }) => {
    if (!userId) return;
    /* Личная переписка с ним исчезает вместе с аккаунтом */
    const chat = state.chats.find(c => c.peer_id === userId);
    if (chat) dropChatLocally(chat.id);
    if (state.viewUser?.id === userId) closeModal();
    state.keys.delete(userId);
    loadChats();
  });

  /* Наш собственный аккаунт удалён на другом устройстве */
  socket.on('account:deleted', () => {
    Session.clear();
    location.reload();
  });
  socket.on('presence', () => loadChats());
  socket.on('typing', ({ chatId, name, state: on }) => {
    if (state.activeChat?.id !== chatId) return;
    $('#typing').textContent = on ? t('typing.one', { name }) : '';
  });
  socket.on('error:rate', d => toast(d.message, 'error'));
  socket.on('error:app', d => toast(d.message, 'error'));
  socket.on('connect_error', () => toast('Нет связи с сервером', 'error'));

  /* Состав или права изменились — обновляем открытый список */
  socket.on('members:changed', ({ chatId }) => {
    if (membersState.chatId === chatId) refreshMembers();
    if (state.activeChat?.id === chatId) syncMyTimeout(state.activeChat);
  });

  /* Сервер отклонил отправку из-за тайм-аута */
  socket.on('timeout:active', ({ chatId, until }) => {
    if (state.activeChat?.id === chatId) showTimeoutBar(chatId, until);
  });

  /* Владелец забанил: аккаунт вылетает сразу, без перезапуска */
  socket.on('account:banned', (ban) => {
    try { socket.disconnect(); } catch (_) {}
    Session.clear();
    showBannedScreen(ban);
  });

  /* Тайм-аут аккаунта: писать нельзя нигде */
  socket.on('account:silenced', ({ until }) => {
    state.silencedUntil = until || 0;
    updateSilenceBar();
  });

  /* Кому-то выдали или сняли галочку. Перерисовываем ВСЁ, что сейчас открыто,
     без перезагрузки страницы: список чатов, шапку, профиль, участников, своё имя. */
  socket.on('verify:changed', ({ id, kind, verified }) => applyVerify(id, kind, verified));

  /* Подписка Premium изменилась (у меня или у человека в открытых списках). */
  socket.on('premium:changed', ({ id, premium, name_color }) => applyPremium(id, premium, name_color));
  /* Баланс изменился (например, вывод из игры) — обновляем показ */
  /* Нам подарили подарок */
  socket.on('gift:received', (d) => onGiftReceived(d));
  /* Этот сеанс завершили с другого устройства */
  socket.on('session:revoked', () => onSessionRevoked());
  /* Закрепили или открепили сообщение — панель обновляется у всех */
  socket.on('message:pinned', (d) => onMessagePinned(d));
  socket.on('message:unpinned', (d) => onMessageUnpinned(d));
  /* Опыт рейтинга изменился — освежаем значок и открытое окно */
  socket.on('rating:changed', (r) => applyMyRating(r));
  socket.on('coins:changed', ({ coins }) => {
    if (state.me) state.me.coins = coins;
    updateCoinsRow();
    const b = $('#coinsBalance');
    if (b) b.textContent = fmtCoins(coins);
  });

  socket.on('user:updated', ({ userId, verified, kind }) => {
    if (!$('#adminPanel').hidden) {
      if (admin.tab === 'tools') loadAdminUsers();
      if (admin.tab === 'verify') loadVerifyTargets();
    }
    if (verified === undefined) loadChats().catch(() => {});
    else applyVerify(userId, kind, verified);
  });

  bindGroupCall(socket);

  socket.on('call:incoming', async ({ from, name, sdp, video, renegotiate }) => {
    /* Пересогласование текущего звонка (собеседник включил камеру) */
    if (renegotiate && state.call && state.call.peer === from) {
      try {
        await state.call.pc.setRemoteDescription(sdp);
        const answer = await state.call.pc.createAnswer();
        await state.call.pc.setLocalDescription(answer);
        socket.emit('call:answer', { to: from, sdp: answer });
      } catch (e) { console.warn('renegotiate', e); }
      return;
    }

    if (state.call || state.incomingCall) {
      socket.emit('call:end', { to: from, video, status: 'busy' });
      return;
    }

    const chat = state.chats.find(c => c.peer_id === from);
    state.incomingCall = { from, name, sdp, video, pending: [] };
    openCallUI({
      name: name || chat?.peer_name, avatar: chat?.peer_avatar, color: chat?.avatar_color,
      stateText: video ? 'входящий видеозвонок' : 'входящий звонок',
      incoming: true, video
    });
    /* Рингтон. Столько же, сколько звонящий слышит гудки, — минута,
       иначе одна сторона бросит трубку раньше другой. */
    startRing('in', () => {
      if (state.incomingCall?.from !== from) return;
      hangUp(true, 'missed');
    });
  });

  socket.on('call:answered', async ({ sdp }) => {
    if (!state.call) return;
    stopRing();                       // ответили — гудки больше не нужны
    try {
      await state.call.pc.setRemoteDescription(sdp);
      $('#callPosterState').textContent = 'разговор';
    } catch (e) { console.warn('answer', e); }
  });

  socket.on('call:ice', async ({ candidate }) => {
    if (state.call?.pc) {
      try { await state.call.pc.addIceCandidate(candidate); } catch {}
    } else if (state.incomingCall) {
      /* Кандидаты, пришедшие до принятия звонка, копим и применяем позже */
      state.incomingCall.pending.push(candidate);
    }
  });

  /* Собеседник включил или выключил демонстрацию экрана */
  socket.on('call:screen', ({ from, on }) => {
    const c = state.call;
    if (!c || c.peer !== from) return;
    c.peerSharing = !!on;
    const v = $('#remoteVideo');
    v.classList.toggle('is-zoomable', !!on);
    v.title = on ? t('screen.zoom') : '';
    const hud = $('#callScrHud');
    if (on) {
      if (hud) hud.hidden = false;
      startShareMeter(() => state.call?.pc, [{ hud, fps: $('#callScrFps'), ping: $('#callScrPing') }]);
      toast(t('screen.peerStarted'), 'ok');
    } else {
      if (hud) hud.hidden = true;
      if (!screenShare.stream) stopShareMeter();
      closeScreenView();
    }
  });

  socket.on('call:ended', ({ status }) => {
    if (status === 'busy') toast(t('call.busy2'), 'error');
    if (status === 'missed') toast(t('call.noAnswer'), 'error');
    if (status === 'declined' && state.call) toast(t('call.declined'), 'error');
    hangUp(false);
  });
}

/* ------------------------------------------------------------------ */
/*  РАЗДЕЛЫ МЕНЮ                                                       */
/* ------------------------------------------------------------------ */
async function navigate(target) {
  closeDrawer();
  switch (target) {
    case 'profile':      fillProfile(); setProfileMode(false); openModal('modalProfile'); break;
    case 'new-group':    openCreate('group'); break;
    case 'new-channel':  openCreate('channel'); break;
    case 'contacts':     showContacts(); break;
    case 'calls':        showCalls(); break;
    case 'saved':        openChat(state.chats.find(c => c.type === 'saved')); break;
    case 'settings':     fillSettings(); updateCoinsRow(); openModal('modalSettings'); break;
    case 'admin':        await openAdmin(); break;
    case 'night':        toggleTheme(); openDrawer(); break;
    case 'logout':       await logout(); break;
  }
}

function fillProfile() {
  const me = state.me;
  const box = $('#meAvatar');
  const letter = $('#meAvatarLetter');

  if (me.avatar) {
    letter.innerHTML = avatarMediaHtml(me.avatar, me.avatar_frame, me.is_premium);
    box.style.background = 'transparent';
  } else {
    letter.textContent = initials(me.display_name);
    box.style.background = me.avatar_color;
  }
  $('#btnMeAvatarReset').hidden = !me.avatar;

  $('#meName').innerHTML = premiumMark(me.is_premium) + verifyMark(me.verified) + `<span class="${nameColorCls(me)}">${esc(me.display_name)}</span>`;
  /* Значок рейтинга стоит перед @username и виден самому владельцу */
  $('#meUsername').innerHTML = ratingBadgeHtml(me.rating, me.id) + `<span>@${esc(me.username)}</span>`;
  $('#fldName').value = me.display_name;
  /* Юзернейм показываем без @ — символ рисует префикс поля */
  $('#fldUsername').value = me.username;
  $('#fldBio').value = me.bio || '';
  $('#usernameHint').className = 'hint';
  $('#usernameHint').textContent = 'Юзернейм закреплён за аккаунтом и не меняется.';

  /* Режим просмотра */
  $('#viewUsername').textContent = '@' + me.username;
  $('#viewBio').textContent = me.bio || 'Не указано';
  $('#viewBio').style.opacity = me.bio ? '1' : '.55';
  const bd = me.birthday || null;
  $('#viewBirthday').textContent = bd ? fmtBirthday(bd) : 'Не указана';
  $('#viewBirthday').style.opacity = bd ? '1' : '.55';
  fillBirthSelects(bd);
  $('#btnBirthClear').hidden = !bd;
  applyOwnProfileBg();
}

/* «15 марта 1995» — читаемый вид даты */
const MONTHS_RU = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

function fmtBirthday(iso, withYear = true) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return '';
  const day = +m[3], mon = MONTHS_RU[+m[2] - 1];
  return withYear ? `${day} ${mon} ${m[1]}` : `${day} ${mon}`;
}

function ageOf(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return null;
  const now = new Date();
  let age = now.getFullYear() - +m[1];
  const before = (now.getMonth() + 1) < +m[2]
    || ((now.getMonth() + 1) === +m[2] && now.getDate() < +m[3]);
  if (before) age--;
  return age >= 0 && age < 150 ? age : null;
}

/* Склонение: 1 год, 2 года, 5 лет */
function yearsWord(n) {
  const d10 = n % 10, d100 = n % 100;
  if (d10 === 1 && d100 !== 11) return 'год';
  if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return 'года';
  return 'лет';
}

/* Три прокручиваемых списка: день, месяц, год (1900 — текущий) */
function fillBirthSelects(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  const selY = $('#fldBirthYear'), selM = $('#fldBirthMonth'), selD = $('#fldBirthDay');
  const maxYear = new Date().getFullYear();

  if (!selY.options.length) {
    selY.innerHTML = '<option value="">Год</option>' +
      Array.from({ length: maxYear - 1900 + 1 }, (_, i) => maxYear - i)
        .map(y => `<option value="${y}">${y}</option>`).join('');
    selM.innerHTML = '<option value="">Месяц</option>' +
      MONTHS_NOM.map((n, i) => `<option value="${String(i + 1).padStart(2, '0')}">${n}</option>`).join('');
  }
  selY.value = m ? m[1] : '';
  selM.value = m ? m[2] : '';
  refillDays(m ? +m[3] : null);
}

/* Количество дней зависит от месяца и года — февраль високосного длиннее */
function refillDays(keepDay) {
  const selY = $('#fldBirthYear'), selM = $('#fldBirthMonth'), selD = $('#fldBirthDay');
  const y = +selY.value || 2000, mo = +selM.value || 0;
  const days = mo ? new Date(y, mo, 0).getDate() : 31;
  const prev = keepDay ?? (+selD.value || null);
  selD.innerHTML = '<option value="">День</option>' +
    Array.from({ length: days }, (_, i) => i + 1)
      .map(d => `<option value="${String(d).padStart(2, '0')}">${d}</option>`).join('');
  if (prev && prev <= days) selD.value = String(prev).padStart(2, '0');
}

/* Профиль открывается на просмотр; редактирование — по карандашу */
function setProfileMode(editing) {
  $('#profileView').hidden = editing;
  $('#profileEdit').hidden = !editing;
  $('#profileTitle').textContent = editing ? 'Редактирование' : 'Мой профиль';
  $('#btnProfileEdit').hidden = editing;
  $('#meAvatar').style.pointerEvents = editing ? '' : 'none';
  $('#meAvatarHint').hidden = !editing;
  $('#btnMeAvatarReset').hidden = !editing || !state.me?.avatar;
}

/* Проверка картинки на стороне клиента: 10 МБ, без GIF и видео */
const AVATAR_MAX = 10 * 1024 * 1024;
const AVATAR_OK_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

function validatePickedImage(file) {
  if (!file) return 'Файл не выбран.';
  const name = (file.name || '').toLowerCase();
  const isGif = file.type === 'image/gif' || name.endsWith('.gif');
  const isVideo = file.type.startsWith('video/');
  /* Анимированные аватары (GIF/видео) — только для Premium-подписчиков */
  if ((isGif || isVideo) && !state.me?.is_premium) {
    return 'Анимированные аватары доступны только с Kotogram Premium.';
  }
  if (!isGif && !isVideo && !AVATAR_OK_TYPES.includes(file.type)) {
    return 'Подойдёт JPG, PNG, WebP, GIF или видео.';
  }
  if (file.size > AVATAR_MAX) return `Файл ${fmtSize(file.size)} — больше 10 МБ.`;
  return null;
}

/* Сжатие в квадрат 512×512, чтобы не гонять мегабайты по сети */
function fileToAvatarDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('Не удалось прочитать файл.'));
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Это не изображение.'));
      img.onload = () => {
        const S = 512;
        const side = Math.min(img.width, img.height);
        const cv = document.createElement('canvas');
        cv.width = cv.height = S;
        const ctx = cv.getContext('2d');
        ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, S, S);
        resolve(cv.toDataURL('image/jpeg', 0.88));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('Не удалось прочитать файл.'));
    fr.onload = () => resolve(fr.result);
    fr.readAsDataURL(file);
  });
}

/* Статичный первый кадр из картинки (для GIF) — нужен, чтобы аватар
   «замер» на месте, когда подписка Premium закончится. */
function frameFromImage(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(null);
    img.onload = () => {
      const S = 512, side = Math.min(img.width, img.height);
      const cv = document.createElement('canvas');
      cv.width = cv.height = S;
      cv.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, S, S);
      resolve(cv.toDataURL('image/jpeg', 0.85));
    };
    img.src = dataUrl;
  });
}

/* Статичный первый кадр из видео. */
function frameFromVideo(dataUrl) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.onerror = () => resolve(null);
    v.onloadeddata = () => {
      try { v.currentTime = Math.min(0.1, (v.duration || 0.1) / 2); } catch (_) {}
    };
    v.onseeked = () => {
      const S = 512, w = v.videoWidth || 640, h = v.videoHeight || 360;
      const side = Math.min(w, h);
      const cv = document.createElement('canvas');
      cv.width = cv.height = S;
      cv.getContext('2d').drawImage(v, (w - side) / 2, (h - side) / 2, side, side, 0, 0, S, S);
      resolve(cv.toDataURL('image/jpeg', 0.85));
    };
    v.src = dataUrl;
  });
}

/* Анимированный аватар Premium: исходник (GIF/видео) + статичный кадр. */
async function fileToAnimatedAvatar(file) {
  const avatar = await readFileAsDataUrl(file);
  const frame = file.type === 'image/gif' || (file.name || '').toLowerCase().endsWith('.gif')
    ? await frameFromImage(avatar)
    : await frameFromVideo(avatar);
  return { avatar, frame };
}

function fillSettings() {
  const me = state.me;
  $('#selLastSeen').value = me.privacy_last_seen;
  $('#selCalls').value = me.privacy_calls;
  $('#swSearch').classList.toggle('is-on', !!me.privacy_search);
  $('#swThemeSetting').classList.toggle('is-on', document.documentElement.dataset.theme === 'dark');
  refreshPremiumRow();
  refreshBlockedCount();
  renderMsgRowSub();
  refreshContactRequests();
}

async function refreshBlockedCount() {
  try {
    const { users } = await api('/api/blocked');
    state.blocked = users.map(u => u.id);
    const n = users.length;
    $('#blockedCount').textContent = n
      ? `${n} ${plural(n, 'пользователь', 'пользователя', 'пользователей')}`
      : t('blocked.none');
  } catch {}
}

/* ------------------------------------------------------------------ */
/*  КТО МОЖЕТ ПИСАТЬ В ЛИЧКУ + ЗАПРОСЫ КОНТАКТОВ                       */
/* ------------------------------------------------------------------ */
const MSG_MODE_LABEL = {
  everybody: 'msgprivacy.everybody',
  contacts: 'msgprivacy.contacts',
  premium: 'msgprivacy.premium',
  pay: 'msgprivacy.pay'
};

const MSG_PRICE_MIN = 5, MSG_PRICE_MAX = 100000;

function renderMsgRowSub() {
  const mode = state.me?.msg_privacy || 'everybody';
  const el = $('#msgRowSub');
  if (!el) return;
  el.textContent = mode === 'pay'
    ? `${t('msgprivacy.pay')} · ${fmtCoins(state.me?.msg_price || MSG_PRICE_MIN)}`
    : t(MSG_MODE_LABEL[mode] || 'msgprivacy.everybody');
}

async function openMessagesPrivacy() {
  const mode = state.me?.msg_privacy || 'everybody';
  $('#msgPrice').value = state.me?.msg_price || MSG_PRICE_MIN;
  $('#msgPriceRow').hidden = mode !== 'pay';
  $$('#modalMessages .msgpriv__opt').forEach(o =>
    o.classList.toggle('is-active', o.dataset.mode === mode));
  openModal('modalMessages');
}

async function saveMessagesPrivacy() {
  const active = $('#modalMessages .msgpriv__opt.is-active');
  const mode = active?.dataset.mode || 'everybody';
  let price = Number($('#msgPrice').value) || MSG_PRICE_MIN;
  price = Math.max(MSG_PRICE_MIN, Math.min(MSG_PRICE_MAX, Math.round(price)));
  try {
    const body = { msg_privacy: mode };
    if (mode === 'pay') body.msg_price = price;
    const { user } = await api('/api/me', { method: 'PATCH', body });
    state.me = user;
    renderMsgRowSub();
    closeModal();
    toast(t('msgprivacy.saved'), 'ok');
  } catch (e) { toast(e.message || 'Не удалось сохранить', 'error'); }
}

/* Число ожидающих запросов контактов — строка в настройках видна, когда есть */
async function refreshContactRequests() {
  try {
    const { requests } = await api('/api/contact-requests');
    const n = requests.length;
    const row = $('#rowContactRequests');
    if (row) row.hidden = !n;
    const c = $('#contactReqCount');
    if (c) c.textContent = n
      ? `${n} ${plural(n, 'запрос', 'запроса', 'запросов')}`
      : '0';
  } catch {}
}

async function showContactRequests() {
  try {
    const { requests } = await api('/api/contact-requests');
    $('#listTitle').textContent = t('msgprivacy.requests');
    if (!requests.length) {
      $('#listBody').innerHTML = `<div class="list-empty">${svg('i-user-plus')}<div>${t('msgprivacy.reqEmpty')}</div></div>`;
    } else {
      $('#listBody').innerHTML = requests.map(r => `
        <div class="req">
          <div class="avatar avatar--sm" style="background:${r.user.avatar_color}">${avatarInner(r.user)}</div>
          <div class="req__body">
            <div class="req__name">${premiumMark(r.user.premium)}<span>${esc(r.user.display_name)}</span></div>
            <div class="req__sub">@${esc(r.user.username)}${r.preview ? ` · ${esc(r.preview)}` : ''}</div>
          </div>
          <button class="btn btn--tiny btn--primary" data-accept="${esc(r.id)}">${t('msgprivacy.accept')}</button>
          <button class="btn btn--tiny btn--ghost" data-decline="${esc(r.id)}">${t('msgprivacy.decline')}</button>
        </div>`).join('');
      $$('[data-accept]', $('#listBody')).forEach(b => b.onclick = async () => {
        try {
          await api(`/api/contact-requests/${b.dataset.accept}/accept`, { method: 'POST' });
          toast(t('msgprivacy.accepted'), 'ok');
          showContactRequests();
        } catch (e) { toast(e.message, 'error'); }
      });
      $$('[data-decline]', $('#listBody')).forEach(b => b.onclick = async () => {
        try {
          await api(`/api/contact-requests/${b.dataset.decline}/decline`, { method: 'POST' });
          toast(t('msgprivacy.declined'), 'ok');
          showContactRequests();
        } catch (e) { toast(e.message, 'error'); }
      });
    }
    openModal('modalList');
  } catch (e) { toast(e.message || 'Не удалось загрузить', 'error'); }
}

const plural = (n, a, b, c) => {
  const m = n % 100, d = n % 10;
  if (m > 10 && m < 20) return c;
  if (d === 1) return a;
  if (d >= 2 && d <= 4) return b;
  return c;
};

async function saveProfile() {
  const d = $('#fldBirthDay').value, mo = $('#fldBirthMonth').value, y = $('#fldBirthYear').value;
  const filled = [d, mo, y].filter(Boolean).length;
  if (filled && filled < 3) return toast('Укажите день, месяц и год полностью', 'error');
  const birthday = filled === 3 ? `${y}-${mo}-${d}` : null;

  try {
    /* Юзернейм неизменяем — отправляем имя, описание и дату рождения */
    state.me = (await api('/api/me', { method: 'PATCH', body: {
      display_name: $('#fldName').value.trim() || state.me.username,
      bio: $('#fldBio').value.trim(),
      birthday
    } })).user;
    fillProfile(); renderDrawer(); loadChats(); loadBirthdays();
    setProfileMode(false);
    toast('Профиль сохранён', 'ok');
  } catch (e) { toast(e.message, 'error'); }
}

/* ------------------------------------------------------------------ */
/*  ЦВЕТ ПРОФИЛЯ (Premium): фон + фоновое эмодзи                      */
/* ------------------------------------------------------------------ */
const PROFILE_COLORS = {
  silver:  { key: 'silver',  name: 'profile.color.silver',  bg: 'linear-gradient(180deg, #D9DFE7 0%, #8A94A6 100%)' },
  gold:    { key: 'gold',    name: 'profile.color.gold',    bg: 'linear-gradient(180deg, #F8D67E 0%, #C88A1B 100%)' },
  emerald: { key: 'emerald', name: 'profile.color.emerald', bg: 'linear-gradient(180deg, #3FD68F 0%, #0C7A4B 100%)' },
  diamond: { key: 'diamond', name: 'profile.color.diamond', bg: 'linear-gradient(180deg, #BFEFFF 0%, #4FA3D1 100%)' },
  galaxy:  { key: 'galaxy',  name: 'profile.color.galaxy',  bg: 'linear-gradient(135deg, #7B3FE4 0%, #3A1C7E 45%, #12042B 100%)' },
  orange:  { key: 'orange',  name: 'profile.color.orange',  bg: 'linear-gradient(180deg, #FFB15A 0%, #DF610C 100%)' }
};

/* 30 эмодзи «с вещами» — фон профиля */
const PROFILE_EMOJIS = ['🎁','🎈','🎉','🎂','🍰','🎀','🎊','✨','⭐','🌟','💫','🌈','🍀','🌹','🌸','🌺','🍕','🍩','🍪','🍓','🍒','🥨','🍭','🧸','🎮','🎧','📷','🖼️','🚀','🌍'];

/* Эмодзи рисуем на canvas и отдаём data URL — им можно вымостить фон */
/* Узор фона: ровно 5 эмодзи, стоящих ровно (без наклона), как «пятёрка»
   на игральной кости — четыре по углам и одна в центре. Ничего не режется
   по краю благодаря полям, а при тайлинге узор ложится ровной сеткой. */
const emojiScatterCache = new Map();
function emojiPatternUrl(emoji) {
  if (!emoji) return null;
  if (emojiScatterCache.has(emoji)) return emojiScatterCache.get(emoji);
  try {
    const TILE = 300, MARGIN = 60, N = 5;
    const c = document.createElement('canvas');
    c.width = TILE; c.height = TILE;
    const x = c.getContext('2d');
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = '40px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    /* Пять эмодзи, ровно и без поворота */
    const pos = [
      [MARGIN, MARGIN],
      [TILE - MARGIN, MARGIN],
      [MARGIN, TILE - MARGIN],
      [TILE - MARGIN, TILE - MARGIN],
      [TILE / 2, TILE / 2]
    ];
    for (const [px, py] of pos) x.fillText(emoji, px, py);
    const url = c.toDataURL('image/png');
    emojiScatterCache.set(emoji, url);
    return url;
  } catch (_) { return null; }
}

/* Мерцающие блёстки поверх цветного фона */
function mountSparkles(host, prefix) {
  const layer = document.createElement('div');
  layer.className = prefix + '__sparkles';
  for (let i = 0; i < 16; i++) {
    const s = document.createElement('i');
    s.className = prefix + '__sparkle';
    s.style.left = (Math.random() * 100).toFixed(1) + '%';
    s.style.top = (Math.random() * 100).toFixed(1) + '%';
    const sz = 2 + Math.random() * 3;
    s.style.width = s.style.height = sz + 'px';
    s.style.animationDelay = (Math.random() * 2.4).toFixed(2) + 's';
    s.style.animationDuration = (1.8 + Math.random() * 1.8).toFixed(2) + 's';
    layer.appendChild(s);
  }
  host.appendChild(layer);
}

/* Луч-свечение за аватаром: мягкая пульсация + вращающийся блик */
function mountGlow(host, prefix) {
  const g = document.createElement('div');
  g.className = prefix + '__glow';
  host.appendChild(g);
}

/* Наложить (или снять) оформление профиля: градиент, рассеянные эмодзи,
   блёстки и луч за аватаром. */
function applyProfileBg(el, colorKey, emoji) {
  if (!el) return;
  el.classList.remove('profile-hero-bg');
  el.style.background = '';
  el.querySelectorAll('.profile-hero-bg__pattern, .profile-hero-bg__sparkles, .profile-hero-bg__glow')
    .forEach(n => n.remove());

  const col = PROFILE_COLORS[colorKey];
  const url = emojiPatternUrl(emoji);
  if (!col && !url) return;

  el.classList.add('profile-hero-bg');
  if (col) el.style.background = col.bg;
  if (url) {
    const p = document.createElement('div');
    p.className = 'profile-hero-bg__pattern';
    p.style.backgroundImage = `url("${url}")`;
    el.appendChild(p);
  }
  /* Блёстки — только у цветного фона; луч за аватаром — всегда */
  if (col) mountSparkles(el, 'profile-hero-bg');
  mountGlow(el, 'profile-hero-bg');
}

function applyOwnProfileBg() {
  applyProfileBg($('#meProfileHero'), state.me?.profile_color, state.me?.profile_emoji);
}

const pcolor = { color: null, emoji: null };

async function openProfileColor() {
  if (!state.me?.is_premium) {
    return toast(t('profile.colorPremium'), 'error');
  }
  const me = state.me;
  pcolor.color = me.profile_color || null;
  pcolor.emoji = me.profile_emoji || null;

  /* Сетка цветов */
  $('#pcolorSwatches').innerHTML = Object.values(PROFILE_COLORS).map(c => `
    <div class="pcolor__sw${pcolor.color === c.key ? ' is-active' : ''}" data-color="${c.key}" style="background:${c.bg}">
      <div class="pcolor__sw-name">${esc(t(c.name))}</div>
    </div>`).join('');

  /* Сетка эмодзи */
  $('#pcolorEmoji').innerHTML = PROFILE_EMOJIS.map(e => `
    <button class="pcolor__emoji-btn${pcolor.emoji === e ? ' is-active' : ''}" data-emoji="${e}">${e}</button>`).join('');

  /* Аватар в предпросмотре повторяет настоящий */
  const ava = $('#pcolorAva');
  ava.style.background = me.avatar ? 'transparent' : (me.avatar_color || 'var(--accent)');
  ava.innerHTML = me.avatar ? avatarMediaHtml(me.avatar, me.avatar_frame, me.is_premium) : esc(initials(me.display_name));
  $('#pcolorName').textContent = me.display_name;
  $('#pcolorSub').textContent = '@' + me.username;

  renderPcolorPreview();
  openModal('modalProfileColor');

  $$('#pcolorSwatches .pcolor__sw').forEach(el => el.onclick = () => {
    pcolor.color = el.dataset.color;
    $$('#pcolorSwatches .pcolor__sw').forEach(x => x.classList.toggle('is-active', x === el));
    renderPcolorPreview();
  });
  $$('#pcolorEmoji .pcolor__emoji-btn').forEach(el => el.onclick = () => {
    const e = el.dataset.emoji;
    pcolor.emoji = pcolor.emoji === e ? null : e;   // повторный клик снимает
    $$('#pcolorEmoji .pcolor__emoji-btn').forEach(x => x.classList.toggle('is-active', x.dataset.emoji === pcolor.emoji));
    renderPcolorPreview();
  });
}

function renderPcolorPreview() {
  const box = $('#pcolorPreview');
  const col = PROFILE_COLORS[pcolor.color];
  box.style.background = col ? col.bg : 'var(--bg-input)';
  const pat = $('#pcolorPattern');
  const url = emojiPatternUrl(pcolor.emoji);
  pat.style.backgroundImage = url ? `url("${url}")` : 'none';
  /* Блёстки и луч — те же, что на реальном профиле */
  box.querySelectorAll('.pcolor__sparkles, .pcolor__glow').forEach(n => n.remove());
  if (col) mountSparkles(box, 'pcolor');
  mountGlow(box, 'pcolor');
}

async function applyProfileColor() {
  try {
    state.me = (await api('/api/me', { method: 'PATCH', body: {
      profile_color: pcolor.color || '',
      profile_emoji: pcolor.emoji || ''
    } })).user;
    fillProfile();
    applyOwnProfileBg();
    renderDrawer();
    closeModal();
    toast(t('profile.colorSaved'), 'ok');
  } catch (e) { toast(e.message, 'error'); }
}

async function saveSettings() {
  try {
    state.me = (await api('/api/me', { method: 'PATCH', body: {
      privacy_last_seen: $('#selLastSeen').value,
      privacy_calls: $('#selCalls').value,
      privacy_search: $('#swSearch').classList.contains('is-on') ? 1 : 0
    } })).user;
    closeModal(); toast('Настройки сохранены', 'ok');
  } catch (e) { toast(e.message, 'error'); }
}

/* Юзернейм менять нельзя — функция проверки больше не требуется */

async function showContacts() {
  const { users } = await api('/api/contacts');
  $('#listTitle').textContent = 'Контакты';
  $('#listBody').innerHTML = users.length ? users.map(u => `
    <div class="row" data-open-user="${u.id}">
      <div class="avatar avatar--sm" style="background:${u.avatar_color}">${avatarInner(u)}</div>
      <div class="row__body"><div class="row__title">${esc(u.display_name)}</div>
        <div class="row__sub">@${esc(u.username)}${u.online ? ' • в сети' : ''}</div></div>
    </div>`).join('')
    : `<div class="list-empty">${svg('i-contacts')}<div>Контактов пока нет.<br>Найдите человека по @username в поиске и добавьте его.</div></div>`;
  openModal('modalList');
  $$('[data-open-user]').forEach(el => el.onclick = () => openUserProfile(el.dataset.openUser));
}

async function showCalls() {
  const { calls } = await api('/api/calls');
  $('#listTitle').textContent = 'Звонки';
  $('#listBody').innerHTML = calls.length ? calls.map(c => `
    <div class="row">
      <div class="avatar avatar--sm" style="background:${c.peer_color}">${esc(initials(c.peer_name))}</div>
      <div class="row__body"><div class="row__title">${esc(c.peer_name)}</div>
        <div class="row__sub${c.status === 'missed' ? ' is-missed' : ''}">${
          c.status === 'missed' ? (c.outgoing ? 'Без ответа' : 'Пропущенный')
            : (c.outgoing ? 'Исходящий' : 'Входящий')
        }${c.video ? ' видеозвонок' : ''} • ${fmtTime(c.started_at)}</div></div>
      ${svg(c.video ? 'i-video' : 'i-phone', 'icon icon-sm')}
    </div>`).join('')
    : `<div class="list-empty">${svg('i-phone')}<div>Журнал звонков пуст</div></div>`;
  openModal('modalList');
}



/* ------------------------------------------------------------------ */
/*  СОЗДАНИЕ ГРУППЫ / КАНАЛА                                           */
/* ------------------------------------------------------------------ */
let createType = 'group';
let createAvatarData = null;
let createCandidates = [];

function resetCreateAvatar() {
  const icon = createType === 'group' ? 'i-users' : 'i-megaphone';
  $('#createAvatar').innerHTML =
    `<svg class="icon" id="createAvatarIcon"><use href="#${icon}"/></svg>
     <div class="avatar-preview__overlay"><svg class="icon"><use href="#i-camera"/></svg></div>`;
  $('#btnCreateAvatarReset').hidden = true;
}

function renderCreateMembers(filter = '') {
  const q = filter.trim().toLowerCase().replace(/^@/, '');
  const chosen = new Set($$('#createMembers input:checked').map(i => i.value));
  const list = q
    ? createCandidates.filter(u =>
        u.display_name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q))
    : createCandidates;

  if (!createCandidates.length) {
    $('#createMembers').innerHTML =
      `<div class="hint">В контактах пока никого нет. Найдите человека через поиск,
        откройте его профиль и нажмите «Добавить в контакты».</div>`;
    return;
  }
  $('#createMembers').innerHTML = list.length ? list.map(u => `
    <label class="row">
      <input type="checkbox" value="${u.id}" ${chosen.has(u.id) ? 'checked' : ''}>
      <div class="avatar avatar--sm" style="background:${u.avatar_color}">${avatarInner(u)}</div>
      <div class="row__body"><div class="row__title">${esc(u.display_name)}</div>
        <div class="row__sub">@${esc(u.username)}${u.online ? ' • в сети' : ''}</div></div>
    </label>`).join('')
    : `<div class="hint">Никого не найдено по запросу «${esc(filter)}».</div>`;

  $$('#createMembers input').forEach(i => i.onchange = updateMembersCount);
  updateMembersCount();
}

function updateMembersCount() {
  const n = $$('#createMembers input:checked').length;
  const el = $('#createMembersCount');
  if (!el) return;
  /* +1 — вы сами как создатель */
  const limit = myGroupLimit();
  el.textContent = t('chats.selected', { n: n + 1, max: limit });
  el.className = n + 1 > limit ? 'hint hint--error' : 'hint';
}

const GROUP_LIMIT = 50;
/* Лимит группы для создателя: владелец с Premium вмещает +100 участников */
const myGroupLimit = () => (state.me?.is_premium ? GROUP_LIMIT + 100 : GROUP_LIMIT);

async function openCreate(type) {
  createType = type;
  createAvatarData = null;
  $('#createTitle').textContent = type === 'group' ? 'Новая группа' : 'Новый канал';
  $('#createHint').textContent = type === 'group'
    ? (state.me?.is_premium
        ? 'Группа: максимум 150 участников (Premium +100). Добавить можно только людей из контактов.'
        : 'Группа: максимум 50 участников. Добавить можно только людей из контактов.')
    : 'Канал: публикуют только администраторы.';
  $('#createName').value = ''; $('#createAbout').value = ''; $('#createLink').value = '';
  $('#createMemberSearch').value = '';
  resetCreateAvatar();

  const isGroup = type === 'group';
  $('#createMembersLabel').hidden = !isGroup;
  $('#createMemberSearch').hidden = !isGroup;
  $('#createMembersCount').hidden = !isGroup;
  $('#createMembers').hidden = !isGroup;

  if (!isGroup) {
    $('#createMembers').innerHTML = '';
  } else {
    /* Только контакты — чужих людей в группу не добавляем */
    const { users } = await api('/api/contacts').catch(() => ({ users: [] }));
    createCandidates = users || [];
    renderCreateMembers('');
  }
  openModal('modalCreate');
}

async function submitCreate() {
  const title = $('#createName').value.trim();
  const about = $('#createAbout').value.trim();
  const username = $('#createLink').value.trim().replace(/^@/, '') || null;
  const memberIds = $$('#createMembers input:checked').map(i => i.value);
  if (title.length < 2) return toast('Название слишком короткое', 'error');
  if (createType === 'group' && memberIds.length + 1 > myGroupLimit()) {
    return toast(`Максимум ${myGroupLimit()} участников`, 'error');
  }
  try {
    if (createType === 'group') {
      await api('/api/groups', { method: 'POST', body: {
        title, about, username, memberIds, isPublic: !!username, avatar: createAvatarData } });
    } else {
      await api('/api/channels', { method: 'POST', body: {
        title, about, username, isPublic: !!username, avatar: createAvatarData } });
    }
    closeModal(); await loadChats();
    toast(createType === 'group' ? 'Группа создана' : 'Канал создан', 'ok');
  } catch (e) { toast(e.message, 'error'); }
}

/* ------------------------------------------------------------------ */
/*  ОПРОСЫ                                                             */
/* ------------------------------------------------------------------ */
function openPollModal() {
  $('#pollQuestion').value = '';
  $('#pollOptions').innerHTML = '';
  addPollOption(); addPollOption();
  openModal('modalPoll');
}
function addPollOption() {
  const n = $$('#pollOptions .field').length + 1;
  if (n > 10) return toast('Максимум 10 вариантов', 'error');
  $('#pollOptions').insertAdjacentHTML('beforeend',
    `<input class="field" placeholder="Вариант ${n}" maxlength="100">`);
}
async function submitPoll() {
  const question = $('#pollQuestion').value.trim();
  const options = $$('#pollOptions .field').map(i => i.value.trim()).filter(Boolean);
  try {
    await api(`/api/chats/${state.activeChat.id}/polls`, { method: 'POST', body: {
      question, options,
      multiple: $('#swMultiple').classList.contains('is-on'),
      anonymous: $('#swAnon').classList.contains('is-on')
    } });
    closeModal();
  } catch (e) { toast(e.message, 'error'); }
}

/* ------------------------------------------------------------------ */
/*  РОЗЫГРЫШИ В КАНАЛЕ                                                 */
/* ------------------------------------------------------------------ */
const giveaway = { chat: null, prize: 'gift', gifts: [], rush: false };

const GA_UNITS = { minutes: 60, hours: 3600, days: 86400, months: 2592000 };

async function openGiveaway() {
  const chat = chatEdit.chat || state.activeChat;
  if (!chat) return;
  giveaway.chat = chat;
  giveaway.prize = 'gift';
  giveaway.rush = false;

  $('#gaTitle').value = '';
  $('#gaDesc').value = '';
  $('#gaDur').value = '1';
  $('#gaDurUnit').value = 'days';
  $('#gaWinners').value = '1';
  $('#swGaSub').classList.remove('is-on');
  $('#gaSubLinks').hidden = true;
  $('#gaSub1').value = $('#gaSub2').value = $('#gaSub3').value = '';

  $$('#modalGiveaway [data-gaprize]').forEach(b =>
    b.classList.toggle('is-active', b.dataset.gaprize === 'gift'));
  $('#gaGiftBox').hidden = false;
  $('#gaCoinsBox').hidden = true;

  /* Активный розыгрыш — показываем подсказку про срочный запуск */
  try {
    const { active } = await api(`/api/chats/${chat.id}/giveaway`);
    giveaway.rush = !!active;
    $('#gaRushBox').hidden = !active;
  } catch { $('#gaRushBox').hidden = true; }

  await loadGiveawayGifts();
  openModal('modalGiveaway');
}

/* Список подарков, которые есть у владельца — ими оплачивается приз */
async function loadGiveawayGifts() {
  const sel = $('#gaGift');
  try {
    const d = await api('/api/game/gifts');
    giveaway.gifts = d.list || [];
    if (!giveaway.gifts.length) {
      sel.innerHTML = `<option value="">${esc(t('gift.none'))}</option>`;
      sel.disabled = true;
      return;
    }
    sel.disabled = false;
    sel.innerHTML = giveaway.gifts.map(g =>
      `<option value="${esc(g.gift)}">${esc(giftName(g))} (×${g.count})</option>`).join('');
  } catch (e) {
    sel.innerHTML = `<option value="">—</option>`;
    sel.disabled = true;
  }
}

function bindGiveaway() {
  $('#btnGiveaway').onclick = () => { closeModal(); openGiveaway(); };

  $$('#modalGiveaway [data-gaprize]').forEach(b => b.onclick = () => {
    giveaway.prize = b.dataset.gaprize;
    $$('#modalGiveaway [data-gaprize]').forEach(x => x.classList.toggle('is-active', x === b));
    $('#gaGiftBox').hidden = giveaway.prize !== 'gift';
    $('#gaCoinsBox').hidden = giveaway.prize !== 'coins';
  });

  $('#swGaSub').onclick = () => {
    const on = $('#swGaSub').classList.toggle('is-on');
    $('#gaSubLinks').hidden = !on;
  };

  $('#btnGaSubmit').onclick = submitGiveaway;

  /* Обратный отсчёт у активных розыгрышей */
  setInterval(() => {
    $$('[data-gatimer]').forEach(el => {
      el.textContent = gaCountdown(el.dataset.gatime);
    });
  }, 1000);
}

async function submitGiveaway() {
  const chat = giveaway.chat;
  if (!chat) return;

  const title = $('#gaTitle').value.trim();
  const description = $('#gaDesc').value.trim();
  const durVal = Math.max(1, Math.floor(Number($('#gaDur').value) || 1));
  const unit = $('#gaDurUnit').value;
  const endsAt = Math.floor(Date.now() / 1000) + durVal * (GA_UNITS[unit] || 86400);
  const winnersCount = Math.floor(Number($('#gaWinners').value) || 1);

  let body = { title, description, endsAt, winnersCount };
  if (giveaway.prize === 'gift') {
    body.prizeType = 'gift';
    body.giftId = $('#gaGift').value;
    body.giftCount = Math.floor(Number($('#gaGiftCount').value) || 1);
  } else {
    body.prizeType = 'coins';
    body.coinsAmount = Math.floor(Number($('#gaCoins').value) || 100);
  }

  if ($('#swGaSub').classList.contains('is-on')) {
    body.subscribeChannels = [$('#gaSub1').value, $('#gaSub2').value, $('#gaSub3').value]
      .map(s => s.trim()).filter(Boolean);
  }
  if (giveaway.rush) body.rush = true;

  try {
    await api(`/api/chats/${chat.id}/giveaways`, { method: 'POST', body });
    closeModal();
    toast(t('giveaway.created'), 'ok');
  } catch (e) { toast(e.message, 'error'); }
}

/* Карточка розыгрыша в публикации канала */
function renderGiveaway(g, m) {
  if (!g) return '';
  const finished = g.status === 'finished';
  const ended = g.ends_in <= 0 || finished;

  const prizeHtml = g.prize?.type === 'gift'
    ? (g.prize_animated ? `<video src="${esc(g.prize_image)}" autoplay muted loop playsinline></video>` : `<img src="${esc(g.prize_image)}" alt="">`)
    : svg('i-coin', 'icon coin-ico');
  const prizeName = g.prize?.type === 'gift'
    ? `${g.prize.count} × ${esc(g.prize_name)}`
    : `${fmtCoins(g.prize?.amount || 0)} Kotocoin`;
  const each = ` · ${t('giveaway.each')}`;

  const subs = (g.subscribe_channels || []).length
    ? `<div class="giveaway-card__subs">${esc(t('giveaway.subReq'))}: ${g.subscribe_channels.map(esc).join(', ')}</div>` : '';

  let body = '';
  if (finished) {
    const wins = g.winners?.length
      ? g.winners.map(w => `<div class="ga-win">${esc(w.display_name)} <span style="color:var(--text-tertiary)">@${esc(w.username || '')}</span></div>`).join('')
      : `<div class="ga-win">${esc(t('giveaway.noWinners'))}</div>`;
    body = `<div class="giveaway-card__winners">
      <div style="font-weight:700;margin-bottom:6px">${esc(t('giveaway.winnersTitle'))}</div>${wins}</div>`;
  } else {
    const canEnter = !g.is_owner && !g.entered && !ended;
    const btn = g.is_owner
      ? `<button class="btn btn--primary giveaway-card__btn" disabled>${esc(t('giveaway.participants'))}: ${g.participants}</button>`
      : g.entered
        ? `<button class="btn btn--ghost giveaway-card__btn" disabled>${esc(t('giveaway.entered'))} · ${g.participants} ${esc(t('giveaway.participants'))}</button>`
        : ended
          ? `<button class="btn giveaway-card__btn" disabled>${esc(t('giveaway.ended'))}</button>`
          : `<button class="btn btn--primary giveaway-card__btn" data-gaenter="${esc(g.id)}">${esc(t('giveaway.enter'))} · ${g.participants} ${esc(t('giveaway.participants'))}</button>`;
    body = `<div class="giveaway-card__timer">${svg('i-clock', 'icon')}${esc(t('giveaway.endsIn'))}: <span data-gatimer="${esc(g.id)}" data-gatime="${g.ends_at}">${gaCountdown(g.ends_at)}</span></div>
      <div class="giveaway-card__meta">${g.participants} ${esc(t('giveaway.participants'))} · ${g.winners_count} ${esc(t('giveaway.winners'))}</div>
      ${btn}`;
  }

  return `<div class="giveaway-card">
    <div class="giveaway-card__title">${esc(g.title)}</div>
    ${g.description ? `<div class="giveaway-card__desc">${esc(g.description)}</div>` : ''}
    <div class="giveaway-card__prize">
      ${prizeHtml}
      <div><div class="giveaway-card__prize-name">${prizeName}${each}</div></div>
    </div>
    ${subs}${body}
  </div>`;
}

function gaCountdown(endsAt) {
  let s = Math.max(0, Number(endsAt) - Math.floor(Date.now() / 1000));
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const mm = Math.floor(s / 60); s -= mm * 60;
  if (d) return `${d}д ${h}ч`;
  if (h) return `${h}ч ${mm}м`;
  if (mm) return `${mm}м ${s}с`;
  return `${s}с`;
}

function bindGiveawayCardEvents() {
  $$('[data-gaenter]').forEach(el => {
    if (el.dataset.bound) return;
    el.dataset.bound = '1';
    el.onclick = async (ev) => {
      ev.stopPropagation();
      try {
        const { giveaway: g } = await api(`/api/giveaways/${el.dataset.gaenter}/enter`, { method: 'POST' });
        /* Обновим карточку на месте */
        const msg = state.messages.find(x => x.giveaway?.id === g.id);
        if (msg) { msg.giveaway = g; renderMessages(); }
      } catch (e) { toast(e.message, 'error'); }
    };
  });
}

/* ------------------------------------------------------------------ */
/*  ИНФОРМАЦИЯ О ЧАТЕ                                                  */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/*  НАСТРОЙКИ КАНАЛА И ГРУППЫ (владелец)                               */
/* ------------------------------------------------------------------ */
const chatEdit = { chat: null, avatar: undefined, style: 'blue', isPublic: 1, styles: [] };

async function openChatEdit(c) {
  chatEdit.chat = c;
  chatEdit.avatar = undefined;
  chatEdit.style = c.style || 'blue';
  chatEdit.isPublic = c.is_public ? 1 : 0;
  const isCh = c.type === 'channel';

  $('#chatEditTitle').textContent = isCh ? 'Настройки канала' : 'Настройки группы';
  $('#chatEditTypeLabel').textContent = isCh ? 'Тип канала' : 'Тип группы';
  $('#chatEditAbout').placeholder = isCh ? 'О чём канал' : 'О чём группа';
  $('#chatEditName').value = c.title || '';
  $('#chatEditAbout').value = c.about || '';
  $('#chatEditAvatarIcon').innerHTML = `<use href="#${isCh ? 'i-megaphone' : 'i-users'}"/>`;
  /* Оформление и ссылка-приглашение — только для каналов */
  $('#styleSection').hidden = !isCh;
  $('#chatEditLinkBox').hidden = !isCh;
  /* Розыгрыш — только для каналов */
  $('#btnGiveaway').hidden = !isCh;
  $('#btnChatEditSave').textContent = isCh ? 'Применить стиль и сохранить' : 'Сохранить';
  $('#btnChatDeleteText').textContent = isCh ? 'Удалить канал' : 'Удалить группу';

  paintChatEditAvatar(c.avatar, c.avatar_color);
  updateAboutCount();
  applySegment();

  if (!chatEdit.styles.length) {
    try { chatEdit.styles = (await api('/api/styles')).styles || []; } catch { chatEdit.styles = []; }
  }
  renderStyleGrid();
  if (isCh) await refreshChatLink();
  openModal('modalChatEdit');
}

function paintChatEditAvatar(avatar, color) {
  const box = $('#chatEditAvatar');
  const img = $('img', box);
  if (img) img.remove();
  if (avatar) {
    box.insertAdjacentHTML('afterbegin', `<img src="${esc(avatar)}" alt="">`);
    $('#chatEditAvatarIcon').style.display = 'none';
    $('#btnChatEditAvatarReset').hidden = false;
  } else {
    box.style.background = color || 'var(--accent)';
    $('#chatEditAvatarIcon').style.display = '';
    $('#btnChatEditAvatarReset').hidden = true;
  }
}

function updateAboutCount() {
  const n = $('#chatEditAbout').value.length;
  const el = $('#chatEditAboutCount');
  el.textContent = `${n} / 200`;
  el.classList.toggle('is-over', n > 200);
}

/* Публичный канал показывается в поиске, приватный — только по ссылке */
function applySegment() {
  const pub = !!chatEdit.isPublic;
  const isCh = chatEdit.chat?.type === 'channel';
  const word = isCh ? 'Канал' : 'Группа';
  $('#segPublic').classList.toggle('is-active', pub);
  $('#segPrivate').classList.toggle('is-active', !pub);
  /* Это просто статус: ничего вводить не нужно, ссылка есть в любом случае */
  $('#chatEditTypeHint').textContent = pub
    ? `${word} ${isCh ? 'виден' : 'видна'} в поиске — найти можно по названию.`
    : `${word} не ${isCh ? 'виден' : 'видна'} в поиске. Присоединиться можно только по ссылке ниже.`;
}

function renderStyleGrid() {
  const grid = $('#styleGrid');
  grid.innerHTML = chatEdit.styles.map(s => `
    <button class="style-dot ${s.id === chatEdit.style ? 'is-active' : ''}"
      data-style="${esc(s.id)}" style="background:${esc(s.color)}" title="${esc(s.name || s.id)}"></button>`).join('');
  $$('.style-dot', grid).forEach(el => el.onclick = () => {
    chatEdit.style = el.dataset.style;
    renderStyleGrid();
    paintStylePreview();
  });
  paintStylePreview();
}

function paintStylePreview() {
  const s = chatEdit.styles.find(x => x.id === chatEdit.style);
  const name = $('#chatEditName').value.trim() || chatEdit.chat?.title || 'Канал';
  $('#stylePreview').style.setProperty('--ch-color', s ? s.color : 'var(--accent)');
  $('#stylePreviewName').textContent = name.toUpperCase();
  $('#stylePreviewQuoteName').textContent = name;
}

async function refreshChatLink() {
  const c = chatEdit.chat;
  try {
    const r = await api(`/api/chats/${c.id}/invite`);
    $('#chatEditLink').textContent = r.link;
    $('#chatEditLink').dataset.link = r.link;
  } catch {
    $('#chatEditLink').textContent = '—';
  }
}

function bindChatEdit() {
  $('#chatEditAbout').oninput = updateAboutCount;
  $('#chatEditName').oninput = paintStylePreview;
  $('#segPublic').onclick = () => { chatEdit.isPublic = 1; applySegment(); };
  $('#segPrivate').onclick = () => { chatEdit.isPublic = 0; applySegment(); };
  $('#btnChatDelete').onclick = askDeleteChat;

  $('#chatEditAvatar').onclick = () => $('#chatEditAvatarInput').click();
  $('#chatEditAvatarInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const bad = validatePickedImage(file);
    if (bad) return toast(bad, 'error');
    try {
      const dataUrl = await fileToAvatarDataUrl(file);
      chatEdit.avatar = dataUrl;
      paintChatEditAvatar(dataUrl, null);
    } catch (err) { toast(err.message || 'Не удалось обработать изображение', 'error'); }
  };
  $('#btnChatEditAvatarReset').onclick = () => {
    chatEdit.avatar = null;
    paintChatEditAvatar(null, chatEdit.chat?.avatar_color);
  };

  $('#btnCopyChatLink').onclick = async () => {
    const link = $('#chatEditLink').dataset.link;
    if (!link) return;
    try { await navigator.clipboard.writeText(link); toast('Ссылка скопирована', 'ok'); }
    catch { toast('Не удалось скопировать', 'error'); }
  };

  $('#btnChatEditSave').onclick = saveChatEdit;
}


/* Удаление канала или группы: спрашиваем подтверждение, затем сносим */
function askDeleteChat() {
  const c = chatEdit.chat; if (!c) return;
  const isCh = c.type === 'channel';
  confirmDialog({
    title: isCh ? 'Удалить канал?' : 'Удалить группу?',
    text: isCh
      ? `Канал «${c.title}» будет удалён навсегда вместе со всеми публикациями. Он исчезнет у всех подписчиков, а ссылка перестанет работать.`
      : `Группа «${c.title}» будет удалена навсегда вместе со всей перепиской. Она исчезнет у всех участников, а ссылка перестанет работать.`,
    okText: isCh ? 'Удалить канал' : 'Удалить группу',
    danger: true,
    onOk: async () => {
      try {
        await api(`/api/chats/${c.id}`, { method: 'DELETE' });
        dropChatLocally(c.id);
        toast(isCh ? 'Канал удалён' : 'Группа удалена', 'ok');
      } catch (e) { toast(e.message || 'Не удалось удалить', 'error'); }
    }
  });
}

/* Убираем чат из интерфейса, не перезагружая страницу */
function dropChatLocally(id) {
  state.chats = state.chats.filter(x => x.id !== id);
  if (state.activeChat?.id === id) {
    state.activeChat = null;
    state.messages = [];
    $('#chatHeader').hidden = true;
    $('#composer').hidden = true;
    $('#messages').innerHTML = `<div class="empty">${svg('i-cat', 'icon empty__icon')}
      <div class="empty__title">Kotogram</div><div>Выберите чат</div></div>`;
  }
  closeModal();
  renderChats();
}

async function saveChatEdit() {
  const c = chatEdit.chat; if (!c) return;
  const title = $('#chatEditName').value.trim();
  const about = $('#chatEditAbout').value.trim();

  if (title.length < 2) return toast('Название слишком короткое', 'error');
  if (about.length > 200) return toast('Описание длиннее 200 символов', 'error');

  const patch = { title, about, style: chatEdit.style, isPublic: chatEdit.isPublic };
  if (chatEdit.avatar !== undefined) patch.avatar = chatEdit.avatar;

  const btn = $('#btnChatEditSave');
  btn.disabled = true;
  try {
    const r = await api(`/api/chats/${c.id}`, { method: 'PATCH', body: patch });
    Object.assign(c, r.chat);
    await loadChats();
    const local = state.chats.find(x => x.id === c.id);
    if (local && state.activeChat?.id === c.id) openChat(local);
    closeModal();
    toast('Изменения сохранены', 'ok');
  } catch (e) {
    toast(e.message || 'Не удалось сохранить', 'error');
  } finally {
    btn.disabled = false;
  }
}

const leaveLabel = (c) => c.type === 'channel' ? 'Отписаться от канала'
  : c.type === 'group' ? 'Покинуть группу' : 'Покинуть чат';

function openInfo() {
  const c = state.activeChat; if (!c) return;
  /* В личном чате показываем профиль человека */
  if (c.type === 'private' && c.peer_id) return openUserProfile(c.peer_id);
  const name = chatDisplayName(c);
  $('#infoBody').innerHTML = `
    <div class="profile__hero">
      <div class="avatar avatar--lg" style="background:${c.avatar_color}">
        ${chatAvatarInner(c, 'icon-lg')}</div>
      <div class="profile__name">${verifyMark(c.verified)}<span>${esc(name)}</span></div>
      ${c.username && c.type !== 'channel' ? `<div class="profile__username">@${esc(c.username)}</div>` : ''}
    </div>
    ${c.about ? `<div class="row"><div class="row__body"><div class="row__sub">${esc(c.about)}</div></div></div>` : ''}
    ${c.type === 'channel' || c.type === 'group'
      ? `<button class="copy-link" id="rowChatLink">${svg('i-link')}
          <div class="copy-link__body">
            <div class="copy-link__title">Ссылка ${c.type === 'channel' ? 'на канал' : 'на группу'}</div>
            <div class="copy-link__value" id="rowChatLinkValue">загружаем…</div>
          </div>${svg('i-copy')}</button>` : ''}
    <div class="row" id="rowMembers">${svg('i-users')}<div class="row__body">
      <div class="row__title">${esc(t('members.title'))}</div>
      <div class="row__sub">${c.members_count}${c.type === 'group' ? ' из ' + (c.member_limit || 50) : ''}</div></div>
      ${['group', 'channel'].includes(c.type) ? svg('i-chevron', 'icon icon-sm') : ''}</div>
    <div class="row" id="rowMute">${svg(c.muted ? 'i-bell-off' : 'i-bell')}<div class="row__body">
        <div class="row__title">Уведомления</div>
        <div class="row__sub" id="muteState">${c.muted ? 'Выключены' : 'Включены'}</div></div>
      <div class="switch ${c.muted ? '' : 'is-on'}"></div></div>
    ${c.role === 'owner' && c.type === 'channel'
      ? `<button class="btn btn--block" id="btnMonet">${svg('i-chart')} ${esc(t('monet.title'))}</button>` : ''}
    ${c.role === 'owner' && (c.type === 'channel' || c.type === 'group')
      ? `<button class="btn btn--block" id="btnChatEdit">${svg('i-settings')} Настройки ${c.type === 'channel' ? 'канала' : 'группы'}</button>` : ''}
    ${c.role === 'owner' && (c.type === 'channel' || c.type === 'group')
      ? `<button class="btn btn--danger-soft btn--block" id="btnInfoDelete">${svg('i-trash')} Удалить ${c.type === 'channel' ? 'канал' : 'группу'}</button>`
      : c.type !== 'saved'
        ? `<button class="btn btn--danger btn--block" id="btnLeave">${leaveLabel(c)}</button>` : ''}`;
  openModal('modalInfo');

  const membersRow = $('#rowMembers');
  if (membersRow) {
    /* Список участников есть только у групп. В канале подписчик видит
       лишь число подписчиков, но не сам список людей. */
    if (c.type === 'group') membersRow.onclick = () => openMembers(c);
    else membersRow.hidden = c.type !== 'group';
  }

  /* Монетизация: строка появляется только у владельца канала.
     Права всё равно проверяет сервер — скрытая кнопка не защита. */
  const mon = $('#btnMonet');
  if (mon) mon.onclick = () => openMonet(c.id);

  const edit = $('#btnChatEdit');
  if (edit) edit.onclick = () => openChatEdit(c);

  const del = $('#btnInfoDelete');
  if (del) del.onclick = () => { chatEdit.chat = c; askDeleteChat(); };

  /* Ссылка чата: показываем и копируем по нажатию */
  const linkRow = $('#rowChatLink');
  if (linkRow) {
    let link = '';
    api(`/api/chats/${c.id}/invite`)
      .then(r => { link = r.link; $('#rowChatLinkValue').textContent = r.link; })
      .catch(() => { $('#rowChatLinkValue').textContent = 'недоступна'; });
    linkRow.onclick = async () => {
      if (!link) return;
      try { await navigator.clipboard.writeText(link); toast('Ссылка скопирована', 'ok'); }
      catch { toast('Не удалось скопировать', 'error'); }
    };
  }

  /* Уведомления: переключаем сразу, при ошибке возвращаем как было */
  $('#rowMute').onclick = async (e) => {
    const row = e.currentTarget;
    const sw = $('.switch', row);
    const wasOn = sw.classList.contains('is-on');
    const muted = wasOn;
    paintMuteRow(row, muted);
    try {
      await api(`/api/chats/${c.id}/mute`, { method: 'POST', body: { muted } });
      c.muted = muted ? 1 : 0;
      const inList = state.chats.find(x => x.id === c.id);
      if (inList) inList.muted = c.muted;
      if (state.activeChat?.id === c.id) state.activeChat.muted = c.muted;
      renderChats();
      toast(muted ? 'Уведомления выключены' : 'Уведомления включены', 'ok');
    } catch (err) {
      paintMuteRow(row, !muted);
      toast(err.message || 'Не удалось изменить', 'error');
    }
  };

  const leave = $('#btnLeave');
  if (leave) leave.onclick = () => confirmDialog({
    title: leaveLabel(c) + '?',
    text: c.type === 'channel'
      ? `Вы перестанете получать публикации канала «${c.title}».`
      : `Вы покинете «${c.title}» и перестанете получать сообщения.`,
    okText: c.type === 'channel' ? 'Отписаться' : 'Покинуть',
    danger: true,
    onOk: async () => {
      try {
        await api(`/api/chats/${c.id}/leave`, { method: 'POST' });
        dropChatLocally(c.id);
        toast(c.type === 'channel' ? 'Вы отписались' : 'Вы вышли', 'ok');
      } catch (err) { toast(err.message || 'Не удалось выйти', 'error'); }
    }
  });
}

/* Отрисовка строки уведомлений: иконка, подпись и тумблер разом */
function paintMuteRow(row, muted) {
  $('.switch', row).classList.toggle('is-on', !muted);
  const label = $('#muteState', row) || $('#muteState');
  if (label) label.textContent = muted ? 'Выключены' : 'Включены';
  const icon = $('svg.icon', row);
  if (icon) icon.innerHTML = `<use href="#${muted ? 'i-bell-off' : 'i-bell'}"/>`;
}

/* ------------------------------------------------------------------ */
/*  СОСТОЯНИЕ СЕТИ                                                     */
/* ------------------------------------------------------------------ */
/* Полоса появляется, только если связь пропала по-настоящему и уже
   на несколько секунд: короткие переподключения пользователя не касаются. */
const NET_GRACE = 4000;
let netDownSince = 0;

function updateNetBar() {
  const bar = $('#netBar');
  if (!bar) return;

  /* Пока сокета нет (идёт вход) — молчим */
  const connected = !state.socket || state.socket.connected;
  if (connected) {
    netDownSince = 0;
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }

  if (!netDownSince) netDownSince = Date.now();
  if (Date.now() - netDownSince < NET_GRACE) return;

  /* Флагу браузера доверяем только для формулировки, не для факта обрыва */
  const looksOffline = navigator.onLine === false;
  bar.hidden = false;
  bar.className = looksOffline ? 'net-bar' : 'net-bar net-bar--reconnect';
  bar.innerHTML = looksOffline
    ? svg('i-wifi-off', 'icon') +
      `<span>${esc(t('net.offline'))}</span>`
    : `<span class="spinner"></span><span>${esc(t('net.reconnect'))}</span>`;
}

/* Связь вернулась — досылаем всё, что ждало в очереди */
function bindNetwork() {
  window.addEventListener('online', () => { updateNetBar(); flushOutbox(); });
  window.addEventListener('offline', updateNetBar);
  setInterval(() => { updateNetBar(); flushOutbox(); }, 3000);
  updateNetBar();
}

/* ------------------------------------------------------------------ */
/*  ЗВУК И КАМЕРА                                                      */
/*  Выбор микрофона, динамиков и камеры для звонков.                   */
/* ------------------------------------------------------------------ */
const MEDIA_STORE = 'kg_devices';
const media = {
  mic: null, cam: null, speaker: null    /* выбранные deviceId */
};

/* Сохранённый выбор переживает перезапуск */
function loadDevicePrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(MEDIA_STORE) || '{}');
    media.mic = saved.mic || null;
    media.cam = saved.cam || null;
    media.speaker = saved.speaker || null;
  } catch (_) {}
}
function saveDevicePrefs() {
  try {
    localStorage.setItem(MEDIA_STORE, JSON.stringify({
      mic: media.mic, cam: media.cam, speaker: media.speaker
    }));
  } catch (_) {}
}

const mediaSupported = () => !!(navigator.mediaDevices?.getUserMedia && navigator.mediaDevices?.enumerateDevices);

function showMediaError(key) {
  const el = $('#mediaError');
  if (!el) return;
  el.textContent = t(key);
  el.hidden = false;
}
function hideMediaError() { const el = $('#mediaError'); if (el) el.hidden = true; }

/* Ошибки устройств переводим в понятный текст */
function mediaErrorKey(e) {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'media.denied';
  if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'NotReadableError') return 'media.notFound';
  return 'media.notFound';
}

/* Список устройств. Названия видны только после выданного разрешения,
   поэтому сначала коротко просим доступ и сразу отпускаем поток. */
async function fillDeviceLists() {
  if (!mediaSupported()) { showMediaError('media.unsupported'); return; }
  try {
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
    if (probe) probe.getTracks().forEach(tr => tr.stop());

    const devices = await navigator.mediaDevices.enumerateDevices();
    const fill = (sel, kind, chosen) => {
      const box = $(sel);
      if (!box) return;
      const list = devices.filter(d => d.kind === kind);
      if (!list.length) {
        box.innerHTML = `<option value="">${esc(t('media.noDevices'))}</option>`;
        box.disabled = true;
        return;
      }
      box.disabled = false;
      box.innerHTML = list.map((d, i) => {
        const label = d.label || `${t('media.default')} ${i + 1}`;
        return `<option value="${esc(d.deviceId)}">${esc(label)}</option>`;
      }).join('');
      if (chosen && list.some(d => d.deviceId === chosen)) box.value = chosen;
    };
    fill('#selMic', 'audioinput', media.mic);
    fill('#selSpeaker', 'audiooutput', media.speaker);
    fill('#selCam', 'videoinput', media.cam);
    hideMediaError();
  } catch (e) {
    showMediaError(mediaErrorKey(e));
  }
}

async function openMediaModal() {
  openModal('modalMedia');
  hideMediaError();
  await fillDeviceLists();
}

function bindMedia() {
  loadDevicePrefs();
  $('#rowMedia').onclick = openMediaModal;

  $('#selMic').onchange = (e) => { media.mic = e.target.value || null; saveDevicePrefs(); };
  $('#selCam').onchange = (e) => { media.cam = e.target.value || null; saveDevicePrefs(); };
  $('#selSpeaker').onchange = (e) => { media.speaker = e.target.value || null; saveDevicePrefs(); };

  /* Проверка устройств */
  $('#btnMicTest').onclick = toggleMicTest;
  $('#btnSpeakerTest').onclick = toggleSpeakerTest;
  $('#btnCamTest').onclick = toggleCamTest;

  /* Устройство могли подключить или отключить при открытом окне */
  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    if (isOpen('#modalMedia')) fillDeviceLists();
  });
}

/* ------------------------------------------------------------------ */
/*  ПРОВЕРКА УСТРОЙСТВ (микрофон / динамики / камера)                  */
/* ------------------------------------------------------------------ */
let micTestStream = null, micTestRAF = null;
let speakerTestCtx = null, speakerTestTimer = null;
let camTestStream = null;

/* Общий сброс всех тестов — зовётся и при закрытии окна настроек */
function stopAllMediaTests() {
  if (micTestStream) { micTestStream.getTracks().forEach(tr => tr.stop()); micTestStream = null; }
  if (micTestRAF) { cancelAnimationFrame(micTestRAF); micTestRAF = null; }
  const mt = $('#micTest'); if (mt) mt.hidden = true;
  const mb = $('#btnMicTest'); if (mb) { mb.textContent = t('media.check'); mb.classList.remove('is-active'); }

  if (speakerTestCtx) { try { speakerTestCtx.close(); } catch (_) {} speakerTestCtx = null; }
  if (speakerTestTimer) { clearTimeout(speakerTestTimer); speakerTestTimer = null; }
  const sb = $('#btnSpeakerTest'); if (sb) sb.classList.remove('is-active');

  if (camTestStream) { camTestStream.getTracks().forEach(tr => tr.stop()); camTestStream = null; }
  const cv = $('#camPreview'); if (cv) cv.srcObject = null;
  const ct = $('#camTest'); if (ct) ct.hidden = true;
  const cb = $('#btnCamTest'); if (cb) { cb.textContent = t('media.check'); cb.classList.remove('is-active'); }
}

/* Проверка микрофона: живая шкала уровня, чтобы понять, слышно ли вас */
async function toggleMicTest() {
  const btn = $('#btnMicTest');
  if (micTestStream) { stopAllMediaTests(); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: media.mic ? { deviceId: { exact: media.mic } } : true
    });
    micTestStream = stream;
    $('#micTest').hidden = false;
    btn.textContent = t('media.stop');
    btn.classList.add('is-active');

    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);

    const fill = $('#micMeter'), status = $('#micStatus');
    status.textContent = t('media.speakNow');
    status.className = 'media-test__status';

    const loop = () => {
      if (!micTestStream) return;          /* тест остановлен */
      analyser.getByteTimeDomainData(buf);
      /* RMS громкости: отклонение отсчётов от середины 128 */
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const d = (buf[i] - 128) / 128; sum += d * d; }
      const rms = Math.sqrt(sum / buf.length);
      const pct = Math.min(100, Math.round(rms * 100 * 4));
      fill.style.width = pct + '%';
      if (rms < 0.03) {
        fill.style.background = 'var(--danger)';
        status.textContent = t('media.micQuiet');
        status.className = 'media-test__status is-quiet';
      } else if (rms > 0.55) {
        fill.style.background = 'var(--danger)';
        status.textContent = t('media.micLoud');
        status.className = 'media-test__status is-loud';
      } else {
        fill.style.background = 'var(--success)';
        status.textContent = t('media.micGood');
        status.className = 'media-test__status is-good';
      }
      micTestRAF = requestAnimationFrame(loop);
    };
    loop();
  } catch (e) { showMediaError(mediaErrorKey(e)); }
}

/* Проверка динамиков: короткий приятный сигнал через выбранный выход */
async function toggleSpeakerTest() {
  const btn = $('#btnSpeakerTest');
  if (speakerTestCtx) { stopAllMediaTests(); return; }
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') await ctx.resume();
    speakerTestCtx = ctx;
    /* Если браузер умеет — ведём сигнал на выбранный динамик */
    if (typeof ctx.setSinkId === 'function' && media.speaker) {
      try { await ctx.setSinkId(media.speaker); } catch (_) {}
    }
    btn.classList.add('is-active');
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((f, i) => {
      const start = now + i * 0.18;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine'; osc.frequency.value = f;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.35, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(start); osc.stop(start + 0.55);
    });
    speakerTestTimer = setTimeout(() => { btn.classList.remove('is-active'); speakerTestCtx = null; }, 1100);
  } catch (e) { showMediaError(mediaErrorKey(e)); }
}

/* Проверка камеры: живой предпросмотр с выбранного устройства */
async function toggleCamTest() {
  const btn = $('#btnCamTest');
  if (camTestStream) { stopAllMediaTests(); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: media.cam ? { deviceId: { exact: media.cam } } : true
    });
    camTestStream = stream;
    const vid = $('#camPreview');
    vid.srcObject = stream;
    $('#camTest').hidden = false;
    btn.textContent = t('media.stop');
    btn.classList.add('is-active');
  } catch (e) { showMediaError(mediaErrorKey(e)); }
}

/* ------------------------------------------------------------------ */
/*  УЧАСТНИКИ ГРУППЫ: РОЛИ, ИСКЛЮЧЕНИЕ, ТАЙМ-АУТЫ                     */
/*  Владелец может всё, администратор — только тайм-ауты.             */
/* ------------------------------------------------------------------ */
const ROLE_TAG = { owner: 'members.owner', admin: 'members.admin' };
const TIMEOUT_LABELS = { 60: 'time.min1', 300: 'time.min5', 600: 'time.min10', 3600: 'time.hour1' };

const membersState = { chatId: null, myRole: null, list: [], tick: null, limit: null };

/* «5 минут», «1 час» — для системных сообщений и меню */
function timeoutLabel(seconds) {
  const key = TIMEOUT_LABELS[Number(seconds)];
  return key ? t(key) : `${Math.round(Number(seconds) / 60)} ${t('gcall.min')}`;
}

/* Остаток тайм-аута в виде М:СС */
function leftLabel(untilTs) {
  const left = Math.max(0, untilTs - Math.floor(Date.now() / 1000));
  return fmtDur(left);
}

const roleTag = (role) => ROLE_TAG[role]
  ? `<span class="tag tag--${role}">${esc(t(ROLE_TAG[role]))}</span>` : '';

/* Что actor вправе сделать с target */
function permissions(myRole, target, myId) {
  const isMe = target.id === myId;
  const targetRank = target.role === 'owner' ? 3 : target.role === 'admin' ? 2 : 1;
  const myRank = myRole === 'owner' ? 3 : myRole === 'admin' ? 2 : 1;
  return {
    /* Только владелец назначает администраторов и исключает */
    canPromote: myRole === 'owner' && !isMe && target.role === 'member',
    canDemote: myRole === 'owner' && !isMe && target.role === 'admin',
    canKick: myRole === 'owner' && !isMe && target.role !== 'owner',
    /* Тайм-аут — владелец и администратор, но только тем, кто ниже */
    canMute: myRank >= 2 && !isMe && targetRank < myRank && !target.muted_until,
    canUnmute: myRank >= 2 && !isMe && targetRank < myRank && !!target.muted_until
  };
}

function memberSub(m) {
  if (m.muted_until) {
    return `<div class="member__sub is-muted">${esc(t('members.muted', { time: leftLabel(m.muted_until) }))}</div>`;
  }
  const online = m.online ? 'is-online' : '';
  const text = m.online ? t('members.online') : t('members.offline');
  return `<div class="member__sub ${online}">${esc(text)}</div>`;
}

async function openMembers(chat) {
  let data;
  try { data = await api(`/api/chats/${chat.id}/members`); }
  catch (e) { return toast(e.message, 'error'); }

  membersState.chatId = chat.id;
  membersState.myRole = data.myRole;
  membersState.list = data.members;
  membersState.limit = data.limit || null;
  openModal('modalMembers');
  renderMembers();
  /* Пока окно открыто, обратный отсчёт тайм-аутов идёт вживую */
  startMembersTick();
}

function renderMembers() {
  const body = $('#membersBody');
  if (!body) return;
  const myId = state.me.id;
  const chat = state.chats.find(c => c.id === membersState.chatId) || state.activeChat;

  $('#membersCount').textContent = t('members.count', {
    n: membersState.list.length, max: chat?.type === 'group' ? (membersState.limit || 50) : membersState.list.length
  });

  body.innerHTML = membersState.list.map(m => {
    const p = permissions(membersState.myRole, m, myId);
    const actionable = p.canPromote || p.canDemote || p.canKick || p.canMute || p.canUnmute;
    const you = m.id === myId ? ` <span class="member__sub">(${esc(t('members.you'))})</span>` : '';
    return `<div class="member ${actionable ? 'member--actionable' : ''}" data-member="${esc(m.id)}">
      <div class="avatar" style="background:${esc(m.avatar_color || '#3390EC')}">${avatarInner(m)}</div>
      <div class="member__body">
        <div class="member__row">
          ${premiumMark(m.premium)}${verifyMark(m.verified)}<span class="member__name${nameColorCls(m)}">${esc(m.display_name)}</span>${roleTag(m.role)}${you}
        </div>
        ${memberSub(m)}
      </div>
      ${actionable ? `<span class="member__more">${svg('i-settings', 'icon icon-sm')}</span>` : ''}
    </div>`;
  }).join('');

  $$('.member--actionable', body).forEach(el => {
    el.onclick = (ev) => {
      /* Без этого клик всплывает до document, где обработчик «клик мимо меню»
         закрывает контекстное меню в том же событии, что его открыло. */
      ev.stopPropagation();
      const m = membersState.list.find(x => x.id === el.dataset.member);
      if (m) showMemberMenu(ev, m);
    };
  });
}

function showMemberMenu(ev, m) {
  ev.preventDefault();
  const p = permissions(membersState.myRole, m, state.me.id);
  const items = [];

  if (p.canMute) items.push({ act: 'mute', icon: 'i-mic-off', label: t('members.timeout'), run: () => askTimeout(m) });
  if (p.canUnmute) items.push({ act: 'unmute', icon: 'i-mic', label: t('members.unmute'), run: () => memberAction(m.id, 'unmute') });
  if (p.canPromote) items.push({ act: 'promote', icon: 'i-user-plus', label: t('members.promote'), run: () => memberAction(m.id, 'role', { role: 'admin' }) });
  if (p.canDemote) items.push({ act: 'demote', icon: 'i-user-minus', label: t('members.demote'), run: () => memberAction(m.id, 'role', { role: 'member' }) });
  if (p.canKick) {
    items.push({ sep: true });
    items.push({
      act: 'kick', icon: 'i-block', label: t('members.kick'), danger: true,
      run: () => confirmDialog({
        title: t('members.kick'),
        text: t('members.kickConfirm', { name: m.display_name }),
        okText: t('members.kick'), danger: true,
        onOk: () => memberAction(m.id, 'kick'),
        onCancel: backToMembers
      })
    });
  }
  if (!items.length) return;
  openCtxMenu(ev.clientX, ev.clientY, items);
}

/* Выбор срока: 1, 5, 10 минут или час */
function askTimeout(m) {
  $('#timeoutTitle').textContent = t('members.timeoutTitle', { name: m.display_name });
  $('#timeoutOptions').innerHTML = [60, 300, 600, 3600].map(s =>
    `<button class="row row--btn" data-secs="${s}">
       ${svg('i-clock')}<div class="row__body"><div class="row__title">${esc(timeoutLabel(s))}</div></div>
     </button>`).join('');
  openModal('modalTimeout');
  $$('#modalTimeout [data-close]').forEach(b => { b.onclick = backToMembers; });
  $$('#timeoutOptions [data-secs]').forEach(b => {
    b.onclick = () => memberAction(m.id, 'mute', { seconds: Number(b.dataset.secs) });
  });
}

async function memberAction(userId, action, body = {}) {
  try {
    await api(`/api/chats/${membersState.chatId}/members/${userId}/${action}`,
      { method: 'POST', body });
    await refreshMembers();
    /* Диалог срока или подтверждения перекрыл список: возвращаем его,
       иначе после действия пользователь остаётся на пустом месте. */
    backToMembers();
  } catch (e) {
    toast(e.error === 'FORBIDDEN' ? t('members.noRights') : e.message, 'error');
  }
}

/* Вернуть окно участников поверх и снова запустить отсчёт тайм-аутов */
function backToMembers() {
  if (!membersState.chatId) return;
  openModal('modalMembers');
  renderMembers();
  startMembersTick();
}

function startMembersTick() {
  clearInterval(membersState.tick);
  membersState.tick = setInterval(() => {
    if (!isOpen('#modalMembers')) { clearInterval(membersState.tick); return; }
    if (membersState.list.some(m => m.muted_until)) renderMembers();
  }, 1000);
}

async function refreshMembers() {
  if (!membersState.chatId) return;
  try {
    const data = await api(`/api/chats/${membersState.chatId}/members`);
    membersState.myRole = data.myRole;
    membersState.list = data.members;
    if (isOpen('#modalMembers')) renderMembers();
  } catch { /* чат мог закрыться */ }
}

/* ---- Полоса тайм-аута над полем ввода ---- */
const myTimeout = { chatId: null, until: 0, tick: null };

function showTimeoutBar(chatId, until) {
  myTimeout.chatId = chatId;
  myTimeout.until = until;
  clearInterval(myTimeout.tick);
  const paint = () => {
    const bar = $('#timeoutBar');
    if (!bar) return;
    const active = state.activeChat?.id === myTimeout.chatId
      && myTimeout.until > Math.floor(Date.now() / 1000);
    bar.hidden = !active;
    $('#composer').hidden = active || $('#composer').dataset.readonly === '1';
    if (active) {
      $('#timeoutBarText').textContent = t('timeout.banner', { time: leftLabel(myTimeout.until) });
    } else {
      clearInterval(myTimeout.tick);
      myTimeout.tick = null;
      if (myTimeout.chatId && state.activeChat?.id === myTimeout.chatId) {
        myTimeout.until = 0;
        renderChatHeader(state.activeChat);
      }
    }
  };
  paint();
  myTimeout.tick = setInterval(paint, 1000);
}

function hideTimeoutBar() {
  clearInterval(myTimeout.tick);
  myTimeout.tick = null;
  myTimeout.until = 0;
  const bar = $('#timeoutBar');
  if (bar) bar.hidden = true;
}

/* Своё ограничение в открытом чате: спрашиваем сервер при входе в группу */
async function syncMyTimeout(chat) {
  hideTimeoutBar();
  if (!chat || !['group', 'channel'].includes(chat.type)) return;
  try {
    const data = await api(`/api/chats/${chat.id}/members`);
    const me = data.members.find(m => m.id === state.me.id);
    if (me?.muted_until) showTimeoutBar(chat.id, me.muted_until);
  } catch { /* нет доступа — полоса не нужна */ }
}

/* Системное сообщение о модерации: собираем фразу на языке читателя */
function systemMessageText(m) {
  let d = {};
  try { d = JSON.parse(m.body || '{}'); } catch { return ''; }
  /* Имя того, к кому применили действие, всегда оставляем как есть:
     подстановка «Вы» дала бы «Вы исключён». «Вы» уместно только для
     того, КТО действие совершил — он в конце фразы. */
  const by = d.by === state.me?.id ? t('gcall.you') : (d.byName || '');
  const user = d.userName || '';
  /* Подарок: фраза строится отдельно — в ней участвует юзернейм дарителя
     и (если есть) письмо с пожеланием. */
  if (d.event === 'gift') {
    const who = d.byUsername ? '@' + d.byUsername : (d.byName || '');
    const base = t('sys.gift', { by: who, gift: d.giftName || '' });
    return d.note ? base + ' — «' + d.note + '»' : base;
  }
  const map = {
    kick: 'sys.kick', mute: 'sys.mute', unmute: 'sys.unmute',
    promote: 'sys.promote', demote: 'sys.demote'
  };
  const key = map[d.event];
  if (!key) return '';
  return t(key, { by, user, time: d.seconds ? timeoutLabel(d.seconds) : '' });
}

function renderSystemMessage(m) {
  const text = systemMessageText(m);
  if (!text) return '';
  return `<div class="day-sep" data-id="${esc(m.id)}"><span>${esc(text)}</span></div>`;
}

/* ------------------------------------------------------------------ */
/*  ГРУППОВЫЕ ЗВОНКИ                                                   */
/*  Каждый участник соединён с каждым напрямую (mesh): на 4-8 человек  */
/*  этого достаточно и не нужен серверный микшер.                      */
/* ------------------------------------------------------------------ */
const GC_SPEAK_ON = 12;    /* порог начала речи */
const GC_SPEAK_OFF = 7;    /* порог тишины: ниже — обводка гаснет */

const gcall = {
  chatId: null, video: false, stream: null, peers: new Map(),
  micOn: true, camOn: false, sharing: false, timer: null, startedAt: 0,
  ctx: null, analyser: null, data: null, raf: null, speaking: false, silence: 0
};
/* Идущие звонки по чатам: нужно, чтобы плашка приглашения знала, жив ли звонок */
const gcRooms = new Map();

const gcEls = () => ({
  overlay: $('#gcallOverlay'), grid: $('#gcallGrid'),
  name: $('#gcallChatName'), timer: $('#gcallTimer'),
  mic: $('#btnGcMic'), cam: $('#btnGcCam')
});

/* --- Плитка участника --- */
function gcTile(p) {
  const mine = p.userId === state.me.id;
  const color = p.color || '#3390EC';
  return `<div class="gtile ${p.video ? 'has-video' : ''} ${p.sharing ? 'is-screen is-zoomable' : ''}" data-uid="${esc(p.userId)}"
       style="background:linear-gradient(160deg, ${esc(color)}22, #16202b)">
    ${p.sharing ? `<div class="gtile__badge">${svg('i-screen', 'icon')}<span>${esc(t('screen.badge'))}</span></div>` : ''}
    <video class="gtile__video" autoplay playsinline ${mine ? 'muted' : ''}></video>
    <div class="gtile__avatar" style="background:${esc(color)}">${avatarInner({ avatar: p.avatar, name: p.name })}</div>
    <div class="gtile__name">
      <span class="gtile__mute" hidden>${svg('i-mic-off', 'icon')}</span>
      <span>${esc(mine ? t('gcall.you') : (p.name || '—'))}</span>
    </div>
  </div>`;
}

function gcRenderGrid() {
  const e = gcEls();
  if (!e.grid) return;
  const list = [...gcall.peers.values()];
  e.grid.dataset.count = String(list.length);
  e.grid.innerHTML = list.map(gcTile).join('');
  /* Потоки переживают перерисовку: заново отдаём их в новые <video> */
  list.forEach(p => gcAttachStream(p.userId));
  gcUpdateHeader();
}

function gcAttachStream(userId) {
  const p = gcall.peers.get(userId);
  const tile = $(`.gtile[data-uid="${esc(String(userId))}"]`);
  if (!p || !tile) return;
  const v = $('.gtile__video', tile);
  /* Своя плитка во время показа отдаёт экран, а не камеру */
  const stream = p.userId === state.me.id
    ? (p.screenStream || gcall.stream)
    : p.stream;
  const hasVideo = !!stream && stream.getVideoTracks().some(tr => tr.enabled && tr.readyState === 'live');
  tile.classList.toggle('has-video', hasVideo);
  if (v && stream && v.srcObject !== stream) { v.srcObject = stream; v.play?.().catch(() => {}); }
  $('.gtile__mute', tile).hidden = p.micOn !== false;
  tile.classList.toggle('is-speaking', !!p.speaking);
}

function gcUpdateHeader() {
  const e = gcEls();
  if (e.name) e.name.textContent = state.chats.find(c => c.id === gcall.chatId)?.title
    || state.activeChat?.title || t('gcall.title');
}

function gcSetSpeaking(userId, on) {
  const p = gcall.peers.get(userId);
  if (!p || p.speaking === on) return;
  p.speaking = on;
  const tile = $(`.gtile[data-uid="${esc(String(userId))}"]`);
  if (tile) tile.classList.toggle('is-speaking', on);
}

/* --- Слежение за собственным голосом: обводка и рассылка остальным --- */
function gcWatchVoice() {
  if (!gcall.stream || !window.AudioContext) return;
  try {
    gcall.ctx = new AudioContext();
    const src = gcall.ctx.createMediaStreamSource(gcall.stream);
    gcall.analyser = gcall.ctx.createAnalyser();
    gcall.analyser.fftSize = 1024;
    src.connect(gcall.analyser);
    gcall.data = new Uint8Array(gcall.analyser.fftSize);
  } catch { return; }

  const loop = () => {
    if (!gcall.analyser) return;
    gcall.analyser.getByteTimeDomainData(gcall.data);
    let sum = 0;
    for (const v of gcall.data) { const d = (v - 128) / 128; sum += d * d; }
    const level = Math.sqrt(sum / gcall.data.length) * 240;

    const loud = gcall.micOn && level > GC_SPEAK_ON;
    if (loud) { gcall.silence = 0; if (!gcall.speaking) gcMyState(true); }
    else if (gcall.speaking && (!gcall.micOn || level < GC_SPEAK_OFF)) {
      /* Небольшая задержка, иначе обводка мигает в паузах между словами */
      gcall.silence++;
      if (gcall.silence > 12) gcMyState(false);
    }
    gcall.raf = requestAnimationFrame(loop);
  };
  loop();
}

function gcMyState(speaking) {
  gcall.speaking = speaking;
  gcall.silence = 0;
  gcSetSpeaking(state.me.id, speaking);
  state.socket?.emit('group-call:media', {
    chatId: gcall.chatId, micOn: gcall.micOn, camOn: gcall.camOn, speaking
  });
}

function gcStopVoice() {
  if (gcall.raf) cancelAnimationFrame(gcall.raf);
  gcall.raf = null; gcall.analyser = null; gcall.data = null;
  gcall.ctx?.close?.().catch(() => {});
  gcall.ctx = null; gcall.speaking = false; gcall.silence = 0;
}

/* --- Соединение с одним участником --- */
function gcPeer(peer, initiator) {
  let p = gcall.peers.get(peer.userId);
  if (p && p.pc) return p;

  const pc = new RTCPeerConnection(RTC_CFG);
  const stream = new MediaStream();
  p = Object.assign(p || {}, peer, { pc, stream, micOn: peer.micOn !== false });
  gcall.peers.set(peer.userId, p);

  gcall.stream?.getTracks().forEach(tr => pc.addTrack(tr, gcall.stream));

  pc.ontrack = (ev) => {
    ev.streams[0]?.getTracks().forEach(tr => {
      if (!stream.getTracks().some(x => x.id === tr.id)) stream.addTrack(tr);
    });
    gcAttachStream(peer.userId);
  };
  pc.onicecandidate = (ev) => {
    if (ev.candidate) state.socket.emit('group-call:signal', {
      chatId: gcall.chatId, to: peer.userId, kind: 'ice', data: ev.candidate
    });
  };
  pc.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(pc.connectionState)) gcDropPeer(peer.userId);
  };

  if (initiator) {
    pc.onnegotiationneeded = async () => {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        state.socket.emit('group-call:signal', {
          chatId: gcall.chatId, to: peer.userId, kind: 'offer', data: offer
        });
      } catch { /* участник уже вышел */ }
    };
  }
  return p;
}

function gcDropPeer(userId) {
  const p = gcall.peers.get(userId);
  if (!p) return;
  try { p.pc?.close(); } catch {}
  gcall.peers.delete(userId);
  gcRenderGrid();
}

/* --- Вход в звонок --- */
async function gcJoin(chatId, video = false) {
  if (gcall.chatId === chatId) return toast(t('gcall.alreadyIn'), 'error');
  if (gcall.chatId) await gcLeave(false);
  if (state.call) return toast(t('call.busy'), 'error');

  let stream;
  try {
    stream = await getMedia(video);
  } catch (err) {
    return toast(err.name === 'NotAllowedError'
      ? t('media.denied') : t('media.notFound'), 'error');
  }

  const ack = await new Promise(res =>
    state.socket.emit('group-call:join', { chatId, video }, res));
  if (!ack?.ok) {
    stream.getTracks().forEach(tr => tr.stop());
    return toast(ack?.error === 'NO_CALL' ? t('gcall.gone') : t('common.error'), 'error');
  }

  gcall.chatId = chatId;
  gcall.video = video;
  gcall.stream = stream;
  gcall.micOn = true;
  gcall.camOn = video;
  gcall.peers.clear();
  gcall.startedAt = ack.call?.startedAt || Math.floor(Date.now() / 1000);

  /* Своя плитка идёт первой */
  gcall.peers.set(state.me.id, {
    userId: state.me.id, name: state.me.display_name, avatar: state.me.avatar,
    color: state.me.avatar_color, video, micOn: true, speaking: false, pc: null, stream
  });
  /* Мы вошли последними — значит offer рассылаем мы */
  (ack.peers || []).forEach(peer => gcPeer(peer, true));

  gcOpenUI();
  gcRenderGrid();
  gcWatchVoice();
}

function gcOpenUI() {
  const e = gcEls();
  e.overlay.hidden = false;
  gcUpdateHeader();
  clearInterval(gcall.timer);
  const tick = () => {
    const s = Math.max(0, Math.floor(Date.now() / 1000) - gcall.startedAt);
    e.timer.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  tick();
  gcall.timer = setInterval(tick, 1000);
  gcSyncButtons();
}

function gcSyncButtons() {
  const e = gcEls();
  e.mic?.classList.toggle('is-off', !gcall.micOn);
  $('use', e.mic)?.setAttribute('href', gcall.micOn ? '#i-mic' : '#i-mic-off');
  e.cam?.classList.toggle('is-off', !gcall.camOn);
  syncShareButtons(screenShare.mode === 'gcall' && !!screenShare.stream);
}

async function gcLeave(notify = true) {
  const chatId = gcall.chatId;
  if (!chatId) return;
  if (notify) state.socket?.emit('group-call:leave', { chatId });

  /* Показ экрана завершаем вместе со звонком */
  if (screenShare.mode === 'gcall' && screenShare.stream) {
    screenShare.stream.getTracks().forEach(tr => tr.stop());
    screenShare.stream = null; screenShare.track = null;
    screenShare.mode = null; screenShare.camTrack = null;
  }
  stopShareMeter();
  closeScreenView();
  closeScreenPick(null);
  syncShareButtons(false);
  gcall.sharing = false;

  gcStopVoice();
  clearInterval(gcall.timer); gcall.timer = null;
  gcall.peers.forEach(p => { try { p.pc?.close(); } catch {} });
  gcall.peers.clear();
  gcall.stream?.getTracks().forEach(tr => tr.stop());
  gcall.stream = null;
  gcall.chatId = null;

  const e = gcEls();
  if (e.overlay) e.overlay.hidden = true;
  if (e.grid) e.grid.innerHTML = '';
}

/* --- Начать звонок в группе --- */
async function gcStart(video = false) {
  const chat = state.activeChat;
  if (!chat || !['group', 'channel'].includes(chat.type)) return;
  const live = gcRooms.get(chat.id);
  if (live) return gcJoin(chat.id, video);   /* звонок уже идёт — просто заходим */

  const ack = await new Promise(res =>
    state.socket.emit('group-call:start', { chatId: chat.id, video }, res));
  if (!ack?.ok) return toast(t('common.error'), 'error');
  gcRooms.set(chat.id, ack.call);
  await gcJoin(chat.id, video);
}

/* --- Кнопки микрофона и камеры --- */
function gcToggleMic() {
  if (!gcall.stream) return;
  gcall.micOn = !gcall.micOn;
  gcall.stream.getAudioTracks().forEach(tr => (tr.enabled = gcall.micOn));
  if (!gcall.micOn && gcall.speaking) gcMyState(false);
  else state.socket.emit('group-call:media', {
    chatId: gcall.chatId, micOn: gcall.micOn, camOn: gcall.camOn, speaking: false
  });
  const me = gcall.peers.get(state.me.id);
  if (me) me.micOn = gcall.micOn;
  gcAttachStream(state.me.id);
  gcSyncButtons();
}

async function gcToggleCam() {
  if (!gcall.stream) return;
  const tracks = gcall.stream.getVideoTracks();
  if (tracks.length) {
    gcall.camOn = !gcall.camOn;
    tracks.forEach(tr => (tr.enabled = gcall.camOn));
  } else {
    /* Камеру включают уже в звонке: добавляем дорожку всем собеседникам */
    try {
      const cam = await getMedia(true);
      const track = cam.getVideoTracks()[0];
      if (!track) return;
      gcall.stream.addTrack(track);
      cam.getAudioTracks().forEach(tr => tr.stop());
      gcall.peers.forEach(p => p.pc && p.pc.addTrack(track, gcall.stream));
      gcall.camOn = true;
    } catch { return toast(t('media.notFound'), 'error'); }
  }
  const me = gcall.peers.get(state.me.id);
  if (me) me.video = gcall.camOn;
  gcAttachStream(state.me.id);
  gcSyncButtons();
  state.socket.emit('group-call:media', {
    chatId: gcall.chatId, micOn: gcall.micOn, camOn: gcall.camOn, speaking: gcall.speaking
  });
}

/* --- События сервера --- */
function bindGroupCall(socket) {
  socket.on('group-call:state', (call) => {
    if (!call) { gcRooms.forEach((v, k) => { if (!v) gcRooms.delete(k); }); return; }
    gcRooms.set(call.chatId, call);
    renderCallCards();
  });

  socket.on('group-call:peer-joined', ({ chatId, peer }) => {
    if (chatId !== gcall.chatId || peer.userId === state.me.id) return;
    /* Offer пришлёт он сам — мы только готовим плитку */
    if (!gcall.peers.has(peer.userId)) {
      gcall.peers.set(peer.userId, { ...peer, micOn: true, speaking: false, pc: null, stream: null });
      gcRenderGrid();
    }
  });

  socket.on('group-call:peer-left', ({ chatId, userId }) => {
    if (chatId !== gcall.chatId) return;
    gcDropPeer(userId);
  });

  socket.on('group-call:signal', async ({ chatId, from, kind, data }) => {
    if (chatId !== gcall.chatId) return;
    let p = gcall.peers.get(from);
    try {
      if (kind === 'offer') {
        if (!p || !p.pc) p = gcPeer(p || { userId: from, name: '', avatar: null, color: null }, false);
        await p.pc.setRemoteDescription(new RTCSessionDescription(data));
        const answer = await p.pc.createAnswer();
        await p.pc.setLocalDescription(answer);
        socket.emit('group-call:signal', { chatId, to: from, kind: 'answer', data: answer });
        gcRenderGrid();
      } else if (kind === 'answer' && p?.pc) {
        await p.pc.setRemoteDescription(new RTCSessionDescription(data));
      } else if (kind === 'ice' && p?.pc?.remoteDescription) {
        await p.pc.addIceCandidate(new RTCIceCandidate(data));
      }
    } catch { /* рассинхрон сигналов не должен рвать весь звонок */ }
  });

  socket.on('group-call:media', ({ chatId, userId, micOn, speaking, camOn, sharing }) => {
    if (chatId !== gcall.chatId) return;
    const p = gcall.peers.get(userId);
    if (!p) return;
    p.micOn = micOn !== false;
    p.video = !!camOn || !!sharing;
    /* Плитка с демонстрацией получает зелёную рамку и открывается по клику */
    const was = !!p.sharing;
    p.sharing = !!sharing;
    if (was !== p.sharing) {
      gcRenderGrid();
      if (p.sharing) toast(t('screen.peerStarted'), 'ok');
      else if (!$('#scrView').hidden) closeScreenView();
    }
    gcAttachStream(userId);
    gcSetSpeaking(userId, !!speaking);
  });

  /* Приглашение превратилось в итог: перерисовываем это же сообщение */
  socket.on('call:updated', async (m) => {
    const i = state.messages.findIndex(x => x.id === m.id);
    if (i >= 0) state.messages[i] = m;
    const el = $(`.msg[data-id="${esc(String(m.id))}"]`);
    if (el) {
      el.outerHTML = renderCallMessage(m);
      bindMessageEvents();
    }
    loadChats();
  });

  socket.on('group-call:finished', ({ chatId, duration }) => {
    gcRooms.delete(chatId);
    renderCallCards();
    if (chatId === gcall.chatId) {
      gcLeave(false);
      toast(t('gcall.lasted', { time: fmtDur(duration || 0) }));
    }
  });
}

/* Плашки приглашения перерисовываются, когда звонок начался или кончился */
function renderCallCards() {
  $$('.callmsg[data-call-chat]').forEach(card => {
    if (card.dataset.event === 'finished') return;
    const live = gcRooms.has(card.dataset.callChat);
    const btn = $('.callmsg__join', card);
    if (btn) btn.hidden = !live;
    const sub = $('.callmsg__sub', card);
    if (sub && !live) sub.textContent = t('gcall.ended');
  });
}

/* ------------------------------------------------------------------ */
/*  ЯЗЫК ИНТЕРФЕЙСА                                                    */
/* ------------------------------------------------------------------ */

/* Список языков в настройках. Смена мгновенная, без перезагрузки окна. */
function renderLanguageList() {
  const box = $('#langList');
  if (!box) return;
  const cur = I18N.get();
  box.innerHTML = I18N.list().map(l => `
    <div class="lang-item ${l.code === cur ? 'is-active' : ''}" data-lang="${l.code}">
      <div class="lang-item__body">
        <div class="lang-item__name">${esc(l.name)}</div>
        <div class="lang-item__sub">${esc(l.english)}</div>
      </div>
      ${svg('i-check', 'icon lang-item__check')}
    </div>`).join('');

  box.querySelectorAll('.lang-item').forEach(el => {
    el.onclick = () => {
      const code = el.getAttribute('data-lang');
      if (code === I18N.get()) return closeModal();
      I18N.set(code);              /* перерисует всю статическую разметку */
      refreshDynamicUI();          /* и всё, что нарисовано скриптом */
      renderLanguageList();
      toast(t('lang.changed'));
      closeModal();
    };
  });
}

function currentLanguageName() {
  const l = I18N.list().find(x => x.code === I18N.get());
  return l ? l.name : 'Русский';
}

/* Перерисовка всего, что генерируется динамически: язык меняется на лету */
/* Строка версии в боковом меню: собирается из двух переведённых кусков */
function renderDrawerVersion() {
  const el = $('#drawerVersion');
  if (!el || !state.appVersion) return;
  el.textContent = `${t('update.version', { v: state.appVersion })} – ${t('menu.about')}`;
}

function refreshDynamicUI() {
  const sub = $('#languageRowSub'); if (sub) sub.textContent = currentLanguageName();
  renderDrawerVersion();
  try { renderDrawer(); } catch (_) {}
  try { if (state.viewUser) bindUserProfile(); } catch (_) {}
  try { renderChats(); } catch (_) {}
  try { if (state.activeChat) { renderChatHeader(state.activeChat); renderMessages(); } } catch (_) {}
  try { updateNetBar(); } catch (_) {}
  try { renderUpdate(); } catch (_) {}
  try { renderPasswordRow(); } catch (_) {}
  try { if (isOpen('#modalMedia')) fillDeviceLists(); } catch (_) {}
  try { if (isOpen('#modalPassword')) validatePwdForm(); } catch (_) {}
}

/* ------------------------------------------------------------------ */
/*  СМЕНА ПАРОЛЯ                                                       */
/* ------------------------------------------------------------------ */
const pwdState = { info: null, timer: null };

/* Настоящий пароль не показываем никогда — только маску */
function renderPasswordRow() {
  const mask = $('#pwdMask'); if (mask) mask.textContent = '*********';
  const btn = $('#btnOpenPassword');
  if (!btn) return;
  const left = pwdCooldownLeft();
  btn.textContent = left > 0 ? t('pwd.cooldown', { time: fmtCooldown(left) }) : t('pwd.change');
  btn.disabled = left > 0;
}

/* Остаток кулдауна считаем от метки времени, чтобы он тикал локально */
function pwdCooldownLeft() {
  const until = pwdState.info?.cooldownUntilMs;
  if (!until) return 0;
  return Math.max(0, Math.ceil((until - Date.now()) / 1000));
}

function fmtCooldown(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h} ${t('common.hours')} ${String(m).padStart(2, '0')} ${t('common.minutes')}`;
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function loadPasswordInfo() {
  try {
    const info = await api('/api/me/password');
    pwdState.info = {
      ...info,
      cooldownUntilMs: info.cooldownLeft ? Date.now() + info.cooldownLeft * 1000 : 0
    };
  } catch (_) { pwdState.info = null; }
  renderPasswordRow();
  startPwdTicker();
}

/* Пока кулдаун идёт — обновляем счётчик раз в секунду */
function startPwdTicker() {
  clearInterval(pwdState.timer);
  if (pwdCooldownLeft() <= 0) return;
  pwdState.timer = setInterval(() => {
    const left = pwdCooldownLeft();
    renderPasswordRow();
    const lock = $('#pwdLock');
    if (lock && !lock.hidden) {
      $('#pwdLockTitle').textContent = t('pwd.cooldown', { time: fmtCooldown(left) });
    }
    if (left <= 0) { clearInterval(pwdState.timer); openPasswordModal(true); }
  }, 1000);
}

async function openPasswordModal(silent = false) {
  if (!silent) openModal('modalPassword');
  ['#pwdCurrent', '#pwdNew', '#pwdRepeat'].forEach(s => { const el = $(s); if (el) el.value = ''; });
  hidePwdError();
  await loadPasswordInfo();

  const left = pwdCooldownLeft();
  const lock = $('#pwdLock');
  if (lock) {
    lock.hidden = left <= 0;
    if (left > 0) $('#pwdLockTitle').textContent = t('pwd.cooldown', { time: fmtCooldown(left) });
  }
  /* На кулдауне поля недоступны — менять всё равно нельзя */
  ['#pwdCurrent', '#pwdNew', '#pwdRepeat'].forEach(s => { const el = $(s); if (el) el.disabled = left > 0; });
  validatePwdForm();
}

function showPwdError(msg) { const e = $('#pwdError'); if (e) { e.textContent = msg; e.hidden = false; } }
function hidePwdError() { const e = $('#pwdError'); if (e) e.hidden = true; }

/* Живая проверка правил: 8 цифр, спецсимвол, без пробелов, совпадение */
function validatePwdForm() {
  const cur = $('#pwdCurrent')?.value || '';
  const nw = $('#pwdNew')?.value || '';
  const rp = $('#pwdRepeat')?.value || '';

  const digits = (nw.match(/\d/g) || []).length;
  const special = (nw.match(/[^A-Za-z0-9]/g) || []).length >= 1;
  const noSpace = nw.length > 0 && !/\s/.test(nw);
  const match = nw.length > 0 && nw === rp;

  const mark = (sel, okFlag, text) => {
    const el = $(sel); if (!el) return;
    el.classList.toggle('is-ok', !!okFlag);
    if (text) el.querySelector('span').textContent = text;
  };
  mark('#ruleDigits', digits >= 8, t('pwd.ruleDigits', { n: digits }));
  mark('#ruleSpecial', special);
  mark('#ruleNoSpace', noSpace);
  mark('#ruleMatch', match);

  const btn = $('#btnDoChangePassword');
  if (btn) {
    const left = pwdCooldownLeft();
    btn.disabled = left > 0 || !(cur.length > 0 && digits >= 8 && special && noSpace && match && nw.length >= 9);
    btn.textContent = left > 0 ? t('pwd.cooldown', { time: fmtCooldown(left) }) : t('pwd.change');
  }
}

async function submitPasswordChange() {
  const btn = $('#btnDoChangePassword');
  const oldPassword = $('#pwdCurrent').value;
  const newPassword = $('#pwdNew').value;
  const repeatPassword = $('#pwdRepeat').value;
  hidePwdError();

  if (newPassword !== repeatPassword) return showPwdError(t('pwd.mismatch'));

  btn.disabled = true;
  try {
    const info = await api('/api/me/password', {
      method: 'POST', body: { oldPassword, newPassword, repeatPassword }
    });
    pwdState.info = {
      ...info,
      cooldownUntilMs: info.cooldownLeft ? Date.now() + info.cooldownLeft * 1000 : 0
    };
    toast(t('pwd.changed'));
    closeModal();
    renderPasswordRow();
    startPwdTicker();
  } catch (e) {
    /* Коды сервера переводим на язык интерфейса */
    const map = {
      BAD_CREDENTIALS: 'pwd.wrongCurrent',
      PASSWORD_MISMATCH: 'pwd.mismatch',
      PASSWORD_SAME: 'pwd.same'
    };
    if (e.error === 'PASSWORD_COOLDOWN') {
      const left = e.retryAfter || 0;
      pwdState.info = { ...(pwdState.info || {}), cooldownUntilMs: Date.now() + left * 1000 };
      showPwdError(t('pwd.cooldown', { time: fmtCooldown(left) }));
      openPasswordModal(true);
    } else {
      showPwdError(map[e.error] ? t(map[e.error]) : (e.message || t('common.error')));
    }
    validatePwdForm();
  }
}

function bindPassword() {
  $('#btnOpenPassword').onclick = (ev) => { ev.stopPropagation(); openPasswordModal(); };
  $('#rowPassword').onclick = () => openPasswordModal();
  $('#btnDoChangePassword').onclick = submitPasswordChange;
  ['#pwdCurrent', '#pwdNew', '#pwdRepeat'].forEach(s => {
    const el = $(s); if (el) el.oninput = validatePwdForm;
  });
  /* Глазок: показать или скрыть введённый пароль */
  $$('[data-pwd-toggle]').forEach(btn => {
    btn.onclick = () => {
      const input = $('#' + btn.getAttribute('data-pwd-toggle'));
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.innerHTML = svg(show ? 'i-eye-off' : 'i-eye');
      btn.title = t(show ? 'pwd.hide' : 'pwd.show');
    };
  });
}

/* ------------------------------------------------------------------ */
/*  ОБНОВЛЕНИЕ ПРИЛОЖЕНИЯ                                              */
/*  Работает только в десктопной сборке (window.kotogram.update).      */
/* ------------------------------------------------------------------ */
const updater = {
  version: '',          /* установленная версия */
  state: { status: 'idle' },
  bound: false
};

/* Доступно ли автообновление: только внутри Electron */
const hasUpdater = () => !!(window.kotogram && window.kotogram.update);

/* Один раз читаем версию приложения и подписываемся на события main-процесса */
async function initUpdates() {
  if (!hasUpdater()) { setUpdateRowSub(t('update.web')); return; }
  try {
    const info = await window.kotogram.info();
    updater.version = info?.version || '';
  } catch (_) {}
  setUpdateRowSub(updater.version ? t('update.version', { v: updater.version }) : t('update.row'));

  window.kotogram.update.onState((s) => {
    updater.state = s || { status: 'idle' };
    renderUpdate();
    /* Готовое обновление показываем даже если окно обновления закрыто */
    if (s?.status === 'available' && !isOpen('#modalUpdate')) {
      toast(t('update.newVersionToast', { v: s.version }) + (s.total ? ` — ${s.totalText}` : ''));
      setUpdateRowSub(t('update.newVersionToast', { v: s.version }));
    }
    if (s?.status === 'downloaded' && !isOpen('#modalUpdate')) {
      toast(t('update.downloadedToast'));
      setUpdateRowSub(t('update.readyRow', { v: s.version }));
    }
  });

  try { updater.state = await window.kotogram.update.state(); } catch (_) {}
}

const isOpen = (sel) => { const el = $(sel); return !!el && !el.hidden; };
function setUpdateRowSub(text) { const el = $('#updateRowSub'); if (el) el.textContent = text; }

/* Открытие окна: сразу запускаем проверку, чтобы не жать лишнюю кнопку */
async function openUpdateModal() {
  openModal('modalUpdate');
  renderUpdate();
  if (!hasUpdater()) return;
  if (!['downloading', 'downloaded'].includes(updater.state.status)) {
    updater.state = { ...updater.state, status: 'checking' };
    renderUpdate();
    window.kotogram.update.check();
  }
}

/* Единственное место, где рисуется состояние обновления */
function renderUpdate() {
  const box = $('#modalUpdate');
  if (!box) return;
  const s = updater.state || { status: 'idle' };
  const icon = $('#updIcon'), title = $('#updTitle'), sub = $('#updSub');
  const btn = $('#btnUpdateAction'), hint = $('#updHint');
  const prog = $('#updProgress'), fill = $('#updFill'), progText = $('#updProgressText');

  $('#updCurrent').textContent = updater.version || '—';
  const showRow = (sel, on, val) => {
    const row = $(sel); if (!row) return;
    row.hidden = !on;
    if (on && val != null) row.querySelector('b').textContent = val;
  };

  icon.className = 'update__icon';
  prog.hidden = true;
  btn.hidden = false;
  btn.disabled = false;
  btn.className = 'btn btn--primary btn--block';
  showRow('#updNewRow', false); showRow('#updSizeRow', false); showRow('#updSpeedRow', false);
  hint.textContent = '';

  /* Размер обновления приходит из main-процесса уже строкой */
  const sizeText = s.total ? s.totalText : '';

  switch (s.status) {
    case 'checking':
      icon.classList.add('is-busy');
      title.textContent = t('update.checking');
      sub.textContent = t('update.checkingSub');
      btn.hidden = true;
      break;

    case 'available':
      title.textContent = t('update.available', { v: s.version });
      sub.textContent = t('update.availableSub');
      showRow('#updNewRow', true, s.version);
      if (sizeText) showRow('#updSizeRow', true, sizeText);
      btn.textContent = sizeText ? t('update.downloadSize', { size: sizeText }) : t('update.download');
      btn.onclick = () => {
        updater.state = { ...updater.state, status: 'downloading', percent: 0 };
        renderUpdate();
        window.kotogram.update.download();
      };
      hint.textContent = t('update.hintManual');
      break;

    case 'downloading':
      icon.classList.add('is-busy');
      title.textContent = t('update.downloading');
      sub.textContent = s.version ? t('update.version', { v: s.version }) : '';
      showRow('#updNewRow', !!s.version, s.version);
      /* Сколько уже скачано из общего размера — в мегабайтах */
      if (s.total) showRow('#updSizeRow', true, t('update.sizeOf', { done: s.transferredText, total: s.totalText }));
      if (s.speedText) showRow('#updSpeedRow', true, s.speedText);
      prog.hidden = false;
      fill.style.width = `${s.percent || 0}%`;
      progText.textContent = `${s.percent || 0}%`;
      btn.hidden = true;
      break;

    case 'downloaded':
      icon.classList.add('is-ready');
      title.textContent = t('update.ready');
      sub.textContent = t('update.readySub', { v: s.version });
      showRow('#updNewRow', true, s.version);
      if (sizeText) showRow('#updSizeRow', true, sizeText);
      btn.textContent = t('update.install');
      btn.onclick = () => window.kotogram.update.install();
      hint.textContent = t('update.hintQuit');
      break;

    case 'error': {
      /* Короткая причина вместо технической простыни с адресами и заголовками */
      const reasons = {
        NO_RELEASE: 'update.errNoRelease',
        NO_ACCESS: 'update.errNoAccess',
        NO_NETWORK: 'update.errNoNetwork',
        BROKEN_FILE: 'update.errBroken'
      };
      /* Отсутствие новых версий — не поломка: показываем это спокойно,
         как обычное «у вас всё свежее», без красного значка и слова «ошибка». */
      if (s.reason === 'NO_RELEASE') {
        title.textContent = t('update.latest');
        sub.textContent = t('update.errNoRelease');
      } else {
        icon.classList.add('is-error');
        title.textContent = t('update.error');
        sub.textContent = t(reasons[s.reason] || 'update.errorSub');
      }
      btn.textContent = t('common.retry');
      btn.onclick = () => { updater.state = { status: 'checking' }; renderUpdate(); window.kotogram.update.check(); };
      break;
    }

    case 'dev':
      title.textContent = t('update.dev');
      sub.textContent = t('update.devSub');
      btn.hidden = true;
      break;

    case 'unavailable':
      title.textContent = t('update.unavailable');
      sub.textContent = t('update.unavailableSub');
      btn.hidden = true;
      break;

    case 'latest':
      icon.classList.add('is-ready');
      title.textContent = t('update.latest');
      sub.textContent = t('update.latestSub');
      btn.textContent = t('update.checkAgain');
      btn.onclick = () => { updater.state = { status: 'checking' }; renderUpdate(); window.kotogram.update.check(); };
      break;

    default:
      title.textContent = t('update.title');
      sub.textContent = hasUpdater() ? t('update.check') : t('update.web');
      btn.textContent = t('update.check');
      btn.hidden = !hasUpdater();
      btn.onclick = () => { updater.state = { status: 'checking' }; renderUpdate(); window.kotogram.update.check(); };
  }
}

/* ------------------------------------------------------------------ */
/*  ДНИ РОЖДЕНИЯ                                                       */
/* ------------------------------------------------------------------ */

/* Список именинников из контактов — показываем над списком чатов */
async function loadBirthdays() {
  try {
    const { users } = await api('/api/birthdays');
    state.birthdays = users || [];
  } catch { state.birthdays = []; }
  renderBirthdays();
}

function renderBirthdays() {
  const bar = $('#birthdayBar');
  const list = state.birthdays || [];
  if (!list.length) { bar.hidden = true; bar.innerHTML = ''; return; }

  bar.hidden = false;
  bar.innerHTML = `<div class="birthday-bar__title">Сегодня день рождения</div>` +
    list.map(u => {
      const age = u.age != null ? `исполняется ${u.age} ${yearsWord(u.age)}` : 'поздравьте его';
      return `<button class="birthday-person" data-greet="${esc(u.id)}">
        <div class="avatar" style="background:${esc(u.avatar_color)}">
          ${u.avatar ? `<img src="${esc(u.avatar)}" alt="">` : esc(initials(u.display_name))}</div>
        <div class="birthday-person__body">
          <div class="birthday-person__name">${esc(u.display_name)} 🎉</div>
          <div class="birthday-person__sub">${esc(age)}</div>
        </div>
        ${u.greeted ? '<span class="birthday-person__done">поздравлен</span>' : ''}
      </button>`;
    }).join('');

  $$('.birthday-person', bar).forEach(el =>
    el.onclick = () => greetBirthday(el.dataset.greet));
}

/* Открываем переписку и отправляем поздравление — один раз за год */
async function greetBirthday(userId) {
  try {
    const r = await api(`/api/birthdays/${userId}/greet`, { method: 'POST' });
    await loadChats();
    const chat = state.chats.find(c => c.id === r.chatId);
    if (chat) await openChat(chat);

    if (r.sent) {
      partyAnimation();
      toast('Поздравление отправлено', 'ok');
      const who = state.birthdays?.find(u => u.id === userId);
      if (who) who.greeted = true;
      renderBirthdays();
    } else if (r.alreadyGreeted) {
      toast('Вы уже поздравили сегодня', 'info');
    }
  } catch (e) {
    toast(e.message || 'Не удалось поздравить', 'error');
  }
}

/* Торт и фейерверк. Чисто украшение: если что-то не так, молча пропускаем. */
function partyAnimation() {
  try {
    const box = document.createElement('div');
    box.className = 'party';

    const cake = document.createElement('div');
    cake.className = 'party__cake';
    cake.textContent = '🎂';
    box.appendChild(cake);

    const colors = ['#EE7AAE', '#A695E7', '#FAA774', '#7BC862', '#3390EC', '#E4574C', '#6EC9CB'];
    /* Три залпа из разных точек */
    for (const origin of [{ x: 28, y: 42 }, { x: 72, y: 38 }, { x: 50, y: 62 }]) {
      for (let i = 0; i < 22; i++) {
        const s = document.createElement('span');
        s.className = 'party__spark';
        const angle = (Math.PI * 2 * i) / 22 + Math.random() * 0.3;
        const dist = 90 + Math.random() * 130;
        s.style.left = origin.x + '%';
        s.style.top = origin.y + '%';
        s.style.background = colors[i % colors.length];
        s.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
        s.style.setProperty('--dy', `${Math.sin(angle) * dist + 60}px`);
        s.style.setProperty('--dur', `${1.1 + Math.random() * 0.8}s`);
        s.style.setProperty('--delay', `${Math.random() * 0.45}s`);
        box.appendChild(s);
      }
    }

    document.body.appendChild(box);
    setTimeout(() => box.remove(), 2600);
  } catch { /* анимация не критична */ }
}

/* ------------------------------------------------------------------ */
/*  УВЕДОМЛЕНИЯ О НОВЫХ СООБЩЕНИЯХ                                     */
/* ------------------------------------------------------------------ */
let notifyCtx = null;

/* Флаг из меню трея: «Уведомления без звука» */
let notifyMutedFlag = false;

/* Общее число непрочитанных — уходит в трей и на кнопку панели задач */
function pushUnreadCount() {
  if (!window.kotogram?.notify) return;
  const n = state.chats.reduce((sum, c) => sum + (c.muted ? 0 : (Number(c.unread) || 0)), 0);
  /* Рисуем настоящий красный кружок с цифрой — раньше на панель задач
     попадала сама иконка мессенджера, и бейдж выглядел как её копия. */
  const badge = n > 0 ? makeUnreadBadge(n) : null;
  window.kotogram.notify.unread(n, badge);
}

/* Красный кружок со счётчиком (PNG data URL) для панели задач Windows */
function makeUnreadBadge(n) {
  try {
    const size = 32;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const x = c.getContext('2d');
    x.clearRect(0, 0, size, size);
    /* Красный круг */
    x.fillStyle = '#E53935';
    x.beginPath();
    x.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2);
    x.fill();
    x.lineWidth = 2;
    x.strokeStyle = 'rgba(255,255,255,.92)';
    x.stroke();
    /* Цифра */
    const label = n > 99 ? '99+' : String(n);
    x.fillStyle = '#fff';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.font = `bold ${label.length > 2 ? 13 : 17}px -apple-system, "Segoe UI", Roboto, sans-serif`;
    x.fillText(label, size / 2, size / 2 + 1);
    return c.toDataURL('image/png');
  } catch (_) { return null; }
}

/* Короткий сигнал через Web Audio — без внешних файлов */
function notifySound() {
  if (notifyMutedFlag) return;
  try {
    notifyCtx = notifyCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (notifyCtx.state === 'suspended') notifyCtx.resume();
    const t = notifyCtx.currentTime;
    const osc = notifyCtx.createOscillator();
    const gain = notifyCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, t);
    osc.frequency.exponentialRampToValueAtTime(880, t + 0.09);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.15, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
    osc.connect(gain).connect(notifyCtx.destination);
    osc.start(t); osc.stop(t + 0.3);
  } catch { /* звук не критичен */ }
}

/* Меня упомянули или ответили мне — по таким событиям группа и канал
   уведомляют даже без личного сообщения (правило Telegram). */
function mentionsMe(m) {
  const me = state.me;
  if (!me) return false;
  if (m.reply_to) {
    const src = state.messages.find(x => x.id === m.reply_to);
    if (src && src.sender_id === me.id) return true;
  }
  if (m.encrypted || !m.body) return false;
  return new RegExp('@' + me.username + '\\b', 'i').test(m.body);
}

/* Короткая суть сообщения для строки уведомления */
function notifyPreview(m) {
  if (m.encrypted) return 'Зашифрованное сообщение';
  if (m.kind === 'call') return callMessageText(m);
  if (m.kind === 'poll') return 'Опрос';
  return (m.body || mediaLabel(m) || 'Сообщение').slice(0, 140);
}

/* Всплывающая карточка в правом нижнем углу. Живёт 5 секунд,
   клик открывает чат, крестик закрывает сразу. */
function showMessageNotification(m, chat) {
  const stack = $('#notifStack');
  if (!stack) return;

  /* Больше четырёх карточек — экран превращается в кашу */
  while (stack.children.length >= 4) stack.firstElementChild.remove();

  const isPrivate = chat.type === 'private';
  const title = chatDisplayName(chat);
  const mark = verifyMark(chat.verified || (isPrivate ? chat.peer_verified : 0));
  /* В группе и канале показываем, кто именно написал */
  const from = !isPrivate && m.sender_name
    ? `<span class="notif__from">${esc(m.sender_name)}: </span>` : '';

  /* Тот же значок, что и в списке чатов: отдельного i-channel в наборе нет */
  const avatar = isPrivate && chat.peer_avatar
    ? `<img src="${esc(chat.peer_avatar)}" alt="">`
    : chat.avatar ? `<img src="${esc(chat.avatar)}" alt="">`
    : isPrivate ? esc(initials(title))
    : svg(chatIcon(chat.type));

  const el = document.createElement('div');
  el.className = 'notif';
  el.innerHTML = `
    <div class="notif__avatar" style="background:${esc(chat.avatar_color || '#3390EC')}">${avatar}</div>
    <div class="notif__body">
      <div class="notif__title">${mark}<span>${esc(title)}</span></div>
      <div class="notif__text">${from}${wrapEmoji(esc(notifyPreview(m)))}</div>
    </div>
    <button class="notif__close" type="button" aria-label="Закрыть">${svg('i-close', 'icon')}</button>
    <div class="notif__bar"></div>`;

  let timer = null;
  const close = () => {
    if (!el.isConnected) return;
    clearTimeout(timer);
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 200);
  };

  /* Клик по карточке — перейти к этому чату в списке и открыть переписку */
  el.onclick = (ev) => {
    if (ev.target.closest('.notif__close')) return;
    close();
    const target = state.chats.find(c => c.id === m.chat_id) || chat;
    if (state.searchMode) clearSearch();
    openChat(target);
    /* Подсветим строку в списке, чтобы было видно, куда перешли */
    setTimeout(() => {
      const row = $(`.chat-item[data-id="${esc(m.chat_id)}"]`);
      if (row) row.scrollIntoView({ block: 'nearest' });
    }, 60);
    if (window.kotogram?.notify) window.kotogram.notify.focus();
  };
  $('.notif__close', el).onclick = close;

  /* Наведение мышью останавливает отсчёт — успеть прочитать */
  el.onmouseenter = () => { clearTimeout(timer); $('.notif__bar', el).style.animationPlayState = 'paused'; };
  el.onmouseleave = () => { $('.notif__bar', el).style.animationPlayState = 'running'; timer = setTimeout(close, 1800); };

  stack.appendChild(el);
  timer = setTimeout(close, 5000);
}

/* Уведомление приходит, только если чат не заглушён и не открыт сейчас.
   Личные — всегда; группы и каналы — при упоминании или ответе мне. */
async function notifyMessage(m) {
  if (m.sender_id === state.me?.id) return;
  const chat = state.chats.find(c => c.id === m.chat_id);
  if (!chat || chat.muted || chat.type === 'saved') return;

  const windowActive = document.visibilityState === 'visible' && document.hasFocus();
  /* Открытый на экране чат не тревожим — сообщение и так видно */
  if (windowActive && state.activeChat?.id === m.chat_id) return;

  const isPrivate = chat.type === 'private';
  if (!isPrivate && !mentionsMe(m)) return;

  notifySound();
  showMessageNotification(m, chat);

  /* Окно свёрнуто или не в фокусе — зовём уведомление рабочего стола */
  if (windowActive) return;
  const title = chatDisplayName(chat);
  const body = (isPrivate ? '' : (m.sender_name ? m.sender_name + ': ' : '')) + notifyPreview(m);

  /* В сборке Electron уведомление рисует система — оно доживает в центре
     уведомлений Windows и поднимает окно по клику. */
  if (window.kotogram?.notify) {
    window.kotogram.notify.show({ title, body, chatId: m.chat_id });
    return;
  }
  try {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') await Notification.requestPermission();
    if (Notification.permission !== 'granted') return;
    const n = new Notification(title, { body, silent: true, tag: m.chat_id });
    n.onclick = () => {
      window.focus();
      const target = state.chats.find(c => c.id === m.chat_id);
      if (target) openChat(target);
      n.close();
    };
  } catch { /* браузер мог запретить */ }
}

/* ------------------------------------------------------------------ */
/*  ПАНЕЛЬ ЭМОДЗИ                                                      */
/* ------------------------------------------------------------------ */
let emojiCat = Object.keys(EMOJI_SETS)[0];
function renderEmojiPanel() {
  $('#emojiTabs').innerHTML = Object.keys(EMOJI_SETS)
    .map(k => `<button class="emoji-tab ${k === emojiCat ? 'is-active' : ''}" data-cat="${k}">${k}</button>`).join('');
  $('#emojiGrid').innerHTML = EMOJI_SETS[emojiCat]
    .map(e => `<button class="emoji-btn" data-emoji="${e}">${e}</button>`).join('');
  $$('#emojiTabs .emoji-tab').forEach(t => t.onclick = () => { emojiCat = t.dataset.cat; renderEmojiPanel(); });
}

/* ------------------------------------------------------------------ */
/*  СОБЫТИЯ                                                            */
/* ------------------------------------------------------------------ */
function bindUI() {
  $('#btnMenu').onclick = openDrawer;
  $('#drawerScrim').onclick = closeDrawer;
  $$('.drawer__item').forEach(b => b.onclick = () => navigate(b.dataset.nav));

  /* ---- Панель владельца ---- */
  $('#btnAdminClose').onclick = closeAdmin;
  $$('#adminTabs .admin__tab').forEach(b => { b.onclick = () => switchAdminTab(b.dataset.tab); });
  $('#logSearch').oninput = loadLogsDebounced;
  $('#toolSearch').oninput = loadAdminUsersDebounced;
  $('#verifySearch').oninput = loadVerifyDebounced;
  $('#btnXrayRescan').onclick = async () => { await refreshXray(); renderStatCards(await currentStats(), null); toast(t('admin.done')); };
  $('#btnXrayBaseline').onclick = async () => {
    try {
      await api('/api/admin/xray/baseline', { method: 'POST' });
      await refreshXray();
      toast(t('admin.xrayBaselineDone'));
    } catch (e) { toast(e.message, 'error'); }
  };
  /* Забаненному остаётся только закрыть окно */
  $('#btnBannedOk').onclick = () => location.reload();
  $('#drawerAvatar').onclick = () => { closeDrawer(); fillProfile(); setProfileMode(false); openModal('modalProfile'); };

  /* Скидка на Premium в панели владельца */
  $('#swDiscount').onclick = () => $('#swDiscount').classList.toggle('is-on');
  $('#btnDiscountSave').onclick = saveDiscount;
  $('#btnAuctionSet').onclick = submitAuction;

  /* Создание подарка */
  $$('#adminPanel [data-gctype]').forEach(b => b.onclick = () => setGiftCreateType(b.dataset.gctype));
  $('#btnGiftCreatePick').onclick = () => $('#giftCreateFile').click();
  $('#giftCreateFile').onchange = (e) => { const f = e.target.files[0]; if (f) pickGiftCreateFile(f); };
  $('#btnGiftCreateClear').onclick = clearGiftCreateFile;
  $('#btnGiftCreatePublish').onclick = publishGiftCreate;
  $('#discountPercent').oninput = (e) => {
    const clean = e.target.value.replace(/\D+/g, '').slice(0, 3);
    if (clean !== e.target.value) e.target.value = clean;
  };

  $('#searchInput').oninput = onSearchInput;
  $('#btnClearSearch').onclick = clearSearch;

  $$('#tabs .tab').forEach(t => t.onclick = () => {
    $$('#tabs .tab').forEach(x => x.classList.remove('is-active'));
    t.classList.add('is-active');
    state.filter = t.dataset.filter;
    if (!state.searchMode) renderChats();
  });

  const input = $('#input');
  let draftTimer = null;
  input.oninput = () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 168) + 'px';
    if (state.activeChat) state.socket.emit('typing', { chatId: state.activeChat.id, state: !!input.value });
    /* Не дёргаем список на каждую букву */
    clearTimeout(draftTimer);
    const id = state.activeChat?.id;
    draftTimer = setTimeout(() => stashDraft(id), 350);
  };
  input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } };

  $('#btnSend').onclick = () => state.recorder ? stopRecord() : sendMessage();
  $('#btnMic').onclick = () => state.recorder ? stopRecord() : startRecord();
  $('#btnRecCancel').onclick = cancelRecord;
  $('#btnAttach').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = (e) => e.target.files[0] && uploadFile(e.target.files[0]);
  $('#btnAttachCancel').onclick = clearAttachment;

  $('#btnEmoji').onclick = (e) => {
    e.stopPropagation();
    const p = $('#emojiPanel');
    p.hidden = !p.hidden;
    if (!p.hidden) renderEmojiPanel();
  };
  $('#emojiGrid').onclick = (e) => {
    const b = e.target.closest('.emoji-btn'); if (!b) return;
    const i = $('#input');
    const pos = i.selectionStart ?? i.value.length;
    i.value = i.value.slice(0, pos) + b.dataset.emoji + i.value.slice(i.selectionEnd ?? pos);
    i.focus();
    i.selectionStart = i.selectionEnd = pos + b.dataset.emoji.length;
  };
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#emojiPanel') && !e.target.closest('#btnEmoji')) $('#emojiPanel').hidden = true;
  });

  /* В личном чате — обычный звонок, в группе — групповой */
  const callClick = (video) => () =>
    state.activeChat?.type === 'group' ? gcStart(video) : startCall(video);
  $('#btnCallAudio').onclick = callClick(false);
  $('#btnCallVideo').onclick = callClick(true);
  $('#btnGcLeave').onclick = () => gcLeave(true);
  $('#btnGcMic').onclick = gcToggleMic;
  $('#btnGcCam').onclick = gcToggleCam;
  $('#btnCallHangup').onclick = () => hangUp(true);
  $('#btnCallAcceptBig').onclick = acceptCall;
  $('#btnCallMic').onclick = toggleMic;
  $('#btnCallCam').onclick = toggleCam;
  $('#btnCallScreen').onclick = toggleScreenShare;
  $('#btnGcScreen').onclick = gcToggleScreen;
  bindScreenPick();
  $('#btnScrViewClose').onclick = closeScreenView;

  /* Клик по чужому экрану разворачивает его на весь экран приложения */
  $('#remoteVideo').onclick = () => {
    const c = state.call;
    if (!c || !c.peerSharing) return;
    openScreenView($('#remoteVideo').srcObject, c.peerName || t('screen.share'), c.pc);
  };
  $('#gcallGrid').addEventListener('click', (ev) => {
    const tile = ev.target.closest('.gtile.is-screen');
    if (!tile) return;
    const p = gcall.peers.get(tile.dataset.uid);
    if (!p) return;
    const mine = p.userId === state.me.id;
    const stream = mine ? (p.screenStream || gcall.stream) : p.stream;
    const pc = mine ? ([...gcall.peers.values()].find(x => x.pc)?.pc || null) : p.pc;
    openScreenView(stream, mine ? t('gcall.you') : (p.name || ''), pc, mine ? stream : null);
  });

  /* Esc закрывает увеличенный просмотр и окно выбора */
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (!$('#scrView').hidden) return closeScreenView();
    if (!$('#scrPick').hidden) closeScreenPick(null);
  });

  /* Отмена ответа и правки */
  $('#btnComposeCancel').onclick = () => {
    if (state.editing) $('#input').value = '';
    clearCompose();
  };

  /* Контекстное меню закрывается кликом мимо, Esc и прокруткой */
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#ctxMenu')) closeCtxMenu();
  });
  document.addEventListener('scroll', closeCtxMenu, true);
  window.addEventListener('resize', closeCtxMenu);
  /* Правый клик вне сообщения — своё меню не показываем */
  $('#messages').addEventListener('contextmenu', (e) => {
    if (!e.target.closest('.msg')) closeCtxMenu();
  });

  /* Аватар профиля */
  $('#meAvatar').onclick = () => $('#meAvatarInput').click();
  $('#meAvatarInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const err = validatePickedImage(file);
    if (err) return toast(err, 'error');
    try {
      const isAnimated = file.type === 'image/gif' || file.type.startsWith('video/');
      let avatar, frame = null;
      if (isAnimated) {
        ({ avatar, frame } = await fileToAnimatedAvatar(file));
      } else {
        avatar = await fileToAvatarDataUrl(file);
      }
      state.me = (await api('/api/me/avatar', { method: 'POST', body: { avatar, avatar_frame: frame } })).user;
      fillProfile(); renderDrawer(); loadChats();
      toast('Фото обновлено', 'ok');
    } catch (ex) { toast(ex.message || 'Не удалось обновить фото', 'error'); }
  };
  $('#btnMeAvatarReset').onclick = async () => {
    try {
      state.me = (await api('/api/me/avatar', { method: 'POST', body: { avatar: null } })).user;
      fillProfile(); renderDrawer(); loadChats();
      toast('Фото удалено', 'ok');
    } catch (ex) { toast(ex.message, 'error'); }
  };

  /* Иконка группы или канала */
  $('#createAvatar').onclick = () => $('#createAvatarInput').click();
  $('#createAvatarInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const err = validatePickedImage(file);
    if (err) return toast(err, 'error');
    try {
      createAvatarData = await fileToAvatarDataUrl(file);
      $('#createAvatar').innerHTML =
        `<img src="${esc(createAvatarData)}" alt="">
         <div class="avatar-preview__overlay"><svg class="icon"><use href="#i-camera"/></svg></div>`;
      $('#btnCreateAvatarReset').hidden = false;
    } catch (ex) { toast(ex.message, 'error'); }
  };
  $('#btnCreateAvatarReset').onclick = () => {
    createAvatarData = null;
    resetCreateAvatar();
  };

  /* Список заблокированных */
  $('#rowBlocked').onclick = showBlockedList;
  /* Кто может писать в личку + запросы контактов */
  $('#rowMessages').onclick = openMessagesPrivacy;
  $('#rowContactRequests').onclick = showContactRequests;
  $('#btnMsgSave').onclick = saveMessagesPrivacy;
  $$('#modalMessages .msgpriv__opt').forEach(o => {
    o.onclick = () => {
      $$('#modalMessages .msgpriv__opt').forEach(x => x.classList.toggle('is-active', x === o));
      $('#msgPriceRow').hidden = o.dataset.mode !== 'pay';
    };
  });
  $('#rowUpdate').onclick = openUpdateModal;
  $('#rowLanguage').onclick = () => { renderLanguageList(); openModal('modalLanguage'); };
  bindPassword();
  bindMedia();
  $('#btnChatInfo').onclick = openInfo;
  $('#chatAvatar').style.cursor = 'pointer';
  $('#chatAvatar').onclick = () => {
    const c = state.activeChat;
    if (c?.type === 'private' && c.peer_id) openUserProfile(c.peer_id); else openInfo();
  };
  bindUserProfile();
  bindChatEdit();
  bindNetwork();
  bindGame();
  initUpdates();
  loadPasswordInfo();
  refreshDynamicUI();
  $('#btnPoll').onclick = openPollModal;
  $('#btnAddOption').onclick = addPollOption;
  $('#btnPollSubmit').onclick = submitPoll;
  bindGiveaway();
  $('#btnSaveProfile').onclick = saveProfile;
  $('#btnProfileEdit').onclick = () => setProfileMode(true);
  $('#btnCancelProfile').onclick = () => { fillProfile(); setProfileMode(false); };
  $('#fldBirthMonth').onchange = () => refillDays();
  $('#fldBirthYear').onchange = () => refillDays();
  $('#btnBirthClear').onclick = () => { fillBirthSelects(null); $('#btnBirthClear').hidden = true; };
  $('#btnProfileColor').onclick = openProfileColor;
  $('#btnPcolorApply').onclick = applyProfileColor;
  $('#btnPcolorClear').onclick = () => { pcolor.emoji = null; $$('#pcolorEmoji .pcolor__emoji-btn').forEach(x => x.classList.remove('is-active')); renderPcolorPreview(); };
  $('#btnUpGreet').onclick = () => {
    const p = state.viewUser; if (!p) return;
    closeModal();
    greetBirthday(p.id);
  };
  $('#btnSaveSettings').onclick = saveSettings;
  $('#btnDeleteAccount').onclick = openDeleteAccount;
  $('#btnDelAccCancel').onclick = () => closeModal();
  $('#btnDelAccOk').onclick = confirmDeleteAccount;
  $('#delAccPass').onkeydown = (e) => { if (e.key === 'Enter') confirmDeleteAccount(); };
  $('#btnCreateSubmit').onclick = submitCreate;
  $('#createMemberSearch').oninput = (e) => renderCreateMembers(e.target.value);
  $('#swSearch').onclick = (e) => e.currentTarget.classList.toggle('is-on');
  $('#swMultiple').onclick = (e) => e.currentTarget.classList.toggle('is-on');
  $('#swAnon').onclick = (e) => e.currentTarget.classList.toggle('is-on');
  $('#rowThemeSetting').onclick = toggleTheme;

  /* Стрелка рядом с именем: раскрывает список других аккаунтов */
  $('#btnAccounts').onclick = () => {
    const box = $('#drawerAccounts');
    const willShow = box.hidden;
    box.hidden = !willShow;
    $('#btnAccounts').classList.toggle('is-flipped', willShow);
  };
  $('#drawerAvatar').title = 'Мой профиль';

  $('#overlay').onclick = (e) => { if (e.target.id === 'overlay') closeModal(); };
  $$('[data-close]').forEach(b => b.onclick = closeModal);
  document.onkeydown = (e) => {
    if (e.key !== 'Escape') return;
    if ($('#ctxMenu').classList.contains('is-open')) return closeCtxMenu();
    if (state.editing || state.replyTo) { if (state.editing) $('#input').value = ''; return clearCompose(); }
    closeModal(); closeDrawer(); $('#emojiPanel').hidden = true;
  };

  const chatEl = $('.chat');
  chatEl.ondragover = (e) => e.preventDefault();
  chatEl.ondrop = (e) => { e.preventDefault(); e.dataTransfer.files[0] && uploadFile(e.dataTransfer.files[0]); };
}

/* ------------------------------------------------------------------ */
/*  АВТОРИЗАЦИЯ: вход и регистрация                                    */
/* ------------------------------------------------------------------ */
const AVATAR_COLORS = ['#3390EC', '#E17076', '#7BC862', '#A695E7', '#EE7AAE', '#FAA774', '#6EC9CB'];
const reg = { email: '', password: '', name: '', username: '', avatar: null, color: AVATAR_COLORS[0] };

const showAuthError = (id, msg) => {
  const el = $('#' + id);
  el.textContent = msg; el.classList.toggle('is-visible', !!msg);
};

function showLogin() {
  $('#authRegister').hidden = true;
  $('#authLogin').hidden = false;
  showAuthError('loginError', '');
}
function showRegister() {
  $('#authLogin').hidden = true;
  $('#authRegister').hidden = false;
  gotoStep(1);
}
function gotoStep(n) {
  [1, 2, 3].forEach(i => { $('#regStep' + i).hidden = i !== n; });
  $$('.auth__step').forEach(s => s.classList.toggle('is-active', Number(s.dataset.step) <= n));
}

/** Проверка пароля: минимум 8 цифр + 1 спецсимвол, без пробелов. */
function checkPasswordRules(pw) {
  const digits = (pw.match(/\d/g) || []).length;
  const special = (pw.match(/[^A-Za-z0-9]/g) || []).length;
  const nospace = pw.length > 0 && !/\s/.test(pw);
  const res = { digits: digits >= 8, special: special >= 1, nospace };
  for (const [rule, okFlag] of Object.entries(res)) {
    const el = $(`.pw-rule[data-rule="${rule}"]`);
    if (!el) continue;
    el.classList.toggle('is-ok', okFlag);
    $('use', el).setAttribute('href', okFlag ? '#i-check' : '#i-close');
  }
  return res.digits && res.special && res.nospace;
}

const EMAIL_CLIENT_RE = /^[^\s@,;:<>()\[\]\\"]{1,64}@[^\s@,;:<>()\[\]\\".]+(\.[^\s@,;:<>()\[\]\\".]+)*$/;

/**
 * Проверка почты. Возвращает 'ok' | 'empty' | 'format' | 'taken' | 'offline'.
 * 'offline' (сбой сети или лимит) НЕ считается «занято» — регистрация не блокируется.
 */
async function checkRegEmail(silent = false) {
  const e = $('#regEmail').value.trim().toLowerCase();
  const hint = $('#regEmailHint');
  const set = (cls, text) => { if (!silent) { hint.className = 'auth__hint' + cls; hint.textContent = text; } };

  if (!e) { set('', 'На эту почту будет привязан аккаунт.'); return 'empty'; }
  if (!EMAIL_CLIENT_RE.test(e) || e.length > 190) {
    set(' is-error', 'Введите корректный адрес, например name@gmail.com'); return 'format';
  }
  try {
    const r = await api('/api/auth/check-email?e=' + encodeURIComponent(e));
    if (r.available) { set(' is-ok', 'Почта свободна'); return 'ok'; }
    set(' is-error', 'Эта почта уже зарегистрирована'); return 'taken';
  } catch {
    /* Сервер недоступен или сработал лимит — формат верный, пропускаем дальше */
    set('', 'Проверим почту при создании аккаунта.');
    return 'offline';
  }
}

async function checkRegUsername() {
  const u = $('#regUsername').value.trim().replace(/^@/, '');
  const hint = $('#regUsernameHint');
  if (!u) { hint.className = 'auth__hint'; hint.textContent = '3–32 символа: латиница, цифры, «_».'; return 'invalid'; }
  if (!/^[A-Za-z][A-Za-z0-9_]{2,31}$/.test(u)) {
    hint.className = 'auth__hint is-error';
    hint.textContent = 'Начните с латинской буквы, 3–32 символа.'; return 'invalid';
  }
  try {
    const r = await api('/api/auth/check-username?u=' + encodeURIComponent(u));
    hint.className = 'auth__hint ' + (r.available ? 'is-ok' : 'is-error');
    hint.textContent = r.available ? `@${u} свободен` : `@${u} уже занят`;
    return r.available ? 'ok' : 'taken';
  } catch {
    hint.className = 'auth__hint';
    hint.textContent = 'Проверим юзернейм при создании аккаунта.';
    return 'offline';
  }
}

function renderAvatarPick() {
  $('#avatarColors').innerHTML = AVATAR_COLORS.map(c =>
    `<button class="avatar-color ${c === reg.color ? 'is-active' : ''}" data-color="${c}" style="background:${c}"></button>`).join('');
  $$('#avatarColors .avatar-color').forEach(b => b.onclick = () => {
    reg.color = b.dataset.color;
    $('#regAvatar').style.background = reg.color;
    $$('#avatarColors .avatar-color').forEach(x => x.classList.toggle('is-active', x === b));
  });
  const box = $('#regAvatar');
  box.style.background = reg.color;
  $('#regAvatarLetter').textContent = initials(reg.name || 'A');
}

async function doRegister() {
  showAuthError('regError3', '');
  try {
    const device = await deviceInfo();
    const r = await api('/api/auth/register', { method: 'POST', body: {
      email: reg.email, password: reg.password, passwordRepeat: reg.password,
      displayName: reg.name, username: reg.username, avatar: reg.avatar,
      ownerKey: reg.ownerKey || undefined, device
    } });
    Session.set(r.token);
    saveAccount(r.user);
    await enterApp(r.user);
  } catch (e) {
    const code = e.error || '';
    if (code === 'EMAIL_TAKEN' || code === 'EMAIL_INVALID') {
      gotoStep(1); showAuthError('regError1', e.message); return;
    }
    if (code === 'USERNAME_TAKEN' || code === 'USERNAME_INVALID' || code === 'NAME_INVALID') {
      gotoStep(2); showAuthError('regError2', e.message); return;
    }
    if (code === 'PASSWORD_WEAK' || code === 'PASSWORD_MISMATCH') {
      gotoStep(1); showAuthError('regError1', e.message); return;
    }
    showAuthError('regError3', e.message || 'Не удалось создать аккаунт');
  }
}

async function doLogin() {
  showAuthError('loginError', '');
  const login = $('#loginUsername').value.trim().replace(/^@/, '');
  const password = $('#loginPassword').value;
  if (!login || !password) return showAuthError('loginError', 'Введите юзернейм или почту и пароль.');
  try {
    const device = await deviceInfo();
    const r = await api('/api/auth/login', { method: 'POST', body: { login, password, device } });
    Session.set(r.token);
    saveAccount(r.user);
    await enterApp(r.user);
  } catch (e) {
    /* Аккаунт забанен — показываем котика со сроком и причиной */
    if (e.error === 'ACCOUNT_BANNED' && e.ban) return showBannedScreen(e.ban);
    showAuthError('loginError', e.message || 'Неверный юзернейм или пароль');
  }
}

/* Выход всегда переспрашивает */
function logout() {
  confirmDialog({
    title: 'Выйти из аккаунта?',
    text: `Вы выйдете из @${state.me?.username || ''}. Переписка сохранится — войдите снова, чтобы её увидеть.`,
    okText: 'Выйти', danger: true,
    onOk: doLogout
  });
}

async function doLogout() {
  /* Локальный выход: очищаем только текущий токен и возвращаемся на экран
     входа. Сессию на сервере НЕ гасим — иначе сохранённый в списке аккаунтов
     токен умер бы, и переключение обратно снова просило бы пароль. Полный
     выход со всех устройств — через «Активные сеансы» в настройках. */
  Session.clear();
  location.reload();
}

/* ------------------------------------------------------------------ */
/*  УДАЛЕНИЕ АККАУНТА                                                  */
/*  Шаг необратимый: спрашиваем дважды — сначала окно с последствиями  */
/*  и паролем, затем ещё одно короткое подтверждение.                  */
/* ------------------------------------------------------------------ */
function openDeleteAccount() {
  $('#delAccPass').value = '';
  const hint = $('#delAccHint');
  hint.textContent = '';
  hint.className = 'hint';
  openModal('modalDeleteAccount');
  setTimeout(() => $('#delAccPass').focus(), 60);
}

let delAccBusy = false;

function confirmDeleteAccount() {
  if (delAccBusy) return;
  const pass = $('#delAccPass').value;
  const hint = $('#delAccHint');
  if (!pass) {
    hint.className = 'hint hint--err';
    hint.textContent = t('account.deleteNoPass');
    return;
  }
  /* Второй вопрос: «точно ли». Только после него удаляем. */
  confirmDialog({
    title: t('account.deleteSure'),
    text: t('account.deleteSureText', { name: '@' + (state.me?.username || '') }),
    okText: t('account.deleteOk'),
    danger: true,
    onOk: () => runDeleteAccount(pass)
  });
}

async function runDeleteAccount(password) {
  if (delAccBusy) return;
  delAccBusy = true;
  const hint = $('#delAccHint');
  hint.className = 'hint';
  hint.textContent = t('account.deleting');
  try {
    await api('/api/me/delete', { method: 'POST', body: { password } });
    /* Возвращаться некуда: гасим сессию и уходим на экран входа */
    Session.clear();
    try { state.socket?.close(); } catch (_) {}
    toast(t('account.deleted'), 'ok');
    setTimeout(() => location.reload(), 900);
  } catch (e) {
    delAccBusy = false;
    hint.className = 'hint hint--err';
    hint.textContent = e.code === 'PASSWORD_WRONG'
      ? t('account.deleteWrongPass')
      : (e.message || t('account.deleteFail'));
  }
}

function bindAuth() {
  $('#toRegister').onclick = showRegister;
  $('#toLogin').onclick = showLogin;

  $('#btnLogin').onclick = doLogin;
  $('#loginPassword').onkeydown = (e) => { if (e.key === 'Enter') doLogin(); };
  $('#loginUsername').onkeydown = (e) => { if (e.key === 'Enter') $('#loginPassword').focus(); };
  $('#regEmail').onkeydown = (e) => { if (e.key === 'Enter') $('#regPassword').focus(); };
  $('#regPassword2').onkeydown = (e) => { if (e.key === 'Enter') $('#btnRegStep1').click(); };
  $('#regName').onkeydown = (e) => { if (e.key === 'Enter') $('#regUsername').focus(); };
  $('#regUsername').onkeydown = (e) => { if (e.key === 'Enter') $('#btnRegStep2').click(); };

  /* Шаг 1: почта и пароль */
  let mailT = null;
  $('#regEmail').oninput = () => {
    clearTimeout(mailT);
    const v = $('#regEmail').value.trim();
    const hint = $('#regEmailHint');
    /* Пока адрес заведомо неполный — на сервер не ходим */
    if (!v.includes('@') || v.endsWith('@') || v.endsWith('.')) {
      hint.className = 'auth__hint';
      hint.textContent = 'На эту почту будет привязан аккаунт.';
      return;
    }
    mailT = setTimeout(() => checkRegEmail(), 700);
  };
  $('#regEmail').onblur = () => { clearTimeout(mailT); checkRegEmail(); };

  const matchCheck = () => {
    const hint = $('#regPw2Hint');
    const p2 = $('#regPassword2').value;
    if (!p2) { hint.className = 'auth__hint'; hint.textContent = ''; return false; }
    const same = $('#regPassword').value === p2;
    hint.className = 'auth__hint ' + (same ? 'is-ok' : 'is-error');
    hint.textContent = same ? 'Пароли совпадают' : 'Пароли не совпадают';
    return same;
  };
  $('#regPassword').oninput = () => { checkPasswordRules($('#regPassword').value); matchCheck(); };
  $('#regPassword2').oninput = matchCheck;

  $('#btnRegStep1').onclick = async () => {
    showAuthError('regError1', '');
    const email = $('#regEmail').value.trim().toLowerCase();
    if (!email) return showAuthError('regError1', 'Введите адрес почты.');

    const mail = await checkRegEmail();
    if (mail === 'format') return showAuthError('regError1', 'Проверьте адрес почты: например name@gmail.com');
    if (mail === 'taken') return showAuthError('regError1', 'Эта почта уже зарегистрирована. Войдите или укажите другую.');
    /* 'ok' и 'offline' — продолжаем; занятость надёжно проверит сервер при создании */

    const pw = $('#regPassword').value;
    if (!checkPasswordRules(pw)) {
      return showAuthError('regError1', 'Пароль: минимум 8 цифр и 1 символ, без пробелов.');
    }
    if (pw !== $('#regPassword2').value) return showAuthError('regError1', 'Пароли не совпадают.');

    reg.email = email; reg.password = pw;
    gotoStep(2);
    $('#regName').focus();
  };

  /* Шаг 2: ник и юзернейм */
  let unameT = null;
  /* Служебное имя владельца требует ключа — поле показываем по вводу */
  const syncOwnerRow = () => {
    const u = $('#regUsername').value.trim().replace(/^@/, '').toLowerCase();
    $('#regOwnerRow').hidden = u !== 'kotogram';
  };
  $('#regUsername').addEventListener('input', syncOwnerRow);

  $('#regUsername').oninput = () => {
    syncOwnerRow();
    clearTimeout(unameT);
    if ($('#regUsername').value.trim().replace(/^@/, '').length < 3) return;
    unameT = setTimeout(() => checkRegUsername(), 500);
  };
  $('#regUsername').onblur = () => { clearTimeout(unameT); checkRegUsername(); };
  $('#regName').oninput = () => { reg.name = $('#regName').value.trim(); };
  $('#btnRegBack2').onclick = () => gotoStep(1);
  $('#btnRegStep2').onclick = async () => {
    showAuthError('regError2', '');
    const name = $('#regName').value.trim();
    if (name.length < 2) return showAuthError('regError2', 'Введите ник (минимум 2 символа).');
    const uname = $('#regUsername').value.trim().replace(/^@/, '');
    if (!uname) return showAuthError('regError2', 'Придумайте юзернейм.');
    const st = await checkRegUsername();
    if (st === 'invalid') return showAuthError('regError2', 'Юзернейм: 3–32 символа, латиница, цифры, «_».');
    if (st === 'taken') return showAuthError('regError2', 'Этот юзернейм занят — выберите другой.');

    reg.name = name; reg.username = uname;
    reg.ownerKey = $('#regOwnerKey').value || null;
    renderAvatarPick();
    gotoStep(3);
  };

  /* Шаг 3: аватар */
  $('#regAvatar').onclick = () => $('#regAvatarInput').click();
  $('#regAvatarInput').onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return showAuthError('regError3', 'Фото больше 5 МБ.');
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        const size = 256;
        c.width = c.height = size;
        const ctx = c.getContext('2d');
        const sd = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - sd) / 2, (img.height - sd) / 2, sd, sd, 0, 0, size, size);
        reg.avatar = c.toDataURL('image/jpeg', 0.85);
        $('#regAvatar').innerHTML = `<img src="${reg.avatar}" alt="">
          <div class="avatar-preview__overlay">${svg('i-camera')}</div>`;
        $('#btnAvatarReset').hidden = false;
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  };
  $('#btnAvatarReset').onclick = () => {
    reg.avatar = null;
    $('#regAvatar').innerHTML = `<span id="regAvatarLetter">${esc(initials(reg.name))}</span>
      <div class="avatar-preview__overlay">${svg('i-camera')}</div>`;
    $('#btnAvatarReset').hidden = true;
  };
  $('#btnRegBack3').onclick = () => gotoStep(2);
  $('#btnRegSubmit').onclick = doRegister;

  /* Префикс «@»: скрываем, когда вводят почту */
  const at = $('#loginAt');
  $('#loginUsername').oninput = (e) => {
    at.classList.toggle('is-hidden', e.target.value.includes('@'));
  };
}

/* ------------------------------------------------------------------ */
/*  ВХОД В ПРИЛОЖЕНИЕ                                                  */
/* ------------------------------------------------------------------ */
async function enterApp(user) {
  state.me = user;
  /* Тайм-аут мог начаться, пока приложение было закрыто */
  state.silencedUntil = user.silenced_left
    ? Math.floor(Date.now() / 1000) + user.silenced_left : 0;
  $('#authScreen').classList.remove('is-open');
  $('#appRoot').hidden = false;
  applyTheme(user.theme || localStorage.getItem('kg_theme') || 'dark', false);
  renderDrawer();

  if (window.kotogram?.info) {
    try {
      const info = await window.kotogram.info();
      state.appVersion = info.version;
      renderDrawerVersion();
    } catch {}
  }

  /* Каждый шаг независим: сбой одного не выкидывает обратно на вход */
  await E2E.init();
  /* Шифрование работает молча — пользователю о нём не сообщаем */

  try { initSocket(); } catch (e) { console.warn('socket:', e); toast('Нет связи в реальном времени', 'error'); }
  updateSilenceBar();

  try {
    await loadChats();
    const saved = state.chats.find(c => c.type === 'saved');
    if (saved) openChat(saved);
  } catch (e) {
    console.warn('chats:', e);
    toast('Не удалось загрузить чаты', 'error');
  }

  /* Именинники — необязательная часть, сбой не должен мешать входу */
  loadBirthdays();
  /* Через сутки состав именинников меняется */
  setInterval(loadBirthdays, 60 * 60 * 1000);
}

/* ------------------------------------------------------------------ */
/*  СТАРТ                                                              */
/* ------------------------------------------------------------------ */
/* ==================================================================== */
/*  ПАНЕЛЬ ВЛАДЕЛЬЦА                                                    */
/*  Кнопка видна только владельцу, но решает не она: каждый запрос      */
/*  проверяется сервером. Спрятанная кнопка — удобство, не защита.      */
/* ==================================================================== */

const admin = {
  tab: 'stats', timer: null, chartTimer: null,
  history: [],                 // точки графика: { t, users, online, score }
  users: [], selected: null, logs: { post: [], group: [], message: [] },
  xray: null, lastQuery: '',
  eco: null, ecoHistory: []      // точки графика экономики котокоинов
};

const HISTORY_MAX = 60;        // около 5 минут при шаге в 5 секунд

/** Красную кнопку показываем только тому, кого сервер признал владельцем. */
function refreshAdminButton() {
  const btn = $('#drawerAdmin');
  if (btn) btn.hidden = !state.me?.is_admin;
}

/* ==================================================================== */
/*  KOTOCLICKER: БОТ И ИГРА                                             */
/*  Баланс и кулдаун считает сервер. Здесь только показ и намерения:    */
/*  подделать монеты через консоль браузера нельзя.                     */
/* ==================================================================== */
const game = {
  state: null,          // последний ответ сервера
  tab: 'clicker',
  tick: null,           // таймер обратного отсчёта
  busy: false,          // клик в полёте
  botId: null,
  withdrawing: false
};

/* Заголовок и подпись для операции в истории баланса */
/* Виды операций счёта аккаунта. Внутренние операции кликера
   (клики, улучшения, кейсы) в эту выписку не попадают. */
const OP_META = {
  withdraw:         { icon: 'i-withdraw', title: 'Вывод из KotoCLICKER' },
  purchase:         { icon: 'i-coin',     title: 'Покупка' },
  stars:            { icon: 'i-wallet',   title: 'Вывод звёзд' },
  'gift-buy':       { icon: 'i-gift',     title: 'Покупка подарка' },
  'refund-account': { icon: 'i-coin',     title: 'Возврат на счёт' },
  premium:          { icon: 'i-premium',  title: 'Kotogram Premium' }
};

const UPG_META = {
  power:    { icon: 'i-bolt',       title: 'Кликер +1',
              sub: 'Добавляет один Kotocoin к награде за клик' },
  auto:     { icon: 'i-cursor-tap', title: 'Автокликер',
              sub: 'Жмёт монету за вас, пока вы заняты',
              subOn: 'Работает: жмёт монету за вас, даже когда игра закрыта' },
  cooldown: { icon: 'i-timer',      title: 'Снижение задержки -1 с',
              sub: 'Ускоряет повторный клик' }
};

/* ---- Открытие и закрытие окна игры ---- */
async function openGame() {
  try {
    const r = await api('/api/game/state');
    game.state = r.state;
    game.botId = r.bot?.id || null;
  } catch (e) {
    return toast(e.message || 'Игра недоступна', 'error');
  }
  /* В шапке игры — настоящий аватар бота KotoCLICKER.
     Ищем чат именно с ботом-кликером по его id: раньше брали первый
     «бот-чат» с аватаром, и при наличии переписки с Koto Assistant
     в шапку игры лез аватар нейросети вместо котомонеты. */
  const botChat = state.chats.find(c => c.peer_is_bot && c.peer_id === game.botId);
  if (botChat && botChat.peer_avatar) {
    $('#gameLogo').innerHTML = `<img src="${esc(botChat.peer_avatar)}" alt="">`;
  } else {
    $('#gameLogo').innerHTML = svg('i-coin', 'icon');
  }
  $('#gameWin').hidden = false;
  switchGameTab('clicker');
  renderGame();
  startGameTick();
}

function closeGame() {
  $('#gameWin').hidden = true;
  stopGameTick();
  clearInterval(limitedTick); limitedTick = null;
}

function switchGameTab(tab) {
  game.tab = tab;
  $$('#gameTabs .game__tab').forEach(b => b.classList.toggle('is-active', b.dataset.gtab === tab));
  $$('#gameWin .game__page').forEach(p => p.classList.toggle('is-active', p.dataset.gpage === tab));
  if (tab === 'upgrade') renderUpgrades();
  if (tab === 'withdraw') renderWithdraw();
  if (tab === 'cases') loadCases();
  if (tab === 'gifts') loadGifts();
  if (tab === 'limited') loadLimited();
}

/* Секундный таймер: показывает, сколько ждать до следующего клика.
   Если куплен автокликер, он сам жмёт монету — видно и анимацию, и прибавку. */
function startGameTick() {
  stopGameTick();
  let sinceSync = 0;
  game.tick = setInterval(async () => {
    if ($('#gameWin').hidden) return stopGameTick();
    const st = game.state;
    if (!st) return;
    if (st.wait > 0) { st.wait -= 1; renderCooldown(); }

    /* Помощник куплен и кулдаун вышел — жмём монету за человека прямо
       сейчас, чтобы работа автокликера была видна, а не «когда-нибудь». */
    if (st.wait <= 0 && hasAuto() && !game.busy) { autoClick(); return; }

    sinceSync += 1;
    if (sinceSync >= 30) {           // подтягиваем начисления и чужие изменения
      sinceSync = 0;
      try {
        const r = await api('/api/game/state');
        game.state = r.state;
        renderGame();
      } catch (_) { /* связь пропала — покажем прежние цифры */ }
    }
  }, 1000);
}

/* Куплен ли автокликер */
function hasAuto() {
  return (game.state?.upgrades || []).some(u => u.kind === 'auto' && u.level > 0);
}

/* Клик рукой помощника. Автокликер считается на сервере (accrueAuto при
   каждом запросе состояния), поэтому здесь НЕ отправляем отдельный «клик»
   — иначе он складывался бы с ручным и баланс рос вдвое быстрее (+12 вместо
   +6). Просто опрашиваем состояние и показываем реальную прибавку autoGain. */
async function autoClick() {
  if (game.busy) return;
  game.busy = true;
  const coin = $('#bigCoin');
  coin.classList.add('is-auto');
  try {
    const r = await api('/api/game/state');
    game.state = r.state;
    const gained = r.state.autoGain || 0;
    if (gained > 0) {
      popCoin('+' + fmtCoins(gained));
      coin.classList.remove('is-hit'); void coin.offsetWidth; coin.classList.add('is-hit');
    }
    renderGame();
  } catch (e) {
    /* Связь пропала — просто ждём следующей секунды */
  } finally {
    game.busy = false;
    setTimeout(() => coin.classList.remove('is-auto'), 400);
    renderCooldown();
  }
}

function stopGameTick() { clearInterval(game.tick); game.tick = null; }

/* ---- Отрисовка ---- */
function renderGame() {
  const st = game.state; if (!st) return;
  $('#gameBalance').textContent = fmtCoins(st.balance);
  $('#gameEarned').textContent = fmtCoins(st.earned);
  $('#gameReward').textContent = '+' + fmtCoins(st.reward);
  $('#gameClicks').textContent = fmtCoins(st.clicks);
  $('#cdText').textContent = st.cooldown;
  renderCooldown();
  renderAutoStatus();
  refreshGiftsTab();
  if (game.tab === 'upgrade') renderUpgrades();
  if (game.tab === 'withdraw') renderWithdraw();
}

/* Состояние автокликера: работает / сломан / офлайн.
   Пока всё в порядке — молчим: пользователю не нужно знать про 30-минутный
   лимит, он узнаёт о нём только когда автокликер сломается. */
function renderAutoStatus() {
  const st = game.state;
  const box = $('#autoStatus');
  if (!box) return;
  if (!hasAuto()) { box.hidden = true; return; }
  if (st.auto_offline) {
    box.hidden = false;
    box.innerHTML = `<div class="autostat autostat--off">Автокликер на паузе: вы офлайн. Откройте мессенджер, чтобы он работал.</div>`;
  } else if (st.auto_broken) {
    box.hidden = false;
    box.innerHTML = `<div class="autostat autostat--broken">
      <span>Автокликер сломан.</span>
      <button class="btn btn--tiny btn--primary" id="btnRepairAuto">Починить за ${fmtCoins(st.auto_repair_cost)}</button>
    </div>`;
    $('#btnRepairAuto').onclick = repairAuto;
  } else {
    box.hidden = true;
  }
}

async function repairAuto() {
  try {
    const r = await api('/api/game/auto-repair', { method: 'POST' });
    game.state = r.state;
    renderGame();
    toast('Автокликер починен', 'ok');
  } catch (e) {
    toast(e.message || 'Не удалось починить', 'error');
  }
}

function renderCooldown() {
  const st = game.state; if (!st) return;
  const coin = $('#bigCoin');
  const locked = st.wait > 0;
  coin.classList.toggle('is-locked', locked);
  coin.disabled = locked || game.busy;
  $('#coinLock').hidden = !locked;
  $('#coinWait').textContent = st.wait;
  const auto = hasAuto();
  $('#clickHint').textContent = locked
    ? (auto ? `Автокликер нажмёт через ${st.wait} с` : `Следующий клик через ${st.wait} с`)
    : (auto ? `Автокликер жмёт за вас: +${fmtCoins(st.reward)} Kotocoin`
            : `Нажми на монету и получи ${fmtCoins(st.reward)} Kotocoin`);
  const pct = locked ? (1 - st.wait / st.cooldown) * 100 : 100;
  $('#cdBar').style.width = Math.max(0, Math.min(100, pct)) + '%';
}

/* Клик по монете */
async function clickCoin() {
  if (game.busy) return;
  const st = game.state;
  if (st && st.wait > 0) return;
  game.busy = true;
  try {
    const r = await api('/api/game/click', { method: 'POST' });
    game.state = r.state;
    popCoin('+' + fmtCoins(r.gain));
    const coin = $('#bigCoin');
    coin.classList.remove('is-hit'); void coin.offsetWidth; coin.classList.add('is-hit');
    renderGame();
  } catch (e) {
    /* Сервер мог отказать из-за кулдауна: покажем актуальное состояние */
    if (e.error === 'CLICK_COOLDOWN') {
      try { game.state = (await api('/api/game/state')).state; renderGame(); } catch (_) {}
    }
    toast(e.message || 'Клик не засчитан', 'error');
  } finally {
    game.busy = false;
    renderCooldown();
  }
}

function popCoin(text) {
  const host = $('#bigCoin');
  const el = document.createElement('span');
  el.className = 'coin-pop';
  el.textContent = text;
  host.appendChild(el);
  setTimeout(() => el.remove(), 950);
}

/* ---- Улучшения ---- */
function renderUpgrades() {
  const st = game.state; if (!st) return;
  const box = $('#upgradeList');
  box.innerHTML = st.upgrades.map(u => {
    const meta = UPG_META[u.kind] || { icon: 'i-upgrade', title: u.kind, sub: '' };
    const maxed = u.level >= u.max;
    const afford = u.cost != null && st.balance >= u.cost;
    /* Разовая покупка (автокликер) — без уровней и точек: он либо есть, либо нет */
    const once = u.max === 1;
    const dots = once ? '' : `<div class="upg__dots">${Array.from({ length: u.max }, (_, i) =>
      `<span class="upg__dot${i < u.level ? ' is-on' : ''}"></span>`).join('')}</div>`;
    const action = maxed
      ? `<span class="upg__max">${once ? 'КУПЛЕНО' : 'МАКС'}</span>`
      : `<span class="upg__cost">${svg('i-coin', 'icon coin-ico')}${fmtCoins(u.cost)}</span>
         <button class="btn btn--tiny${afford ? ' btn--primary' : ''}" data-buy="${esc(u.kind)}"
           ${afford ? '' : 'disabled'}>Купить</button>`;
    const sub = once
      ? (maxed ? esc(meta.subOn || meta.sub) : esc(meta.sub))
      : `${esc(meta.sub)} · уровень ${u.level} из ${u.max}`;
    return `<div class="upg${maxed && once ? ' is-on' : ''}">
      <div class="upg__ico">${svg(meta.icon)}</div>
      <div class="upg__body">
        <div class="upg__title">${esc(meta.title)}</div>
        <div class="upg__sub">${sub}</div>
        ${dots}
      </div>
      <div class="upg__buy">${action}</div>
    </div>`;
  }).join('');

  $$('[data-buy]', box).forEach(b => { b.onclick = () => buyUpgrade(b.dataset.buy); });
}

async function buyUpgrade(kind) {
  try {
    const r = await api('/api/game/upgrade', { method: 'POST', body: { kind } });
    game.state = r.state;
    renderGame();
    const meta = UPG_META[kind];
    toast(`${meta ? meta.title : 'Улучшение'} — уровень ${r.level}`, 'ok');
  } catch (e) { toast(e.message || 'Не удалось купить', 'error'); }
}

/* ---- Вывод ---- */
function renderWithdraw() {
  const st = game.state; if (!st) return;
  $('#wdBalance').textContent = fmtCoins(st.balance);
  const cd = st.withdraw_cd || 0;
  const hint = $('#wdCdHint');
  if (cd > 0) {
    const mins = Math.ceil(cd / 60);
    $('#btnWithdraw').disabled = true;
    const lbl = $('#btnWithdraw span');
    if (lbl) lbl.textContent = `Подождите ${mins} мин`;
    if (hint) { hint.hidden = false; hint.textContent = `Вывод доступен раз в 30 минут. Осталось ~${mins} мин.`; }
  } else {
    $('#btnWithdraw').disabled = game.withdrawing || st.balance < st.limits.min;
    const lbl = $('#btnWithdraw span');
    if (lbl) lbl.textContent = 'Вывести';
    if (hint) hint.hidden = true;
  }
}

async function doWithdraw() {
  const st = game.state; if (!st || game.withdrawing) return;
  const err = $('#wdError');
  const raw = Number($('#wdAmount').value);
  const showErr = (m) => { err.hidden = false; err.textContent = m; };
  err.hidden = true;

  if (!Number.isFinite(raw) || raw <= 0) return showErr('Укажите сумму вывода.');
  const amount = Math.floor(raw);
  if (amount < st.limits.min) return showErr(`Минимум ${st.limits.min} Kotocoin.`);
  if (amount > st.limits.max) return showErr(`Максимум ${fmtCoins(st.limits.max)} Kotocoin.`);
  if (amount > st.balance) return showErr('На игровом балансе столько нет.');

  /* Перевод идёт 5 секунд: показываем полосу и не даём нажать дважды */
  game.withdrawing = true;
  $('#btnWithdraw').disabled = true;
  const prog = $('#wdProgress'), bar = $('#wdBar');
  prog.hidden = false; bar.style.width = '0%';
  $('#wdProgressText').textContent = 'Перевод выполняется…';
  requestAnimationFrame(() => { bar.style.transition = 'width 5s linear'; bar.style.width = '100%'; });

  setTimeout(async () => {
    try {
      const r = await api('/api/game/withdraw', { method: 'POST', body: { amount } });
      game.state = r.state;
      if (state.me) state.me.coins = r.coins;
      $('#wdProgressText').textContent = `Готово: ${fmtCoins(r.amount)} Kotocoin на счёте аккаунта.`;
      $('#wdAmount').value = '';
      renderGame();
      updateCoinsRow();
      toast(`Выведено ${fmtCoins(r.amount)} Kotocoin`, 'ok');
      setTimeout(() => { prog.hidden = true; bar.style.transition = 'none'; bar.style.width = '0%'; }, 2600);
    } catch (e) {
      prog.hidden = true; bar.style.transition = 'none'; bar.style.width = '0%';
      showErr(e.message || 'Не удалось вывести.');
    } finally {
      game.withdrawing = false;
      renderWithdraw();
    }
  }, 5000);
}

/* ---- Окно «Kotocoin» в настройках ---- */
function updateCoinsRow() {
  const sub = $('#coinsRowSub');
  if (sub) sub.textContent = `${fmtCoins(state.me?.coins || 0)} Kotocoin на счёте`;
  updateMyGiftsRow();
}

/* ---- Kotogram Premium: строка в настройках ---- */
function refreshPremiumRow() {
  const sub = $('#premiumRowSub');
  if (sub) sub.hidden = true;
}

/* Окно Kotogram Premium: тарифы, оплата котокоинами, переключатели. */
async function openPremium() {
  openModal('modalPremium');
  $('#premiumBody').innerHTML = `<div class="mop__empty">${esc(t('common.loading'))}</div>`;
  try {
    const { state } = await api('/api/premium');
    premiumState = state;
    renderPremium();
  } catch (e) {
    $('#premiumBody').innerHTML = `<div class="mop__empty">${esc(e.message || 'Не удалось загрузить подписку')}</div>`;
  }
}

let premiumState = null;

function fmtPremiumUntil(until) {
  const d = new Date(until * 1000);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

function renderPremium() {
  const st = premiumState; if (!st) return;
  const body = $('#premiumBody');

  const statusHtml = st.active
    ? `<div class="prem__active">${premiumMark(true, false)}
        <div><div class="prem__active-title">${t('premium.active')}</div>
        <div class="prem__active-sub">${t('premium.until', { date: fmtPremiumUntil(st.until) })}</div></div></div>`
    : `<div class="prem__inactive">${t('premium.inactive')}</div>`;

  const features = [
    ['i-file', 'premium.f1t', 'premium.f1s'],
    ['i-premium', 'premium.f2t', 'premium.f2s'],
    ['i-palette', 'premium.f3t', 'premium.f3s'],
    ['i-clock', 'premium.f4t', 'premium.f4s'],
    ['i-gift', 'premium.f5t', 'premium.f5s'],
    ['i-video', 'premium.f6t', 'premium.f6s'],
    ['i-users', 'premium.f7t', 'premium.f7s'],
    ['i-smile', 'premium.f8t', 'premium.f8s'],
    ['i-bolt', 'premium.f9t', 'premium.f9s'],
    ['i-palette', 'premium.f10t', 'premium.f10s']
  ].map(f => `<div class="prem__feature">
      <div class="prem__feature-ico">${svg(f[0])}</div>
      <div class="prem__feature-body"><div class="prem__feature-title">${esc(t(f[1]))}</div>
      <div class="prem__feature-sub">${esc(t(f[2]))}</div></div></div>`).join('');

  const plans = (st.plans || []).map(pl => {
    const price = fmtCoins(pl.price);
    const orig = pl.original ? `<span class="prem__old">${fmtCoins(pl.original)}</span>` : '';
    const badge = pl.original ? `<span class="prem__discount">-${st.discount.percent}%</span>` : '';
    return `<div class="prem__plan" data-plan="${esc(pl.id)}">
      <div class="prem__plan-top">
        <div class="prem__plan-title">${esc(pl.title)}</div>
        <div class="prem__plan-sub">${esc(pl.sub)}</div>
      </div>
      <div class="prem__plan-price">${svg('i-coin', 'icon coin-ico')}${price}${orig}${badge}</div>
      <button class="btn btn--primary prem__buy" data-buyplan="${esc(pl.id)}">${esc(t('premium.buy'))}</button>
    </div>`;
  }).join('');

  const toggles = `
    <div class="prem__toggle-row">
      <svg class="icon"><use href="#i-palette"/></svg>
      <div class="prem__toggle-body"><div class="prem__toggle-title">${esc(t('premium.nameColor'))}</div>
        <div class="prem__toggle-sub">${esc(t('premium.nameColorSub'))}</div></div>
      <div class="switch ${st.name_color ? 'is-on' : ''}" id="swPremiumNameColor"></div>
    </div>
    <div class="prem__toggle-row">
      <svg class="icon"><use href="#i-clock"/></svg>
      <div class="prem__toggle-body"><div class="prem__toggle-title">${esc(t('premium.lastSeen'))}</div>
        <div class="prem__toggle-sub">${esc(t('premium.lastSeenSub'))}</div></div>
      <div class="switch ${state.me && state.me.privacy_last_seen !== 'nobody' ? 'is-on' : ''}" id="swPremiumLastSeen"></div>
    </div>`;

  body.innerHTML = statusHtml + toggles + `<div class="prem__label">${esc(t('premium.features'))}</div>` + features
    + `<div class="prem__label">${esc(t('premium.plans'))}</div><div class="prem__plans">${plans}</div>
       ${st.discount.enabled ? `<div class="prem__note">${esc(t('premium.discountNote', { n: st.discount.percent }))}</div>` : ''}`;

  $$('[data-buyplan]', body).forEach(b => { b.onclick = () => subscribePremium(b.dataset.buyplan); });
  const nc = $('#swPremiumNameColor');
  if (nc) nc.onclick = () => toggleNameColor();
  const ls = $('#swPremiumLastSeen');
  if (ls) ls.onclick = () => toggleLastSeen();
}

async function subscribePremium(plan) {
  try {
    const r = await api('/api/premium/subscribe', { method: 'POST', body: { plan } });
    premiumState = r.state;
    if (state.me) { state.me.is_premium = r.state.active; state.me.premium_until = r.state.until; state.me.coins = r.coins; }
    renderPremium();
    renderDrawer();
    refreshPremiumRow();
    updateCoinsRow();
    toast(`Kotogram Premium оформлен: ${fmtCoins(r.price)} Kotocoin`, 'ok');
  } catch (e) {
    toast(e.message || 'Не удалось оформить подписку', 'error');
  }
}

async function toggleNameColor() {
  const next = !(premiumState?.name_color);
  try {
    const r = await api('/api/me/premium/name-color', { method: 'POST', body: { on: next } });
    if (state.me) { state.me.premium_name_color = r.user.premium_name_color; }
    premiumState.name_color = r.user.premium_name_color;
    renderDrawer();
    renderChats();
    renderPremium();
  } catch (e) {
    toast(e.message || 'Не удалось изменить настройку', 'error');
  }
}

async function toggleLastSeen() {
  const next = state.me?.privacy_last_seen === 'nobody' ? 'everybody' : 'nobody';
  try {
    state.me = (await api('/api/me', { method: 'PATCH', body: { privacy_last_seen: next } })).user;
    renderPremium();
    toast(next === 'nobody' ? 'Время захода скрыто' : 'Время захода показывается', 'ok');
  } catch (e) {
    toast(e.message || 'Не удалось изменить настройку', 'error');
  }
}

/* Подпись строки «Мои подарки» в настройках */
async function updateMyGiftsRow() {
  const sub = $('#myGiftsSub');
  if (!sub) return;
  try {
    const d = await api('/api/game/gifts');
    sub.textContent = d.total
      ? `${fmtCoins(d.total)} ${plural(d.total, 'подарок', 'подарка', 'подарков')} на ${fmtCoins(d.value)} Kotocoin`
      : 'Подарков нет';
  } catch (_) { /* связь пропала — оставим прежнюю подпись */ }
}

async function openCoins() {
  let data;
  try { data = await api('/api/game/coins'); }
  catch (e) { return toast(e.message || 'Баланс недоступен', 'error'); }
  if (state.me) state.me.coins = data.coins;
  coinsOps = data.ops || [];
  $('#coinsBalance').textContent = fmtCoins(data.coins);
  renderCoinOps('all');
  $$('#coinsTabs .coins__tab').forEach(b => b.classList.toggle('is-active', b.dataset.ops === 'all'));
  updateCoinsRow();
  openModal('modalCoins');
}

let coinsOps = [];

function renderCoinOps(filter) {
  const box = $('#coinsOps');
  /* Приход на счёт аккаунта: вывод из игры и возвраты. Клики и улучшения
     сюда не входят — это внутренний баланс кликера, а не счёт аккаунта. */
  const inKinds = ['withdraw', 'refund-account'];
  let list = coinsOps;
  if (filter === 'in') list = coinsOps.filter(o => inKinds.includes(o.kind) && o.amount > 0);
  if (filter === 'out') list = coinsOps.filter(o => o.amount < 0);

  if (!list.length) {
    box.innerHTML = `<div class="empty" style="padding:34px 16px">
      ${svg('i-coin', 'icon empty__icon coin-ico')}
      <div class="empty__title">Операций пока нет</div>
      <div>Здесь появятся выводы из KotoCLICKER и покупки</div></div>`;
    return;
  }
  box.innerHTML = list.map(o => {
    const meta = OP_META[o.kind] || { icon: 'i-coin', title: 'Операция' };
    const positive = o.amount > 0;
    return `<div class="cop">
      <div class="cop__ico">${svg(meta.icon)}</div>
      <div class="cop__body">
        <div class="cop__title">${esc(o.note || meta.title)}</div>
        <div class="cop__sub">${esc(fmtDateTime(o.at))}</div>
      </div>
      <div class="cop__sum ${positive ? 'cop__sum--in' : 'cop__sum--out'}">
        ${positive ? '+' : '−'}${fmtCoins(Math.abs(o.amount))}
        ${svg('i-coin', 'icon coin-ico')}
      </div></div>`;
  }).join('');
}

/* Разделитель тысяч — числа вида 12 500 читаются легче */
function fmtCoins(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}


/* ---- Чат с ботом ---- */
const isBotChat = (chat) => !!chat && chat.type === 'private' && !!chat.peer_is_bot;

/* ---- Плата за сообщение: кнопка отправки показывает цену ---- */
function syncPaySend(chat) {
  const btn = $('#btnSend');
  if (!btn) return;
  const pay = !!chat && chat.type === 'private' && !isBotChat(chat)
    && chat.peer_msg_privacy === 'pay';
  if (pay) {
    const price = Number(chat.peer_msg_price) || MSG_PRICE_MIN;
    btn.classList.add('send-btn--pay');
    btn.innerHTML = `${svg('i-coin', 'icon coin-ico')}<span>${fmtCoins(price)}</span>`;
    btn.title = t('msgprivacy.payTitle', { price: fmtCoins(price) });
  } else {
    btn.classList.remove('send-btn--pay');
    btn.innerHTML = svg('i-send', 'icon');
    btn.title = t('composer.send');
  }
}

/** Кнопка СТАРТ вместо поля ввода: показывается, пока человек не начал игру. */
function syncBotComposer(chat) {
  const bar = $('#botStart');
  if (!bar) return;
  const isBot = isBotChat(chat);
  /* Диалог начат, если в переписке уже есть хоть одно сообщение */
  const started = state.messages.length > 0;
  bar.hidden = !isBot || started;
  $('#composer').hidden = $('#composer').hidden || (isBot && !started);
}

/** Нажатие СТАРТ: от имени человека уходит «/start», бот отвечает сам. */
function botStart() {
  const chat = state.activeChat;
  if (!isBotChat(chat)) return;
  $('#botStart').hidden = true;
  $('#composer').hidden = false;
  queueOutgoing({ chatId: chat.id, kind: 'text', body: '/start' });
}

/** Кнопки под сообщением бота. */
function botButtonsHtml(m) {
  if (!Array.isArray(m.bot_buttons) || !m.bot_buttons.length) return '';
  return `<div class="botkb">${m.bot_buttons.map(b =>
    `<button class="botkb__btn${b.style === 'primary' ? ' botkb__btn--primary' : ''}"
       data-botbtn="${esc(b.id)}">${svg('i-cursor-tap')}<span>${esc(b.text)}</span></button>`
  ).join('')}</div>`;
}

function handleBotButton(id) {
  if (id === 'play') return openGame();
}

/* ---- Открыть бота из поиска или из окна баланса ---- */
async function openBotChat() {
  try {
    const { chatId } = await api('/api/game/open', { method: 'POST' });
    closeModal();
    await loadChats();
    const chat = state.chats.find(c => c.id === chatId);
    if (chat) openChat(chat);
  } catch (e) { toast(e.message || 'Бот недоступен', 'error'); }
}

/* ---- Кейсы, рулетка и подарки ---- */
const cases = { list: [], spinning: false, last: null };

/** Витрина: цена и все шансы видны до покупки. */
async function loadCases() {
  const box = $('#casesList');
  if (!cases.list.length) {
    try { cases.list = (await api('/api/game/cases')).cases; }
    catch (e) { box.innerHTML = ''; return toast(e.message || 'Кейсы недоступны', 'error'); }
  }
  const bal = game.state?.balance ?? 0;
  box.innerHTML = cases.list.map(c => {
    const drops = c.drops.map(d => {
      const cls = d.chance <= 3 ? ' drop--epic' : d.chance <= 10 ? ' drop--rare' : '';
      /* Подарку — рамка его редкости, чтобы витрина, инвентарь и окно
         дарения показывали один и тот же предмет одинаково. */
      const tcls = (d.kind === 'gift' ? ' ' + tierClass(d.tier) : '') + shineClass(d);
      const art = d.image
        ? `<img src="${esc(d.image)}" alt="" loading="lazy">`
        : svg('i-coin', 'icon');
      const label = d.kind === 'coins' ? `${fmtCoins(d.amount)} коинов` : esc(giftName(d));
      return `<div class="drop${cls}">
        <div class="drop__art${tcls}">${art}</div>
        <div class="drop__label" title="${label}">${label}</div>
        <div class="drop__chance">${d.chance}%</div>
      </div>`;
    }).join('');
    const can = bal >= c.price;
    return `<div class="kase">
      <div class="kase__art"><img src="${esc(c.image)}" alt="" loading="lazy"></div>
      <div class="kase__body">
        <div class="kase__name">${esc(c.name)}</div>
        <div class="kase__price">${svg('i-coin', 'icon coin-ico')}${fmtCoins(c.price)}</div>
        <div class="kase__drops">${drops}</div>
        <button class="btn btn--primary kase__go" data-case="${esc(c.id)}" ${can ? '' : 'disabled'}>
          ${can ? 'Открыть за ' + fmtCoins(c.price) : 'Не хватает ' + fmtCoins(c.price - bal)}
        </button>
      </div>
    </div>`;
  }).join('');
  $$('[data-case]', box).forEach(b => { b.onclick = () => spinCase(b.dataset.case); });
}

/**
 * Открытие кейса. Приз определяет СЕРВЕР — здесь только показ.
 * Лента останавливается ровно на присланном результате: анимация
 * подстраивается под ответ, а не наоборот.
 */
async function spinCase(caseId) {
  if (cases.spinning) return;
  const box = cases.list.find(c => c.id === caseId);
  if (!box) return;

  cases.spinning = true;
  let res;
  try {
    res = await api('/api/game/case/open', { method: 'POST', body: { caseId } });
  } catch (e) {
    cases.spinning = false;
    return toast(e.message || 'Не удалось открыть кейс', 'error');
  }
  game.state = res.state;
  cases.last = { caseId, result: res.result };

  $('#roulTitle').textContent = box.name;
  $('#roulResult').hidden = true;
  $('#btnRoulAgain').hidden = true;
  $('#btnRoulOk').hidden = true;
  $('#roulWin').hidden = false;

  await runRoulette(box, res.result);

  showPrize(box, res.result);
  renderGame();
  loadCases();
  cases.spinning = false;
}

/* Лента призов: длинная случайная полоса, в нужной позиции — выпавший приз */
function runRoulette(box, result) {
  return new Promise(resolve => {
    const track = $('#roulTrack');
    const CELL = 104, GAP = 8, STEP = CELL + GAP;
    const WIN = 44;                       // на какой ячейке остановимся

    /* Ячейки набираем по реальным шансам — лента выглядит правдоподобно */
    const pool = [];
    for (const d of box.drops) for (let i = 0; i < Math.max(1, Math.round(d.chance / 2)); i++) pool.push(d);
    const pick = () => pool[Math.floor(Math.random() * pool.length)];

    const cellHtml = (d) => {
      const cls = d.chance <= 3 ? ' rcell--epic' : d.chance <= 10 ? ' rcell--rare' : '';
      const tcls = (d.kind === 'gift' ? ' ' + tierClass(d.tier) : '') + shineClass(d);
      const art = d.image ? `<img src="${esc(d.image)}" alt="">` : svg('i-coin', 'icon');
      const label = d.kind === 'coins' ? `${fmtCoins(d.amount)}` : esc(giftName(d));
      return `<div class="rcell${cls}${tcls}">${art}<div class="rcell__label">${label}</div></div>`;
    };

    const cells = [];
    for (let i = 0; i < 60; i++) cells.push(i === WIN ? winnerDrop(box, result) : pick());
    track.innerHTML = cells.map(cellHtml).join('');

    /* Сдвиг: центр выигрышной ячейки под указателем, плюс небольшой разброс,
       чтобы остановка не выглядела всегда одинаково */
    const strip = $('#roulStrip').clientWidth;
    const jitter = (Math.random() - 0.5) * (CELL * 0.5);
    const shift = WIN * STEP + CELL / 2 - strip / 2 + jitter;

    track.style.transition = 'none';
    track.style.transform = 'translateX(0)';
    void track.offsetWidth;                       // сброс, иначе анимация не стартует
    track.style.transition = 'transform 4.2s cubic-bezier(.12,.66,.16,1)';
    track.style.transform = `translateX(${-shift}px)`;

    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    track.addEventListener('transitionend', finish, { once: true });
    setTimeout(finish, 4500);                     // страховка, если событие не придёт
  });
}

/* Ячейка с настоящим выигрышем */
function winnerDrop(box, result) {
  return box.drops.find(d => result.kind === 'coins'
    ? (d.kind === 'coins' && d.amount === result.amount)
    : (d.kind === 'gift' && d.gift === result.gift)) || box.drops[0];
}

function showPrize(box, r) {
  $('#roulPrize').innerHTML = r.image
    ? `<img src="${esc(r.image)}" alt="">`
    : svg('i-coin', 'icon');
  /* Ценный подарок подсвечиваем рамкой его редкости */
  $('#roulPrize').className = 'roul__prize'
    + (r.kind === 'gift' && r.tier ? ' ' + tierClass(r.tier) : '')
    + shineClass(r);
  $('#roulName').textContent = r.kind === 'coins'
    ? `+${fmtCoins(r.amount)} Kotocoin`
    : giftName(r);
  $('#roulChance').textContent = `Шанс выпадения: ${r.chance}%`;

  const act = $('#roulActions');
  if (r.kind === 'gift') {
    /* Подарок: либо в профиль, либо сразу в монеты */
    act.innerHTML = `
      <button class="btn btn--ghost" id="btnPrizeSell">Продать за ${fmtCoins(r.sell)}</button>
      <button class="btn btn--primary" id="btnPrizeKeep">Забрать в профиль</button>`;
    $('#btnPrizeKeep').onclick = () => { toast(`${giftName(r)} — в вашем профиле`, 'ok'); closeRoulette(); };
    $('#btnPrizeSell').onclick = async () => {
      try {
        const out = await api('/api/game/gifts/sell', { method: 'POST', body: { itemId: r.itemId } });
        game.state = out.state;
        if (state.me && typeof out.coins === 'number') state.me.coins = out.coins;
        renderGame(); loadCases(); updateCoinsRow();
        toast(`Продано за ${fmtCoins(out.amount)} Kotocoin`, 'ok');
        closeRoulette();
      } catch (e) { toast(e.message || t('gift.sellFail'), 'error'); }
    };
  } else {
    act.innerHTML = '';
  }
  $('#roulResult').hidden = false;
  $('#btnRoulAgain').hidden = false;
  $('#btnRoulOk').hidden = r.kind === 'gift';    // у подарка свои кнопки
}

function closeRoulette() {
  $('#roulWin').hidden = true;
  const track = $('#roulTrack');
  track.style.transition = 'none';
  track.style.transform = 'translateX(0)';
  refreshGiftsTab();
}

/* ---- Подарки в игре ---- */
async function loadGifts() {
  const box = $('#giftsList');
  let data;
  try { data = await api('/api/game/gifts'); }
  catch (e) { return toast(e.message || t('gift.shopFail'), 'error'); }

  refreshGiftsTab(data.total);
  if (!data.list.length) {
    box.innerHTML = `<div class="gifts-empty">${svg('i-gift', 'icon')}
      <div class="gifts-empty__title">${t('gift.none')}</div>
      <div class="gifts-empty__sub">${t('gift.noneCases')}</div></div>`;
    return;
  }
  box.innerHTML = `<div class="giftbox__sum">
      <span>${t('gift.total', { n: `<b>${fmtCoins(data.total)}</b>` })}</span>
      <span>${t('gift.worth', { sum: `<b>${fmtCoins(data.value)}</b>` })}</span>
    </div>
    <div class="gifts-grid">${data.list.map(g => `
      <div class="gitem ${tierClass(g.tier)}">
        <div class="gitem__art${shineClass(g)}">
          ${giftMediaHtml(g)}
          ${g.count > 1 ? `<span class="gitem__count">${g.count}</span>` : ''}
        </div>
        <div class="gitem__name">${esc(giftName(g))}</div>
        <div class="gitem__sell">${svg('i-coin', 'icon coin-ico')}${t('gift.perItem', { sum: fmtCoins(g.sell) })}</div>
        <div class="gitem__btns">
          <button class="btn btn--tiny" data-sell-one="${esc(g.items[0].id)}">${t('gift.sell')}</button>
          ${g.count > 1 ? `<button class="btn btn--tiny" data-sell-all="${esc(g.gift)}">${t('gift.sellAll', { n: g.count })}</button>` : ''}
        </div>
      </div>`).join('')}</div>`;

  $$('[data-sell-one]', box).forEach(b => { b.onclick = () => sellGift({ itemId: b.dataset.sellOne }); });
  $$('[data-sell-all]', box).forEach(b => { b.onclick = () => sellGift({ giftId: b.dataset.sellAll, all: true }); });
}

async function sellGift(body) {
  try {
    const out = await api('/api/game/gifts/sell', { method: 'POST', body });
    game.state = out.state;
    if (state.me && typeof out.coins === 'number') state.me.coins = out.coins;
    renderGame(); loadGifts(); loadCases();
    updateCoinsRow();
    toast(t('gift.sold', { sum: fmtCoins(out.amount) }), 'ok');
  } catch (e) { toast(e.message || t('gift.sellFail'), 'error'); }
}

function refreshGiftsTab(total) {
  const el = $('#giftsTabCount');
  if (!el) return;
  const n = total != null ? total : (game.state?.gifts || 0);
  el.textContent = fmtCoins(n);
  el.hidden = !n;
}

/* ---- Категория ограниченных подарков ---- */
let limitedState = null;
let limitedTick = null;   // таймер живёт отдельно — не на объекте состояния

async function loadLimited() {
  const box = $('#limitedBody');
  if (!box) return;
  try {
    const { shop } = await api('/api/game/limited');
    limitedState = shop;
    renderLimited();
    startLimitedTick();
  } catch (e) {
    box.innerHTML = `<div class="gsoon"><div class="gsoon__title">Не удалось загрузить</div><div class="gsoon__sub">${esc(e.message || '')}</div></div>`;
  }
}

function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function renderLimited() {
  const box = $('#limitedBody');
  if (!box) return;
  const shop = limitedState;
  if (!shop) return;

  /* Вход закрыт */
  if (!shop.access) {
    $('#limitedLock').hidden = false;
    box.innerHTML = `<div class="limited">
      <div class="limited__lock">${svg('i-lock', 'icon')}</div>
      <div class="limited__title">${esc(t('game.auctionClosed'))}</div>
      <div class="limited__sub">${esc(t('game.auctionClosedSub', { cost: fmtCoins(shop.pass_cost) }))}</div>
      <button class="btn btn--primary" id="btnLimitedPass">${esc(t('game.auctionOpen', { cost: fmtCoins(shop.pass_cost) }))}</button>
    </div>`;
    $('#btnLimitedPass').onclick = unlockLimitedPass;
    return;
  }

  $('#limitedLock').hidden = true;

  const lot = shop.lot;
  if (!lot) {
    box.innerHTML = `<div class="gsoon"><div class="gsoon__title">${esc(t('game.auctionEmpty'))}</div><div class="gsoon__sub">${esc(t('game.auctionEmptySub'))}</div></div>`;
    return;
  }

  const soldOut = lot.stock <= 0;
  box.innerHTML = `<div class="limited">
    <div class="limited__head">
      <div class="limited__lot-art">${lot.animated ? `<video src="${esc(lot.image)}" autoplay muted loop playsinline></video>` : `<img src="${esc(lot.image)}" alt="">`}</div>
      <div class="limited__lot-body">
        <div class="limited__lot-name">${esc(giftName(lot))}</div>
        <div class="limited__stock ${soldOut ? 'is-empty' : ''}">${esc(t('game.auctionStock'))} <b>${lot.stock}</b> / ${lot.maxStock}</div>
      </div>
      <div class="limited__timer" id="limitedTimer">${fmtClock(lot.endsIn)}</div>
    </div>
    <div class="limited__price">${svg('i-coin', 'icon coin-ico')}${fmtCoins(lot.price)}</div>
    ${soldOut
      ? `<div class="limited__sold">${esc(t('game.auctionSoldOut'))}</div>`
      : `<button class="btn btn--primary btn--block" id="btnLimitedBuy">${esc(t('game.auctionBuy'))}</button>`}
  </div>`;
  if (!soldOut) $('#btnLimitedBuy').onclick = buyLimited;
}

/* Живое обновление таймера и стока. Один интервал, без накопления. */
function startLimitedTick() {
  clearInterval(limitedTick);
  limitedTick = setInterval(async () => {
    if ($('#gameWin').hidden || game.tab !== 'limited') return;
    try {
      const { shop } = await api('/api/game/limited');
      limitedState = shop;
      renderLimited();
    } catch (_) { /* связь пропала — покажем прежнее */ }
  }, 1000);
}

async function unlockLimitedPass() {
  try {
    const r = await api('/api/game/limited/pass', { method: 'POST' });
    limitedState = r.shop;
    if (state.me) state.me.coins = r.coins;
    updateCoinsRow();
    renderLimited();
    toast(t('game.auctionOpened'), 'ok');
  } catch (e) { toast(e.message || 'Не удалось открыть', 'error'); }
}

async function buyLimited() {
  try {
    const r = await api('/api/game/limited/buy', { method: 'POST' });
    game.state = r.state;
    limitedState.lot = r.lot;
    refreshGiftsTab();
    renderLimited();
    renderGame();
    toast(`Куплено: ${fmtCoins(r.price)} Kotocoin`, 'ok');
  } catch (e) { toast(e.message || 'Не удалось купить', 'error'); }
}

/* ---- Подарки в профиле: кнопка под «Написать сообщение» ---- */
async function openUserGifts(userId, name) {
  const mine = userId === state.me?.id;
  let data;
  try {
    /* Свои подарки берём личным маршрутом: там есть id предметов,
       без которых нечего продавать. */
    data = await api(mine ? '/api/game/gifts' : `/api/users/${userId}/gifts`);
  } catch (e) { return toast(e.message || t('gift.shopFail'), 'error'); }

  $('#giftsTitle').textContent = mine
    ? t('gift.mine')
    : t('gift.ofUser', { name: (name || '').trim() });
  /* Общая стоимость — только в своём списке (см. /api/users/:id/gifts:
     чужому сервер её и не присылает). */
  $('#giftsSummary').innerHTML = data.total
    ? `<span>${t('gift.total', { n: `<b>${fmtCoins(data.total)}</b>` })}</span>` +
      (mine ? `<span>${t('gift.worth', { sum: `<b>${fmtCoins(data.value)}</b>` })}</span>` : '')
    : '';

  /* Кнопка дарения нужна только в своём списке: чужой инвентарь —
     витрина, а не пункт отправки. */
  $('#btnGiftsSend').hidden = !mine;

  const grid = $('#giftsGrid');
  if (!data.list.length) {
    grid.innerHTML = `<div class="gifts-empty">${svg('i-gift', 'icon')}
      <div class="gifts-empty__title">${t('gift.none')}</div>
      <div class="gifts-empty__sub">${mine
        ? t('gift.noneMineSub')
        : t('gift.noneOtherSub')}</div></div>`;
  } else {
    grid.innerHTML = `<div class="gifts-grid">${data.list.map(g => `
      <div class="gitem ${tierClass(g.tier)}">
        <div class="gitem__art${shineClass(g)}">
          ${giftMediaHtml(g)}
          ${g.count > 1 ? `<span class="gitem__count">${g.count}</span>` : ''}
        </div>
        <div class="gitem__name">${esc(giftName(g))}</div>
        ${/* Цена продажи — сведения личные: показываем только в своём
             инвентаре. В чужом профиле подарок виден, его стоимость нет. */
          mine ? `<div class="gitem__sell">${svg('i-coin', 'icon coin-ico')}${fmtCoins(g.sell)}</div>` : ''}
        ${mine && g.items ? `<div class="gitem__btns">
          <button class="btn btn--tiny" data-gsell="${esc(g.items[0].id)}">${t('gift.sell')}</button>
          ${g.count > 1 ? `<button class="btn btn--tiny" data-gsell-all="${esc(g.gift)}">${t('gift.sellAll', { n: g.count })}</button>` : ''}
        </div>` : ''}
      </div>`).join('')}</div>`;

    /* Продажа прямо из профиля: список обновляем на месте */
    const resell = async (body) => {
      try {
        const out = await api('/api/game/gifts/sell', { method: 'POST', body });
        game.state = out.state;
        if (state.me && typeof out.coins === 'number') state.me.coins = out.coins;
        toast(t('gift.sold', { sum: fmtCoins(out.amount) }), 'ok');
        openUserGifts(userId, name);
        updateMyGiftsRow();
        updateCoinsRow();
        if (!$('#gameWin').hidden) { renderGame(); loadGifts(); loadCases(); }
      } catch (e) { toast(e.message || t('gift.sellFail'), 'error'); }
    };
    $$('[data-gsell]', grid).forEach(b => { b.onclick = () => resell({ itemId: b.dataset.gsell }); });
    $$('[data-gsell-all]', grid).forEach(b => { b.onclick = () => resell({ giftId: b.dataset.gsellAll, all: true }); });
  }
  openModal('modalGifts');
}

function bindCases() {
  $('#btnRoulClose').onclick = closeRoulette;
  $('#btnRoulOk').onclick = closeRoulette;
  $('#btnRoulAgain').onclick = () => {
    const id = cases.last?.caseId;
    if (!id) return closeRoulette();
    $('#roulWin').hidden = true;
    spinCase(id);
  };
  /* Рулетку не закрываем на Escape во время вращения: приз уже начислен,
     но человек должен его увидеть. */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#roulWin').hidden && !cases.spinning) closeRoulette();
  });
}

/* ---- Дарение подарков ---- */
const gsend = { who: 'other', to: null, gift: null, catalog: [], noteMax: 100, busy: false, timer: null, count: 1 };

/** Рамка по стоимости: чем дороже подарок, тем заметнее. */
/* ------------------------------------------------------------------ */
/*  АКТИВНЫЕ СЕАНСЫ                                                     */
/*  Список устройств, вошедших в аккаунт. Завершение чужого сеанса      */
/*  всегда переспрашивает: это необратимое действие.                    */
/* ------------------------------------------------------------------ */

/* Сведения о своём устройстве. В Electron берём настоящее имя машины,
   в обычном браузере честно говорим, что это браузер. */
async function deviceInfo() {
  try {
    const d = await window.kotogram?.device?.();
    if (d && d.name) return d;
  } catch (_) {}
  return {
    name: 'Браузер', platform: 'unknown', arch: '',
    app: 'Kotogram Web', version: ''
  };
}

const SESS_ICON = { win32: 'i-monitor', darwin: 'i-monitor', linux: 'i-monitor' };
const SESS_MOD = { darwin: ' sdev--mac', linux: ' sdev--linux' };

/* Название системы пишем словом: «win32» в интерфейсе выглядит как ошибка */
function platformLabel(p) {
  return ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' })[p] || '';
}

/* Строка «Kotogram Desktop 1.0.2 x64» — как в списке устройств Telegram */
function sessAppLine(s) {
  return [s.app, s.version, s.arch].filter(Boolean).join(' ');
}

/* Нижняя строка: система, адрес и время последней активности.
   Города здесь нет намеренно — определить его нечем, а выдумывать нельзя. */
function sessMetaLine(s) {
  const parts = [];
  const sys = platformLabel(s.platform);
  if (sys) parts.push(sys);
  if (s.ip) parts.push(s.ip === '127.0.0.1' ? t('sess.thisComputer') : s.ip);
  const when = s.current ? t('sess.now') : sessWhen(s.lastSeen);
  if (when) parts.push(when);
  return parts.join(' · ');
}

/* Сегодняшнее время показываем часами, прошлое — датой */
function sessWhen(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? fmtTime(ts) : fmtDate(ts);
}

function sessCard(s, withKill) {
  const mod = SESS_MOD[s.platform] || '';
  const kill = withKill
    ? `<button class="sdev__kill" data-sesskill="${esc(s.sid)}"
         aria-label="${esc(t('sess.end'))}" title="${esc(t('sess.end'))}">
         ${svg('i-close', 'icon')}</button>`
    : '';
  return `<div class="sdev${mod}">
    <div class="sdev__ico">${svg(SESS_ICON[s.platform] || 'i-monitor', 'icon')}</div>
    <div class="sdev__body">
      <div class="sdev__name">${esc(s.name)}</div>
      <div class="sdev__app">${esc(sessAppLine(s))}</div>
      <div class="sdev__meta">${esc(sessMetaLine(s))}</div>
    </div>
    ${kill}
  </div>`;
}

async function openSessions() {
  openModal('modalSessions');
  await loadSessions();
}

async function loadSessions() {
  let data;
  try { data = await api('/api/auth/sessions'); }
  catch (e) { return toast(e.message || t('sess.fail'), 'error'); }

  const all = data.sessions || [];
  const me = all.find(s => s.current);
  const others = all.filter(s => !s.current);

  $('#sessCurrent').innerHTML = me ? sessCard(me, false) : '';

  /* Кнопку «завершить все» показываем, только если есть что завершать */
  const has = others.length > 0;
  $('#btnSessKillAll').hidden = !has;
  $('#sessKillNote').hidden = !has;
  $('#sessOthersLabel').hidden = !has;

  $('#sessList').innerHTML = has
    ? others.map(s => sessCard(s, true)).join('')
    : `<div class="sess__empty">${t('sess.noOthers')}</div>`;

  $$('[data-sesskill]', $('#sessList')).forEach(b => {
    b.onclick = () => {
      const s = others.find(x => x.sid === b.dataset.sesskill);
      if (s) askEndSession(s);
    };
  });
}

/* Завершение чужого сеанса — только после подтверждения */
function askEndSession(s) {
  confirmDialog({
    title: t('sess.endTitle'),
    text: t('sess.endText', { name: s.name }),
    okText: t('sess.end'),
    danger: true,
    onOk: async () => {
      try {
        await api(`/api/auth/sessions/${encodeURIComponent(s.sid)}/revoke`, { method: 'POST' });
        toast(t('sess.ended', { name: s.name }), 'ok');
        loadSessions();
      } catch (e) { toast(e.message || t('sess.fail'), 'error'); }
    }
  });
}

function askEndAllSessions() {
  confirmDialog({
    title: t('sess.endAllTitle'),
    text: t('sess.endAllText'),
    okText: t('sess.endOthersShort'),
    danger: true,
    onOk: async () => {
      try {
        const r = await api('/api/auth/sessions/revoke-others', { method: 'POST' });
        toast(t('sess.endedAll', { n: r.revoked || 0 }), 'ok');
        loadSessions();
      } catch (e) { toast(e.message || t('sess.fail'), 'error'); }
    }
  });
}

/* Переименование этого устройства */
function askRenameDevice() {
  const input = $('#sessNameInput');
  input.value = $('#sessCurrent .sdev__name')?.textContent || '';
  openModal('modalSessRename');
  setTimeout(() => input.focus(), 40);

  const save = async () => {
    const v = input.value.trim();
    if (!v) return toast(t('sess.nameEmpty'), 'error');
    try {
      await api('/api/auth/sessions/rename', { method: 'POST', body: { name: v } });
      closeModal();
      openModal('modalSessions');
      toast(t('sess.renamed'), 'ok');
      loadSessions();
    } catch (e) { toast(e.message || t('sess.fail'), 'error'); }
  };
  $('#btnSessRenameOk').onclick = save;
  input.onkeydown = (e) => { if (e.key === 'Enter') save(); };
  $('#btnSessRenameNo').onclick = () => { closeModal(); openModal('modalSessions'); };
}

/* Нас выгнали с другого устройства: сокет уже разорван, поэтому просто
   сообщаем и возвращаем на экран входа — держать мёртвый интерфейс нельзя. */
function onSessionRevoked() {
  try { Session.clear(); } catch (_) {}
  toast(t('sess.kickedText'), 'error');
  setTimeout(() => location.reload(), 2500);
}

function bindSessions() {
  const row = $('#rowSessions');
  if (row) row.onclick = openSessions;
  const kill = $('#btnSessKillAll');
  if (kill) kill.onclick = askEndAllSessions;
  const rn = $('#btnSessRename');
  if (rn) rn.onclick = askRenameDevice;
}

/* ==================================================================== */
/*  КОТОКОИН-РЕАКЦИИ НА ПОСТЫ КАНАЛА                                    */
/*  Подписчик отправляет автору поста от 1 до 10 000 Kotocoin со СЧЁТА  */
/*  АККАУНТА (не с игрового баланса кликера).                           */
/* ==================================================================== */
const CREACT_MIN = 1;
const CREACT_MAX = 10000;

const creact = { msgId: null, chat: null, value: 50, busy: false };

/* Перерисовка строки реакций поста: монета плюс обычные реакции.
   Отдельная функция нужна и сокету, и локальному обновлению. */
function redrawReactions(id) {
  const m = state.messages.find(x => x.id === id);
  const msgEl = $(`.msg[data-id="${id}"]`);
  if (!m || !msgEl) return;
  const coin = m.channel_post ? coinReactBtn(m) : '';
  const rest = reactionsInner(m);
  let box = $('.reactions', msgEl);
  if (!coin && !rest) { box?.remove(); return; }
  if (!box) {
    box = document.createElement('div');
    box.className = 'reactions';
    $('.bubble', msgEl).appendChild(box);
  }
  box.innerHTML = coin + rest;
  bindReactionButtons(box);
}

/* Обработчики на кнопки реакций внутри контейнера */
function bindReactionButtons(root = document) {
  $$('.reaction', root).forEach(el => el.onclick = (ev) => {
    ev.stopPropagation();
    state.socket?.emit('message:react', { id: el.dataset.react, emoji: el.dataset.emoji });
  });
  $$('[data-coinreact]', root).forEach(el => el.onclick = (ev) => {
    ev.stopPropagation();
    openCoinReact(el.dataset.coinreact);
  });
}

/* Ползунок красится до текущего значения: заливка считается в процентах */
function crxPaint() {
  const range = $('#crxRange');
  const pct = ((creact.value - CREACT_MIN) / (CREACT_MAX - CREACT_MIN)) * 100;
  range.style.setProperty('--crx-fill', pct.toFixed(2) + '%');
  $('#crxBubbleValue').textContent = fmtCoins(creact.value);
  $('#crxSendValue').textContent = fmtCoins(creact.value);
  /* Пузырь едет вместе с бегунком: 22 px — его ширина, поэтому края
     не должны вылезать за дорожку. */
  const w = range.clientWidth || 1;
  const shift = (pct / 100) * (w - 22) + 11 - w / 2;
  $('#crxBubble').style.transform = `translateX(${shift.toFixed(1)}px)`;
}

function crxSet(v, fromInput = false) {
  let n = Math.floor(Number(v));
  if (!Number.isFinite(n)) n = CREACT_MIN;
  n = Math.min(CREACT_MAX, Math.max(CREACT_MIN, n));
  creact.value = n;
  $('#crxRange').value = String(n);
  if (!fromInput) $('#crxAmount').value = String(n);
  $('#crxErr').hidden = true;
  crxPaint();
}

async function openCoinReact(msgId) {
  const m = state.messages.find(x => x.id === msgId);
  const chat = state.activeChat;
  if (!m || !chat || chat.type !== 'channel') return;
  /* Владелец своему каналу не платит: деньги и так его */
  if (chat.owner_id === state.me?.id) return toast(t('creact.own'), 'info');
  if (!chat.role) return toast(t('creact.subscribe'), 'info');

  creact.msgId = msgId; creact.chat = chat; creact.busy = false;

  /* Баланс берём с сервера: в памяти он мог устареть после трат */
  try {
    const d = await api('/api/game/coins');
    if (state.me) state.me.coins = d.coins;
  } catch (_) { /* офлайн — покажем то, что знаем */ }

  const coins = state.me?.coins || 0;
  $('#crxBalance').textContent = fmtCoins(coins);
  $('#crxLimits').textContent = t('creact.limits', { min: CREACT_MIN, max: fmtCoins(CREACT_MAX) });
  $('#crxText').innerHTML = t('creact.text', { channel: `<b>${esc(chatDisplayName(chat))}</b>` });
  $('#crxErr').hidden = true;
  $('#crxSend').disabled = false;

  openModal('modalCoinReact');
  /* Стартовая сумма — 50, но не больше того, что есть на счёте */
  crxSet(Math.max(CREACT_MIN, Math.min(50, coins || CREACT_MIN)));
  requestAnimationFrame(crxPaint);
}

async function sendCoinReact() {
  if (creact.busy || !creact.msgId) return;
  const err = $('#crxErr');
  const amount = creact.value;
  const coins = state.me?.coins || 0;
  if (amount > coins) {
    err.hidden = false;
    err.textContent = t('creact.notEnough', { n: fmtCoins(amount - coins) });
    return;
  }
  creact.busy = true;
  $('#crxSend').disabled = true;
  try {
    const r = await api(`/api/messages/${creact.msgId}/coin-react`, {
      method: 'POST', body: { amount }
    });
    if (state.me) state.me.coins = r.coins;
    const m = state.messages.find(x => x.id === creact.msgId);
    if (m) m.coin_react = r.summary;
    redrawReactions(creact.msgId);
    updateCoinsRow();
    closeModal();
    toast(t('creact.sent', { n: fmtCoins(amount) }), 'ok');
  } catch (e) {
    err.hidden = false;
    err.textContent = e.message || t('creact.fail');
  } finally {
    creact.busy = false;
    $('#crxSend').disabled = false;
  }
}

function bindCoinReact() {
  const range = $('#crxRange');
  if (!range) return;
  range.oninput = () => crxSet(range.value);
  const amount = $('#crxAmount');
  amount.oninput = () => {
    const clean = amount.value.replace(/\D+/g, '').slice(0, 5);
    if (clean !== amount.value) amount.value = clean;
    if (!clean) return;
    crxSet(clean, true);
  };
  amount.onblur = () => crxSet(amount.value);
  $('#crxSend').onclick = sendCoinReact;
}

/* ==================================================================== */
/*  МОНЕТИЗАЦИЯ КАНАЛА (только владелец)                                */
/* ==================================================================== */
const monet = { chatId: null, stats: null, busy: false };

async function openMonet(chatId) {
  monet.chatId = chatId; monet.stats = null; monet.busy = false;
  $('#monetBody').innerHTML = `<div class="mop__empty">${esc(t('common.loading'))}</div>`;
  openModal('modalMonet');
  await loadMonet(chatId);
}

async function loadMonet(chatId) {
  try {
    const { stats } = await api(`/api/channels/${chatId}/stats`);
    monet.stats = stats;
    renderMonet();
  } catch (e) {
    $('#monetBody').innerHTML = `<div class="mop__empty">${esc(e.message || t('monet.fail'))}</div>`;
  }
}

/* Стрелка тренда: вверх, вниз или без изменений */
function trendHtml(tr) {
  const dir = tr?.dir || 0;
  const cls = dir > 0 ? 'up' : dir < 0 ? 'down' : 'flat';
  const sign = dir > 0 ? '+' : '';
  const text = dir === 0 ? t('monet.flat') : `${sign}${tr.percent}%`;
  return `<span class="mcard__trend mcard__trend--${cls}">${esc(text)}</span>`;
}

function renderMonet() {
  const st = monet.stats; if (!st) return;
  const lim = st.limits;
  $('#monetBody').innerHTML = `
    <div class="monet__hero">
      <div class="monet__ring">${svg('i-coin', 'icon')}</div>
      <div>
        <div class="monet__sum">${fmtCoins(st.coins)}</div>
        <div class="monet__sum-sub">${esc(t('monet.available'))}</div>
      </div>
    </div>

    <div class="monet__cards">
      <div class="mcard">
        <div class="mcard__label">${esc(t('monet.views'))}</div>
        <div class="mcard__value">${fmtCoins(st.views)}${trendHtml(st.trendViews)}</div>
      </div>
      <div class="mcard">
        <div class="mcard__label">${esc(t('monet.earned'))}</div>
        <div class="mcard__value">${fmtCoins(st.earned)}${trendHtml(st.trendCoins)}</div>
      </div>
      <div class="mcard">
        <div class="mcard__label">${esc(t('monet.subs'))}</div>
        <div class="mcard__value">${fmtCoins(st.subscribers)}</div>
      </div>
      <div class="mcard">
        <div class="mcard__label">${esc(t('monet.withdrawn'))}</div>
        <div class="mcard__value">${fmtCoins(st.withdrawn)}</div>
      </div>
    </div>

    <div class="mchart">
      <div class="mchart__head">
        <div class="mchart__legend">
          <span class="mchart__key mchart__key--views"><i></i>${esc(t('monet.views'))}</span>
          <span class="mchart__key mchart__key--coins"><i></i>${esc(t('monet.income'))}</span>
        </div>
      </div>
      <div class="mchart__plot" id="monetPlot"></div>
    </div>

    <div class="modal__label">${esc(t('monet.withdraw'))}</div>
    <div class="wd">
      <div class="wd__row">
        <span>${esc(t('monet.available'))}</span>
        <span class="wd__value">${svg('i-coin', 'icon coin-ico')}${fmtCoins(st.coins)}</span>
      </div>
      <input class="field" id="monetAmount" type="text" inputmode="numeric" maxlength="6"
             autocomplete="off" placeholder="${esc(t('monet.amountPh', { min: lim.min, max: fmtCoins(lim.max) }))}">
      <div class="wd__err" id="monetErr" hidden></div>
      <button class="btn btn--primary btn--wide" id="btnMonetWithdraw">
        ${svg('i-withdraw')}<span>${esc(t('monet.withdrawBtn'))}</span>
      </button>
      <div class="wd__progress" id="monetProgress" hidden>
        <div class="wd__progress-bar"><i id="monetBar"></i></div>
        <div class="wd__progress-text" id="monetProgressText"></div>
      </div>
    </div>

    <div class="modal__label" style="margin-top:18px">${esc(t('monet.history'))}</div>
    ${st.ops.length ? st.ops.map(monetOpHtml).join('')
      : `<div class="mop__empty">${esc(t('monet.noOps'))}</div>`}`;

  renderMonetChart();
  $('#btnMonetWithdraw').onclick = doMonetWithdraw;
  const amount = $('#monetAmount');
  amount.oninput = () => {
    const clean = amount.value.replace(/\D+/g, '').slice(0, 6);
    if (clean !== amount.value) amount.value = clean;
  };
}

function monetOpHtml(o) {
  const income = o.amount > 0;
  return `<div class="mop">
    <div class="mop__ico">${svg(income ? 'i-coin' : 'i-withdraw', 'icon')}</div>
    <div class="mop__body">
      <div class="mop__title">${esc(income ? t('monet.opDonate') : t('monet.opWithdraw'))}</div>
      <div class="mop__sub">${esc(o.note || '')} · ${esc(fmtDate(o.at))} ${esc(fmtTime(o.at))}</div>
    </div>
    <div class="mop__sum ${income ? 'mop__sum--in' : 'mop__sum--out'}">
      ${income ? '+' : '-'}${fmtCoins(Math.abs(o.amount))}</div>
  </div>`;
}

/* График монетизации: две линии — просмотры и доход. Рисуем сами,
   без внешних библиотек, как и остальные графики в проекте. */
function renderMonetChart() {
  const box = $('#monetPlot');
  const pts = monet.stats?.series || [];
  const W = 760, H = 168, padL = 40, padR = 40, padT = 12, padB = 22;

  if (pts.length < 2) {
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <text class="mchart__empty" x="${W / 2}" y="${H / 2}" text-anchor="middle">${esc(t('monet.noData'))}</text></svg>`;
    return;
  }

  const maxV = Math.max(1, ...pts.map(p => p.views));
  const maxC = Math.max(1, ...pts.map(p => p.coins));
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const xAt = (i) => padL + (innerW * i) / (pts.length - 1);
  const yV = (v) => padT + innerH - (innerH * v) / maxV;
  const yC = (v) => padT + innerH - (innerH * v) / maxC;

  const line = (get, y) => pts.map((p, i) => `${i ? 'L' : 'M'}${xAt(i).toFixed(1)},${y(get(p)).toFixed(1)}`).join(' ');
  const area = (get, y) =>
    `${line(get, y)} L${xAt(pts.length - 1).toFixed(1)},${padT + innerH} L${padL},${padT + innerH} Z`;

  let grid = '';
  for (let i = 0; i <= 3; i++) {
    const y = padT + (innerH * i) / 3;
    grid += `<line class="mchart__grid" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"/>`;
    grid += `<text class="mchart__axis" x="${padL - 6}" y="${y + 3.5}" text-anchor="end">${Math.round(maxV - (maxV * i) / 3)}</text>`;
    grid += `<text class="mchart__axis" x="${W - padR + 6}" y="${y + 3.5}">${Math.round(maxC - (maxC * i) / 3)}</text>`;
  }

  const last = pts[pts.length - 1];
  const dayLabel = (ts) => new Date(ts * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });

  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    ${grid}
    <path class="mchart__area" fill="var(--accent)" d="${area(p => p.views, yV)}"/>
    <path class="mchart__line mchart__line--views" d="${line(p => p.views, yV)}"/>
    <path class="mchart__line mchart__line--coins" d="${line(p => p.coins, yC)}"/>
    <circle class="mchart__dot" fill="var(--accent)" cx="${xAt(pts.length - 1)}" cy="${yV(last.views)}"/>
    <circle class="mchart__dot" fill="#F0B429" cx="${xAt(pts.length - 1)}" cy="${yC(last.coins)}"/>
    <text class="mchart__axis" x="${padL}" y="${H - 6}">${esc(dayLabel(pts[0].at))}</text>
    <text class="mchart__axis" x="${W - padR}" y="${H - 6}" text-anchor="end">${esc(dayLabel(last.at))}</text>
  </svg>`;
}

/* Вывод дохода канала: деньги приходят на счёт аккаунта через 5 секунд */
function doMonetWithdraw() {
  const st = monet.stats;
  if (!st || monet.busy) return;
  const err = $('#monetErr');
  const showErr = (m) => { err.hidden = false; err.textContent = m; };
  err.hidden = true;

  const raw = $('#monetAmount').value.trim();
  if (!/^\d{1,9}$/.test(raw)) return showErr(t('monet.errAmount'));
  const amount = Math.floor(Number(raw));
  if (amount < st.limits.min) return showErr(t('monet.errMin', { n: fmtCoins(st.limits.min) }));
  if (amount > st.limits.max) return showErr(t('monet.errMax', { n: fmtCoins(st.limits.max) }));
  if (amount > st.coins) return showErr(t('monet.errBalance'));

  monet.busy = true;
  $('#btnMonetWithdraw').disabled = true;
  const prog = $('#monetProgress'), bar = $('#monetBar');
  prog.hidden = false; bar.style.transition = 'none'; bar.style.width = '0%';
  $('#monetProgressText').textContent = t('monet.inProgress');
  requestAnimationFrame(() => {
    bar.style.transition = `width ${st.limits.delay}s linear`;
    bar.style.width = '100%';
  });

  const chatId = monet.chatId;
  setTimeout(async () => {
    try {
      const r = await api(`/api/channels/${chatId}/withdraw`, { method: 'POST', body: { amount } });
      if (state.me) state.me.coins = r.coins;
      monet.stats = r.stats;
      toast(t('monet.done', { n: fmtCoins(r.amount) }), 'ok');
      updateCoinsRow();
      renderMonet();
    } catch (e) {
      prog.hidden = true;
      showErr(e.message || t('monet.fail'));
    } finally {
      monet.busy = false;
      const btn = $('#btnMonetWithdraw');
      if (btn) btn.disabled = false;
    }
  }, st.limits.delay * 1000);
}

function tierClass(tier) { return `tier tier--${tier || 'common'}`; }
/* Блеск подарка: признак приходит с сервера полем shine. */
function shineClass(g) { return g && g.shine ? ' shine' : ''; }
/* Имя подарка с учётом языка: в английском интерфейсе берём name_en. */
function giftName(g) {
  if (!g) return '';
  return (I18N && I18N.get() === 'en' && g.name_en) ? g.name_en : (g.name || '');
}
/* Картинка подарка: статичная — <img>, анимированное видео — <video autoplay loop>. */
function giftMediaHtml(g) {
  if (!g) return '';
  if (g.animated) return `<video src="${esc(g.image)}" autoplay muted loop playsinline></video>`;
  return `<img src="${esc(g.image)}" alt="" loading="lazy">`;
}

async function openGiftSend(presetUser) {
  gsend.to = null; gsend.gift = null; gsend.busy = false; gsend.count = 1;
  gsend.who = presetUser ? 'other' : 'other';
  if (!gsend.catalog.length) {
    try {
      const d = await api('/api/gifts/catalog');
      gsend.catalog = d.gifts || [];
      gsend.noteMax = d.noteMax || 100;
    } catch (e) { return toast(e.message || t('gift.shopFail'), 'error'); }
  }
  $('#gsNote').value = '';
  $('#gsNote').maxLength = gsend.noteMax;
  $('#gsNoteLeft').textContent = gsend.noteMax;
  $('#gsErr').hidden = true;

  /* Пришли из профиля конкретного человека — шаг выбора получателя пропускаем */
  if (presetUser && presetUser.id && presetUser.id !== state.me?.id) {
    gsend.to = presetUser;
    gsStep(2);
  } else {
    gsSetWho(presetUser?.id === state.me?.id ? 'self' : 'other');
    gsStep(1);
  }
  openModal('modalGiftSend');
}

function gsStep(n) {
  $('#gsStep1').hidden = n !== 1;
  $('#gsStep2').hidden = n !== 2;
  $('#gsStep3').hidden = n !== 3;
  if (n === 2) {
    $('#gsToName').textContent = gsend.to
      ? (gsend.to.id === state.me?.id ? t('gift.toSelf') : gsend.to.display_name)
      : t('gift.recipient');
    renderGiftShop();
  }
  if (n === 3) renderGiftConfirm();
}

function gsSetWho(who) {
  gsend.who = who;
  $$('[data-gswho]').forEach(b => b.classList.toggle('is-active', b.dataset.gswho === who));
  $('#gsPickBox').hidden = who === 'self';
  $('#gsSelfCard').hidden = who !== 'self';

  if (who === 'self') {
    const me = state.me || {};
    $('#gsSelfCard').innerHTML = `
      <div class="avatar" style="background:${esc(me.avatar_color || '#3390EC')}">${avatarInner(me)}</div>
      <div class="gperson__body">
        <div class="gperson__name">${esc(me.display_name || '')}</div>
        <div class="gperson__sub">${t('gift.selfSub')}</div>
      </div>
      <button class="btn btn--primary btn--tiny" id="gsSelfGo">${t('gift.selfGo')}</button>`;
    $('#gsSelfGo').onclick = () => { gsend.to = { ...me }; gsStep(2); };
  } else {
    loadRecipients('');
  }
}

/** Кому дарить: контакты плюс поиск строго по юзернейму. */
async function loadRecipients(q) {
  const box = $('#gsPeople');
  let d;
  try { d = await api('/api/gifts/recipients?q=' + encodeURIComponent(q || '')); }
  catch (e) { box.innerHTML = ''; return; }

  const row = (u) => `
    <button class="gperson" data-gsuser="${esc(u.id)}">
      <div class="avatar" style="background:${esc(u.avatar_color)}">${avatarInner(u)}</div>
      <div class="gperson__body">
        <div class="gperson__name">${esc(u.display_name)}</div>
        <div class="gperson__sub">@${esc(u.username)}</div>
      </div>
      <svg class="icon"><use href="#i-chevron"/></svg>
    </button>`;

  const parts = [];
  if (d.contacts.length) {
    parts.push(`<div class="modal__label">${t('gift.contacts')}</div>`);
    parts.push(d.contacts.map(row).join(''));
  }
  if (d.found.length) {
    parts.push(`<div class="modal__label">${t('gift.foundBy')}</div>`);
    parts.push(d.found.map(row).join(''));
  }
  if (!parts.length) {
    parts.push(`<div class="empty" style="padding:30px 12px">
      ${svg('i-search', 'icon empty__icon')}
      <div class="empty__title">${t('gift.nobody')}</div>
      <div>${q ? t('gift.checkName') : t('gift.addContacts')}</div></div>`);
  }
  box.innerHTML = parts.join('');

  const all = [...(d.contacts || []), ...(d.found || [])];
  $$('[data-gsuser]', box).forEach(b => {
    b.onclick = () => {
      gsend.to = all.find(u => u.id === b.dataset.gsuser) || null;
      if (gsend.to) gsStep(2);
    };
  });
}

/** Магазин: цена подарка и сколько за него дадут при продаже. */
function renderGiftShop() {
  const bal = state.me?.coins ?? 0;
  $('#gsShop').innerHTML = gsend.catalog.map(g => `
    <div class="gshop__item ${tierClass(g.tier)}" data-gsgift="${esc(g.gift)}">
      <div class="gshop__art${shineClass(g)}">${giftMediaHtml(g)}</div>
      <div class="gshop__name">${esc(giftName(g))}</div>
      <div class="gshop__price">${svg('i-coin', 'icon coin-ico')}${fmtCoins(g.price)}</div>
    </div>`).join('');

  $$('[data-gsgift]', $('#gsShop')).forEach(el => {
    el.onclick = () => {
      gsend.gift = gsend.catalog.find(g => g.gift === el.dataset.gsgift) || null;
      if (gsend.gift) gsStep(3);
    };
  });
  if (bal < Math.min(...gsend.catalog.map(g => g.price))) {
    toast(t('gift.lowCoins'), 'error');
  }
}

function renderGiftConfirm() {
  const g = gsend.gift, to = gsend.to;
  if (!g || !to) return gsStep(1);
  const self = to.id === state.me?.id;
  const count = Math.max(1, Math.min(50, Math.floor(Number(gsend.count) || 1)));
  gsend.count = count;
  $('#gsPrize').className = 'gsend__prize' + shineClass(g);
  $('#gsPrize').innerHTML = `
    ${giftMediaHtml(g)}
    <div class="gsend__prize-name">${esc(giftName(g))}</div>
    <div class="gsend__prize-to">${self ? t('gift.toSelf') : t('gift.willGet', { name: esc(to.display_name) })}</div>`;

  const total = g.price * count;
  const bal = state.me?.coins ?? 0;
  const enough = bal >= total;
  $('#gsPay').innerHTML = `
    <span>${t('gift.payFrom')}</span>
    <b>${svg('i-coin', 'icon coin-ico')}${fmtCoins(total)}</b>
    ${count > 1 ? `<span class="gsend__pay-count">${count} × ${fmtCoins(g.price)}</span>` : ''}`;
  const btn = $('#gsConfirm');
  btn.disabled = !enough || gsend.busy;
  btn.textContent = enough
    ? t('gift.giveFor', { sum: fmtCoins(total) })
    : t('gift.notEnough', { sum: fmtCoins(total - bal) });
  $('#gsErr').hidden = true;
}

async function confirmGiftSend() {
  const g = gsend.gift, to = gsend.to;
  if (!g || !to || gsend.busy) return;
  gsend.busy = true;
  const btn = $('#gsConfirm');
  btn.disabled = true;
  const err = $('#gsErr');
  err.hidden = true;
  try {
    const out = await api('/api/gifts/send', {
      method: 'POST',
      body: { userId: to.id, giftId: g.gift, note: $('#gsNote').value.trim(), count: gsend.count }
    });
    game.state = out.state;
    /* Счёт аккаунта уменьшился — обновляем его во всех местах сразу */
    if (state.me && typeof out.coins === 'number') state.me.coins = out.coins;
    const cb = $('#coinsBalance');
    if (cb && typeof out.coins === 'number') cb.textContent = fmtCoins(out.coins);
    closeModal();
    toast(out.self
      ? (out.count > 1 ? `${esc(giftName(g))} × ${out.count} — теперь у вас` : t('gift.nowYours', { name: giftName(g) }))
      : (out.count > 1 ? `${esc(giftName(g))} × ${out.count} отправлено для ${esc(to.display_name)}` : t('gift.sentTo', { name: giftName(g), user: to.display_name })), 'ok');
    /* Обновляем всё, что показывает подарки и баланс */
    updateCoinsRow();
    updateMyGiftsRow();
    if (!$('#gameWin').hidden) { renderGame(); loadGifts(); loadCases(); }
  } catch (e) {
    err.textContent = e.message || t('gift.sendFail');
    err.hidden = false;
  } finally {
    gsend.busy = false;
    renderGiftConfirm();
  }
}

/** Пришёл подарок: показываем плашку и обновляем профиль. */
function onGiftReceived(d) {
  if (!d || !d.gift) return;
  const host = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<div class="giftpop${shineClass(d.gift)}">
    <img src="${esc(d.gift.image)}" alt="">
    <div class="giftpop__body">
      <div class="giftpop__title">${t('gift.gotTitle', { name: esc(giftName(d.gift)) })}</div>
      <div class="giftpop__sub">${t('gift.gotFrom', { user: esc(d.from?.username || '') })}</div>
      ${d.note ? `<div class="giftpop__note">${esc(d.note)}</div>` : ''}
    </div></div>`;
  host.appendChild(el);
  setTimeout(() => el.remove(), 7000);

  notifySound();
  /* Системное уведомление рабочего стола — как для сообщений */
  try {
    window.kotogram?.notify?.show({
      title: t('gift.newTitle'),
      body: t('gift.newBody', { user: d.from?.username || '', name: giftName(d.gift) })
        + (d.note ? ' — ' + d.note : '')
    });
  } catch (_) {}

  updateMyGiftsRow();
  if (!$('#gameWin').hidden) loadGifts();
}

function bindGiftSend() {
  $$('[data-gswho]').forEach(b => { b.onclick = () => gsSetWho(b.dataset.gswho); });
  $('#gsBack').onclick = () => (gsend.to && gsend.to.id !== state.me?.id && gsendFromProfile)
    ? closeModal() : gsStep(1);
  $('#gsBack2').onclick = () => gsStep(2);
  $('#gsConfirm').onclick = confirmGiftSend;
  /* Количество подарков: от 1 до 50, кнопками и вручную */
  const gsSyncCount = (v) => {
    let n = Math.floor(Number(v));
    if (!Number.isFinite(n) || n < 1) n = 1;
    n = Math.min(50, n);
    gsend.count = n;
    $('#gsCount').value = String(n);
    renderGiftConfirm();
  };
  $('#gsCountMinus').onclick = () => gsSyncCount((gsend.count || 1) - 1);
  $('#gsCountPlus').onclick = () => gsSyncCount((gsend.count || 1) + 1);
  $('#gsCount').oninput = (e) => {
    const clean = e.target.value.replace(/\D+/g, '').slice(0, 2);
    if (clean !== e.target.value) e.target.value = clean;
    if (clean) gsSyncCount(clean);
  };
  $('#gsCount').onblur = () => gsSyncCount($('#gsCount').value || 1);
  $('#gsNote').oninput = (e) => {
    $('#gsNoteLeft').textContent = gsend.noteMax - e.target.value.length;
  };
  /* Поиск получателя с задержкой, чтобы не дёргать сервер на каждую букву */
  $('#gsSearch').oninput = (e) => {
    clearTimeout(gsend.timer);
    const q = e.target.value.trim();
    gsend.timer = setTimeout(() => loadRecipients(q), 260);
  };
  $('#rowGiftSend').onclick = () => { gsendFromProfile = false; openGiftSend(null); };
  $('#btnGiftsSend').onclick = () => { gsendFromProfile = false; openGiftSend(null); };
}
let gsendFromProfile = false;

function bindGame() {
  $('#btnGameClose').onclick = closeGame;
  bindCases();
  bindGiftSend();
  bindSessions();
  bindCoinReact();
  bindPins();
  $$('#gameTabs .game__tab').forEach(b => { b.onclick = () => switchGameTab(b.dataset.gtab); });
  $('#bigCoin').onclick = clickCoin;
  $('#btnWithdraw').onclick = doWithdraw;

  $$('#coinsTabs .coins__tab').forEach(b => {
    b.onclick = () => {
      $$('#coinsTabs .coins__tab').forEach(x => x.classList.toggle('is-active', x === b));
      renderCoinOps(b.dataset.ops);
    };
  });
  $('#btnCoinsPlay').onclick = () => { closeModal(); openGame(); };
  $('#rowCoins').onclick = openCoins;
  $('#rowPremium').onclick = openPremium;
  /* Свои подарки: тот же просмотр, что и у чужих, но с продажей */
  $('#rowMyGifts').onclick = () => openUserGifts(state.me?.id, state.me?.display_name);

  /* Быстрые суммы вывода */
  $$('[data-wd]').forEach(b => {
    b.onclick = () => {
      const st = game.state; if (!st) return;
      const v = b.dataset.wd;
      $('#wdAmount').value = v === 'all' ? Math.min(st.balance, st.limits.max) : v;
      $('#wdError').hidden = true;
    };
  });

  /* Кнопка СТАРТ и кнопки под сообщениями бота */
  const start = $('#botStart');
  if (start) start.onclick = botStart;
  $('#messages').addEventListener('click', (e) => {
    const b = e.target.closest('[data-botbtn]');
    if (b) { e.preventDefault(); handleBotButton(b.dataset.botbtn); }
  });

  /* Escape закрывает игру */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#gameWin').hidden) closeGame();
  });
}

async function openAdmin() {
  /* Права подтверждает сервер: если он ответит 404, панель не откроется */
  try { await api('/api/admin/stats'); }
  catch { return toast(t('common.error') || 'Недоступно', 'error'); }

  $('#adminPanel').hidden = false;
  animateGreeting();
  switchAdminTab('stats');
  startAdminLive();
}

function closeAdmin() {
  $('#adminPanel').hidden = true;
  stopAdminLive();
}

/* ---- Приветствие: имя проявляется по буквам ---- */
function animateGreeting() {
  const me = state.me;
  const av = $('#adminGreetAvatar');
  av.style.background = me.avatar ? 'transparent' : (me.avatar_color || 'var(--accent)');
  av.innerHTML = me.avatar
    ? `<img src="${esc(me.avatar)}" alt="">`
    : esc(initials(me.display_name));

  const name = '@' + me.username;
  $('#adminGreetName').innerHTML = [...name]
    .map((ch, i) => `<span class="ch" style="animation-delay:${(0.16 + i * 0.035).toFixed(3)}s">${esc(ch)}</span>`)
    .join('');
}

function switchAdminTab(tab) {
  admin.tab = tab;
  $$('#adminTabs .admin__tab').forEach(b => b.classList.toggle('is-active', b.dataset.tab === tab));
  $$('.admin__page').forEach(p => p.classList.toggle('is-active', p.dataset.page === tab));
  if (tab === 'logs') loadLogs();
  if (tab === 'tools') loadAdminUsers();
  if (tab === 'verify') loadVerifyTargets();
  if (tab === 'economy') tickEconomy();
  if (tab === 'discounts') loadDiscount();
  if (tab === 'auction') loadAuction();
  if (tab === 'create') loadCreateGifts();
}

/* ---- Скидка на Premium: владелец включает и задаёт процент (1–100) ---- */
async function loadDiscount() {
  try {
    const { discount } = await api('/api/admin/discount');
    $('#swDiscount').classList.toggle('is-on', !!discount.enabled);
    $('#discountPercent').value = discount.percent || '';
    $('#discountHint').textContent = discount.enabled
      ? t('admin.discountHintOn', { n: discount.percent })
      : t('admin.discountHintOff');
  } catch (e) { toast(e.message, 'error'); }
}

async function saveDiscount() {
  const enabled = $('#swDiscount').classList.contains('is-on');
  const percent = Number($('#discountPercent').value);
  if (enabled && (!Number.isInteger(percent) || percent < 1 || percent > 100)) {
    return toast(t('admin.discountBadPercent'), 'error');
  }
  try {
    const { discount } = await api('/api/admin/discount', { method: 'POST', body: { enabled, percent } });
    $('#discountHint').textContent = discount.enabled
      ? t('admin.discountHintOn', { n: discount.percent })
      : t('admin.discountHintOff');
    toast(t('admin.discountSaved'), 'ok');
  } catch (e) { toast(e.message, 'error'); }
}

/* ---- Аукцион: владелец выставляет подарок ---- */
let auctionAdmin = { gifts: [], lot: null, tick: null };

async function loadAuction() {
  try {
    const d = await api('/api/admin/auction');
    auctionAdmin.gifts = d.gifts || [];
    auctionAdmin.lot = d.lot || null;

    const sel = $('#selAuctionGift');
    sel.innerHTML = auctionAdmin.gifts.map(g =>
      `<option value="${esc(g.gift)}">${esc(giftName(g))} · ${fmtCoins(g.price)} Kotocoin</option>`).join('');
    if (!auctionAdmin.gifts.length) {
      sel.innerHTML = `<option value="">${esc(t('gift.none'))}</option>`;
      sel.disabled = true;
    }

    const lim = d.limits || {};
    const hint = $('#auctionHint');
    if (hint) hint.textContent = t('admin.auctionHint', {
      min: fmtCoins(lim.priceMin || 10000), max: fmtCoins(lim.priceMax || 10000000)
    });

    renderAuctionCurrent();
    startAuctionTick();
  } catch (e) { toast(e.message, 'error'); }
}

function renderAuctionCurrent() {
  const box = $('#auctionCurrentBody');
  if (!box) return;
  const lot = auctionAdmin.lot;
  if (!lot) {
    box.innerHTML = `<div class="auction-empty">${svg('i-gift', 'icon')}<div>${esc(t('admin.auctionEmpty'))}</div></div>`;
    return;
  }
  const endsAt = Math.floor(Date.now() / 1000) + Math.max(0, Number(lot.endsIn) || 0);
  box.innerHTML = `
    <div class="auction-lot">
      <div class="auction-lot__art">${lot.image ? (lot.animated ? `<video src="${esc(lot.image)}" autoplay muted loop playsinline></video>` : `<img src="${esc(lot.image)}" alt="">`) : svg('i-gift', 'icon')}</div>
      <div class="auction-lot__body">
        <div class="auction-lot__name">${esc(lot.name)}</div>
        <div class="auction-lot__stock">${esc(t('admin.auctionStock'))}: <b>${lot.stock}</b> / ${lot.maxStock}</div>
        <div class="auction-lot__price">${svg('i-coin', 'icon coin-ico')}${fmtCoins(lot.price)}</div>
        <div class="auction-lot__timer" data-auctimer="${endsAt}">${gaCountdown(endsAt)}</div>
      </div>
    </div>`;
}

function startAuctionTick() {
  clearInterval(auctionAdmin.tick);
  auctionAdmin.tick = setInterval(() => {
    const el = $('[data-auctimer]');
    if (!el) return;
    const endsAt = Number(el.dataset.endsAt);
    if (!endsAt) return;
    const left = endsAt - Math.floor(Date.now() / 1000);
    if (left <= 0) {
      /* Лот истёк — перечитываем состояние */
      clearInterval(auctionAdmin.tick);
      loadAuction();
      return;
    }
    el.textContent = gaCountdown(endsAt);
  }, 1000);
}

async function submitAuction() {
  const giftId = $('#selAuctionGift').value;
  const stock = Number($('#inpAuctionStock').value);
  const price = Number($('#inpAuctionPrice').value);
  try {
    const { lot } = await api('/api/admin/auction/set', { method: 'POST', body: { giftId, stock, price } });
    auctionAdmin.lot = lot;
    renderAuctionCurrent();
    toast(t('admin.auctionSetDone'), 'ok');
  } catch (e) { toast(e.message, 'error'); }
}

/* ---- Создание подарка (владелец) ---- */
const giftCreate = { type: 'image', url: null, kind: null, busy: false };
let giftCreateListCache = [];

async function loadCreateGifts() {
  try {
    const { gifts } = await api('/api/admin/gifts');
    giftCreateListCache = gifts || [];
    const box = $('#giftCreateList');
    if (!gifts.length) {
      box.innerHTML = `<div class="giftcreate-empty">${esc(t('admin.createEmpty'))}</div>`;
      return;
    }
    box.innerHTML = gifts.map(g => `
      <div class="giftcreate__list-item">
        <div class="giftcreate__thumb">${giftMediaHtml(g)}</div>
        <div class="giftcreate__list-body">
          <div class="giftcreate__list-name">${esc(giftName(g))}</div>
          <div class="giftcreate__list-price">${svg('i-coin', 'icon coin-ico')}${fmtCoins(g.price)}</div>
        </div>
        <button class="btn btn--ghost btn--tiny" data-giftdel="${esc(g.gift)}">${esc(t('admin.createDelete'))}</button>
      </div>`).join('');

    $$('[data-giftdel]', box).forEach(b => {
      b.onclick = () => deleteGiftCreate(b.dataset.giftdel);
    });
  } catch (e) { toast(e.message, 'error'); }
}

/* Удаление созданного подарка: переспрашиваем, убираем из витрины,
   а купившим возвращаем 80% стоимости (комиссия 20%). */
function deleteGiftCreate(giftId) {
  const g = (giftCreateListCache || []).find(x => x.gift === giftId);
  confirmDialog({
    title: t('admin.createDeleteTitle'),
    text: t('admin.createDeleteText', { name: giftName(g) }),
    okText: t('admin.createDelete'), danger: true,
    onOk: async () => {
      try {
        const r = await api(`/api/admin/gifts/${giftId}`, { method: 'DELETE' });
        /* Сбрасываем кэш витрины — при следующем открытии каталог перечитается */
        gsend.catalog = [];
        toast(t('admin.createDeleted', { n: r.refundedUsers || 0 }), 'ok');
        loadCreateGifts();
      } catch (e) { toast(e.message, 'error'); }
    }
  });
}

function setGiftCreateType(type) {
  giftCreate.type = type;
  $$('#adminPanel [data-gctype]').forEach(b =>
    b.classList.toggle('is-active', b.dataset.gctype === type));
  /* При смене типа сбрасываем файл */
  clearGiftCreateFile();
}

function clearGiftCreateFile() {
  giftCreate.url = null; giftCreate.kind = null;
  $('#giftCreateFile').value = '';
  $('#giftCreatePreview').hidden = true;
  $('#giftCreateMedia').innerHTML = '';
}

async function pickGiftCreateFile(file) {
  /* Принимаем фото (png/jpg/webp/gif) или видео (mp4/webm/gif/webp) */
  const mime = (file.type || '').toLowerCase();
  const isVideo = mime.startsWith('video/');
  const isImage = mime.startsWith('image/');
  if (!isVideo && !isImage) {
    return toast(t('admin.createBadFormat'), 'error');
  }
  /* Большое фото автоматически ужимаем до разумного размера */
  let upload = file;
  if (isImage && !/gif/i.test(mime)) {
    const smaller = await downscaleImage(file, 512);
    if (smaller) upload = smaller;
  }
  try {
    const r = await uploadGiftMedia(upload);
    giftCreate.url = r.url;
    giftCreate.kind = r.kind;   // 'image' | 'video'
    $('#giftCreatePreview').hidden = false;
    $('#giftCreateMedia').innerHTML = r.kind === 'video'
      ? `<video src="${esc(r.url)}" autoplay muted loop playsinline></video>`
      : `<img src="${esc(r.url)}" alt="">`;
  } catch (e) { toast(e.message || t('admin.createUploadFail'), 'error'); }
}

/* Ужимаем фото до maxSide px по большей стороне через canvas.
   JPEG остаётся JPEG, остальные форматы пережимаются в PNG (сохраняя прозрачность).
   Возвращает Blob/File с подходящим расширением, либо null, если сжать не удалось. */
function downscaleImage(file, maxSide = 512) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) return resolve(null);
      if (w <= maxSide && h <= maxSide) return resolve(null);   // уже небольшое
      const scale = Math.min(maxSide / w, maxSide / h);
      const cw = Math.max(1, Math.round(w * scale));
      const ch = Math.max(1, Math.round(h * scale));
      const c = document.createElement('canvas');
      c.width = cw; c.height = ch;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0, cw, ch);
      const isJpeg = /jpe?g/i.test(file.type);
      const outType = isJpeg ? 'image/jpeg' : 'image/png';
      const outExt = isJpeg ? '.jpg' : '.png';
      c.toBlob((blob) => {
        if (!blob) return resolve(null);
        /* Если пережатие не дало выигрыша — оставляем оригинал */
        if (blob.size >= file.size) return resolve(null);
        const name = (file.name || 'image').replace(/\.[^.]+$/, '') + outExt;
        resolve(new File([blob], name, { type: outType }));
      }, outType, isJpeg ? 0.85 : undefined);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

/* Простая загрузка медиа подарка через /api/upload (без прогресса) */
function uploadGiftMedia(file) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    const token = Session.get();
    if (token) xhr.setRequestHeader('X-Session', token);
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) resolve(data);
      else reject(new Error(data.message || 'Не удалось загрузить файл'));
    };
    xhr.onerror = () => reject(new Error('Проблема с доступом к серверу'));
    xhr.send(fd);
  });
}

async function publishGiftCreate() {
  if (giftCreate.busy) return;
  const name = $('#giftCreateName').value.trim();
  const price = Number($('#giftCreatePrice').value);
  if (!giftCreate.url) return toast(t('admin.createNeedFile'), 'error');
  if (!name) return toast(t('admin.createNeedName'), 'error');
  giftCreate.busy = true;
  try {
    await api('/api/admin/gifts', { method: 'POST', body: {
      name, sell: price, image: giftCreate.url, kind: giftCreate.kind
    } });
    $('#giftCreateName').value = '';
    $('#giftCreatePrice').value = '100';
    clearGiftCreateFile();
    toast(t('admin.createDone'), 'ok');
    loadCreateGifts();
  } catch (e) { toast(e.message, 'error'); }
  finally { giftCreate.busy = false; }
}

/* ---- Живое обновление: график идёт сам, без перезагрузки страницы ---- */
function startAdminLive() {
  stopAdminLive();
  tickAdmin();                                   // первая точка сразу
  admin.timer = setInterval(tickAdmin, 5000);    // круглосуточно, пока панель открыта
  refreshXray();
}

function stopAdminLive() {
  clearInterval(admin.timer); admin.timer = null;
}

async function tickAdmin() {
  if ($('#adminPanel').hidden) return stopAdminLive();
  try {
    const data = await api('/api/admin/stats');
    const st = data.stats;
    const score = admin.xray ? admin.xray.score : 100;

    admin.history.push({ t: Date.now(), users: st.users, online: st.online, score });
    if (admin.history.length > HISTORY_MAX) admin.history.shift();

    renderStatCards(st, data);
    renderChart();
    renderAttempts(data.attempts || []);
    /* Экономика идёт тем же тиком: график живой, без перезагрузки */
    tickEconomy();
  } catch (e) {
    /* Панель не должна «падать» из-за одного неудачного опроса */
    console.warn('[admin] опрос не удался:', e.message);
  }
}

function renderStatCards(st, data) {
  const prev = admin.history.length > 1 ? admin.history[admin.history.length - 2] : null;
  const delta = (cur, was) => {
    if (was === null || was === undefined || cur === was) return '';
    const d = cur - was;
    return `<span class="${d > 0 ? 'is-up' : 'is-down'}">${d > 0 ? '+' : ''}${d}</span>`;
  };
  $('#statUsers').textContent = st.users;
  $('#statUsersDelta').innerHTML = prev ? delta(st.users, prev.users) : '';
  $('#statOnline').textContent = st.online;
  $('#statOnlineDelta').innerHTML = prev ? delta(st.online, prev.online) : '';

  const x = admin.xray;
  const score = x ? x.score : 100;
  const scoreEl = $('#statScore');
  scoreEl.textContent = score + '%';
  scoreEl.className = 'acard__value ' +
    (score >= 90 ? 'acard__value--ok' : score >= 60 ? 'acard__value--warn' : 'acard__value--bad');
  $('#statScoreHint').textContent = t('admin.xrayChecked') + ': ' + (x ? x.checked : '—');

  const hack = $('#statHack');
  const map = {
    clean: ['admin.xrayClean', 'acard__value--ok'],
    warning: ['admin.xrayWarn', 'acard__value--warn'],
    compromised: ['admin.xrayBad', 'acard__value--bad'],
    unknown: ['admin.xrayUnknown', '']
  };
  const [key, cls] = map[x ? x.status : 'unknown'];
  hack.textContent = t(key);
  hack.className = 'acard__value acard__value--sm ' + cls;
  $('#statHackHint').textContent = x ? x.message : '';

  if (data) {
    $('#chartClock').textContent = new Date((data.serverTime || 0) * 1000)
      .toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
}

/* ---- График: рисуем сами, без внешних библиотек ---- */
function renderChart() {
  const box = $('#chartPlot');
  const pts = admin.history;
  const W = 800, H = 210, padL = 38, padR = 16, padT = 14, padB = 24;

  if (pts.length < 2) {
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <text class="achart__empty" x="${W / 2}" y="${H / 2}" text-anchor="middle">Сбор данных…</text></svg>`;
    return;
  }

  const maxUsers = Math.max(4, ...pts.map(p => Math.max(p.users, p.online)));
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const xAt = (i) => padL + (innerW * i) / (pts.length - 1);
  const yUsers = (v) => padT + innerH - (innerH * v) / maxUsers;
  const yScore = (v) => padT + innerH - (innerH * v) / 100;

  const line = (get, y) => pts.map((p, i) => `${i ? 'L' : 'M'}${xAt(i).toFixed(1)},${y(get(p)).toFixed(1)}`).join(' ');
  const area = (get, y) =>
    `${line(get, y)} L${xAt(pts.length - 1).toFixed(1)},${padT + innerH} L${padL},${padT + innerH} Z`;

  /* Горизонтальная сетка и подписи слева */
  let grid = '';
  for (let i = 0; i <= 4; i++) {
    const y = padT + (innerH * i) / 4;
    const val = Math.round(maxUsers - (maxUsers * i) / 4);
    grid += `<line class="achart__grid" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"/>`;
    grid += `<text class="achart__axis" x="${padL - 7}" y="${y + 3.5}" text-anchor="end">${val}</text>`;
  }

  /* Куда смотрит стрелка: сравниваем последнюю точку с предыдущей */
  const last = pts[pts.length - 1], prev = pts[pts.length - 2];
  const dir = last.online === prev.online ? 0 : (last.online > prev.online ? 1 : -1);
  const arrowY = yUsers(last.online);
  const arrow = dir === 0 ? '' :
    `<text class="achart__arrow ${dir > 0 ? 'achart__arrow--up' : 'achart__arrow--down'}"
       x="${xAt(pts.length - 1) + 9}" y="${arrowY + (dir > 0 ? -6 : 12)}">${dir > 0 ? '▲' : '▼'}</text>`;

  const tFirst = new Date(pts[0].t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const tLast = new Date(last.t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    ${grid}
    <path class="achart__area" fill="var(--accent)" d="${area(p => p.users, yUsers)}"/>
    <path class="achart__line achart__line--users" d="${line(p => p.users, yUsers)}"/>
    <path class="achart__line achart__line--online" d="${line(p => p.online, yUsers)}"/>
    <path class="achart__line achart__line--score" d="${line(p => p.score, yScore)}"/>
    <circle class="achart__head-dot" fill="var(--accent)" cx="${xAt(pts.length - 1)}" cy="${yUsers(last.users)}"/>
    <circle class="achart__head-dot" fill="var(--success)" cx="${xAt(pts.length - 1)}" cy="${yUsers(last.online)}"/>
    ${arrow}
    <text class="achart__axis" x="${padL}" y="${H - 7}">${tFirst}</text>
    <text class="achart__axis" x="${W - padR}" y="${H - 7}" text-anchor="end">${tLast}</text>
  </svg>`;
}

/* ---- Вторая статистика: экономика котокоинов ---- */
/* Живёт по тем же правилам, что и основной график: опрос каждые 5 секунд,
   без перезагрузки страницы, круглосуточно пока панель открыта. */
async function tickEconomy() {
  if ($('#adminPanel').hidden) return;
  try {
    const { economy } = await api('/api/admin/economy');
    admin.eco = economy;
    admin.ecoHistory.push({
      t: Date.now(), supply: economy.supply,
      inGame: economy.inGame, accounts: economy.onAccounts
    });
    if (admin.ecoHistory.length > HISTORY_MAX) admin.ecoHistory.shift();
    renderEconomy(economy);
    renderEcoChart();
  } catch (e) {
    console.warn('[economy] опрос не удался:', e.message);
  }
}

function renderEconomy(e) {
  const set = (id, v) => { const el = $(id); if (el) el.textContent = fmtCoins(v); };
  set('#ecoSupply', e.supply);
  set('#ecoInGame', e.inGame);
  set('#ecoAccounts', e.onAccounts);
  set('#ecoPlayers', e.players);
  set('#ecoMined', e.mined);
  set('#ecoMinedToday', e.minedToday);
  set('#ecoWithdrawn', e.withdrawn);
  set('#ecoWithdrawToday', e.withdrawToday);
  set('#ecoSpent', e.spent);
  set('#ecoClicks', e.clicks);
  set('#ecoAvg', e.avg);
  $('#ecoActive').textContent = `${fmtCoins(e.active)} активных за сутки`;
  $('#ecoSupplyHint').textContent = `+${fmtCoins(e.minedToday)} за сутки`;
  $('#ecoClock').textContent = new Date().toLocaleTimeString('ru-RU');

  const top = $('#ecoTop');
  if (!e.top.length) {
    top.innerHTML = '<div class="erow"><span>Пока никто не играл</span></div>';
    return;
  }
  top.innerHTML = e.top.map((u, i) => {
    const av = u.avatar
      ? `<img src="${esc(u.avatar)}" alt="">`
      : esc(initials(u.display_name));
    return `<div class="etop">
      <div class="etop__num">${i + 1}</div>
      <div class="etop__av" style="background:${u.avatar ? 'transparent' : esc(u.avatar_color)}">${av}</div>
      <div class="etop__body">
        <div class="etop__name">${esc(u.display_name)}</div>
        <div class="etop__sub">@${esc(u.username)} · ${fmtCoins(u.clicks)} кликов</div>
      </div>
      <div class="etop__sum">${fmtCoins(u.balance + u.coins)}${svg('i-coin', 'icon coin-ico')}</div>
    </div>`;
  }).join('');
}

/* График экономики: тот же приём, что и в основной статистике */
function renderEcoChart() {
  const box = $('#ecoChart');
  const pts = admin.ecoHistory;
  const W = 800, H = 210, padL = 46, padR = 16, padT = 14, padB = 24;

  if (pts.length < 2) {
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <text class="achart__empty" x="${W / 2}" y="${H / 2}" text-anchor="middle">Сбор данных…</text></svg>`;
    return;
  }

  const max = Math.max(10, ...pts.map(p => p.supply));
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const xAt = (i) => padL + (innerW * i) / (pts.length - 1);
  const yAt = (v) => padT + innerH - (innerH * v) / max;

  const line = (get) => pts.map((p, i) => `${i ? 'L' : 'M'}${xAt(i).toFixed(1)},${yAt(get(p)).toFixed(1)}`).join(' ');
  const area = (get) =>
    `${line(get)} L${xAt(pts.length - 1).toFixed(1)},${padT + innerH} L${padL},${padT + innerH} Z`;

  let grid = '';
  for (let i = 0; i <= 4; i++) {
    const y = padT + (innerH * i) / 4;
    const val = Math.round(max - (max * i) / 4);
    grid += `<line class="achart__grid" x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}"/>`;
    grid += `<text class="achart__axis" x="${padL - 7}" y="${y + 3.5}" text-anchor="end">${fmtCoins(val)}</text>`;
  }

  /* Стрелка показывает, растёт ли общий запас котокоинов */
  const last = pts[pts.length - 1], prev = pts[pts.length - 2];
  const dir = last.supply === prev.supply ? 0 : (last.supply > prev.supply ? 1 : -1);
  const arrow = dir === 0 ? '' :
    `<text class="achart__arrow ${dir > 0 ? 'achart__arrow--up' : 'achart__arrow--down'}"
       x="${xAt(pts.length - 1) + 9}" y="${yAt(last.supply) + (dir > 0 ? -6 : 12)}">${dir > 0 ? '▲' : '▼'}</text>`;

  const tFirst = new Date(pts[0].t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const tLast = new Date(last.t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    ${grid}
    <path class="achart__area" fill="var(--accent)" d="${area(p => p.supply)}"/>
    <path class="achart__line achart__line--users" d="${line(p => p.supply)}"/>
    <path class="achart__line achart__line--online" d="${line(p => p.inGame)}"/>
    <path class="achart__line achart__line--score" d="${line(p => p.accounts)}"/>
    <circle class="achart__head-dot" fill="var(--accent)" cx="${xAt(pts.length - 1)}" cy="${yAt(last.supply)}"/>
    <circle class="achart__head-dot" fill="var(--success)" cx="${xAt(pts.length - 1)}" cy="${yAt(last.inGame)}"/>
    ${arrow}
    <text class="achart__axis" x="${padL}" y="${H - 7}">${tFirst}</text>
    <text class="achart__axis" x="${W - padR}" y="${H - 7}" text-anchor="end">${tLast}</text>
  </svg>`;
}

/** Свежая статистика — чтобы перерисовать карточки после ручной проверки. */
async function currentStats() {
  try { return (await api('/api/admin/stats')).stats; }
  catch { return { users: 0, online: 0 }; }
}

/* ---- Рентген ---- */
async function refreshXray() {
  try {
    const { xray } = await api('/api/admin/xray');
    admin.xray = xray;
    renderXray(xray);
  } catch (e) { console.warn('[xray]', e.message); }
}

function renderXray(x) {
  const cls = x.status === 'clean' ? 'ok' : x.status === 'warning' ? 'warn' : x.status === 'compromised' ? 'bad' : 'ok';
  const label = { clean: 'admin.xrayClean', warning: 'admin.xrayWarn', compromised: 'admin.xrayBad', unknown: 'admin.xrayUnknown' }[x.status];
  const typeText = { modified: 'изменён', missing: 'удалён', added: 'посторонний файл' };

  let rows = `<div class="xstat xstat--${cls}">${svg(x.status === 'clean' ? 'i-check' : 'i-alert', 'icon icon-sm')}${esc(t(label))} · ${x.score}%</div>`;
  rows += `<div class="xrow xrow--${cls}">
    <svg class="xrow__ico"><use href="#${x.status === 'clean' ? 'i-shield' : 'i-alert'}"/></svg>
    <div class="xrow__body"><div class="xrow__title">${esc(x.message)}</div>
      <div class="xrow__sub">${esc(t('admin.xrayChecked'))}: ${x.checked}</div></div></div>`;

  for (const i of x.issues || []) {
    rows += `<div class="xrow xrow--bad">
      <svg class="xrow__ico"><use href="#i-alert"/></svg>
      <div class="xrow__body"><div class="xrow__title">${esc(i.file)}</div>
        <div class="xrow__sub">${esc(typeText[i.type] || i.type)}</div></div></div>`;
  }
  for (const sp of x.suspects || []) {
    rows += `<div class="xrow xrow--warn">
      <svg class="xrow__ico"><use href="#i-alert"/></svg>
      <div class="xrow__body"><div class="xrow__title">${esc(sp.file)}:${sp.line}</div>
        <div class="xrow__sub">${esc(sp.pattern)} — ${esc(sp.hint)}</div></div></div>`;
  }
  $('#xrayBody').innerHTML = rows;
}

function renderAttempts(list) {
  const box = $('#attemptsBody');
  if (!list.length) {
    box.innerHTML = `<div class="aempty">${esc(t('admin.attemptsNone'))}</div>`;
    return;
  }
  box.innerHTML = list.map(a => `<div class="xrow xrow--warn">
    <svg class="xrow__ico"><use href="#i-ban"/></svg>
    <div class="xrow__body">
      <div class="xrow__title">${esc(a.user)}</div>
      <div class="xrow__sub">${esc(a.method)} ${esc(a.path)} · ${esc(a.ip)} · ${fmtTime(a.at)}</div>
    </div></div>`).join('');
}

/* ---- Логи ---- */
let logsDebounce = null;
function loadLogsDebounced() {
  clearTimeout(logsDebounce);
  logsDebounce = setTimeout(loadLogs, 250);
}

async function loadLogs() {
  const q = $('#logSearch').value.trim();
  try {
    const [posts, groups, messages] = await Promise.all([
      api(`/api/admin/logs?kind=post&q=${encodeURIComponent(q)}`),
      api(`/api/admin/logs?kind=group&q=${encodeURIComponent(q)}`),
      api(`/api/admin/logs?kind=message&q=${encodeURIComponent(q)}`)
    ]);
    renderLogColumn('#logsPost', posts.rows);
    renderLogColumn('#logsGroup', groups.rows);
    renderLogColumn('#logsMessage', messages.rows);
  } catch (e) { toast(e.message, 'error'); }
}

const LOG_MEDIA = {
  image: ['i-camera', 'admin.logPhoto'], video: ['i-video', 'admin.logVideo'],
  file: ['i-file', 'admin.logFile'], voice: ['i-mic', 'admin.logVoice']
};

function renderLogColumn(sel, rows) {
  const box = $(sel);
  if (!rows.length) { box.innerHTML = `<div class="aempty">${esc(t('admin.logsEmpty'))}</div>`; return; }
  box.innerHTML = rows.map(r => {
    const media = LOG_MEDIA[r.msg_kind];
    let content = '';
    if (r.encrypted) {
      content = `<div class="alog__enc">${esc(t('admin.logEncrypted'))}</div>`;
    } else if (r.body) {
      content = `<div class="alog__text">${esc(r.body)}</div>`;
    }
    if (media) {
      const size = r.media_size ? ' · ' + fmtSize(r.media_size) : '';
      content += `<div class="alog__media">${svg(media[0], 'icon')}${esc(r.media_name || t(media[1]))}${esc(size)}</div>`;
    }
    return `<div class="alog">
      <div class="alog__top">
        <span class="alog__name">${esc(r.display_name)}</span>
        <span class="alog__user">@${esc(r.username)}</span>
        <span class="alog__time">${fmtTime(r.created_at)}</span>
      </div>
      ${r.chat_title ? `<div class="alog__where">${esc(r.chat_title)}</div>` : ''}
      ${content}
    </div>`;
  }).join('');
}

/* ---- Инструменты ---- */
let toolsDebounce = null;
function loadAdminUsersDebounced() {
  clearTimeout(toolsDebounce);
  toolsDebounce = setTimeout(loadAdminUsers, 250);
}

async function loadAdminUsers() {
  const q = $('#toolSearch').value.trim();
  try {
    const { users } = await api(`/api/admin/users?q=${encodeURIComponent(q)}`);
    admin.users = users;
    renderAdminUsers();
  } catch (e) { toast(e.message, 'error'); }
}

function userAvatar(u, cls) {
  const inner = u.avatar
    ? avatarMediaHtml(u.avatar, u.avatar_frame, u.premium || u.is_premium)
    : esc(initials(u.display_name));
  const bg = u.avatar ? 'transparent' : (u.avatar_color || '#3390EC');
  return `<div class="${cls}" style="background:${esc(bg)}">${inner}</div>`;
}

function renderAdminUsers() {
  const box = $('#toolUsers');
  if (!admin.users.length) { box.innerHTML = `<div class="aempty">${esc(t('admin.usersEmpty'))}</div>`; return; }
  box.innerHTML = admin.users.map(u => `
    <button class="auser ${admin.selected === u.id ? 'is-active' : ''}" data-user="${esc(u.id)}">
      ${userAvatar(u, 'auser__av')}
      <div class="auser__body">
        <div class="auser__name">${premiumMark(u.premium)}${verifyMark(u.verified)}<span>${esc(u.display_name)}</span></div>
        <div class="auser__sub">@${esc(u.username)}</div>
      </div>
      ${u.banned ? `<span class="auser__flag auser__flag--ban">${esc(t('admin.banned1'))}</span>` : ''}
    </button>`).join('');
  $$('#toolUsers .auser').forEach(b => { b.onclick = () => openAdminCard(b.dataset.user); });
}

async function openAdminCard(userId) {
  admin.selected = userId;
  renderAdminUsers();
  try {
    const { user } = await api(`/api/admin/users/${userId}`);
    renderAdminCard(user);
  } catch (e) { toast(e.message, 'error'); }
}

const fmtDate = (ts) => ts
  ? new Date(ts * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
  : '';
const fmtDateTime = (ts) => ts ? `${fmtDate(ts)}, ${fmtTime(ts)}` : '';
/* Дату рождения форматирует общий fmtBirthday() из профиля */

function renderAdminCard(u) {
  const box = $('#toolCard');
  const banned = u.banned;
  const notSet = t('admin.notSet');

  let banner = '';
  if (banned) {
    const when = u.ban.forever
      ? t('admin.bannedForever')
      : `${t('admin.bannedUntil')} ${fmtDateTime(u.ban.until)}`;
    banner = `<div class="abanner">${svg('i-ban', 'icon')}
      <span>${esc(when)} — ${esc(u.ban.reason)}</span></div>`;
  } else if (u.silenced_left) {
    banner = `<div class="abanner abanner--warn">${svg('i-clock', 'icon')}
      <span>${esc(t('admin.silenced'))} ${fmtDateTime(u.silenced_until)}</span></div>`;
  }

  box.innerHTML = `<div class="acard-user">
    <div class="acard-user__head">
      ${userAvatar(u, 'acard-user__av')}
      <div>
        <div class="acard-user__name">${u.is_bot ? botTag() : ''}${premiumMark(u.premium)}${verifyMark(u.verified)}${esc(u.display_name)}</div>
        <div class="acard-user__user">@${esc(u.username)}</div>
      </div>
    </div>
    ${banner}
    <div class="acard-user__grid">
      <div class="afield"><div class="afield__label">${esc(t('admin.email'))}</div>
        <div class="afield__value">${esc(u.email || notSet)}</div></div>
      <div class="afield"><div class="afield__label">${esc(t('admin.birthday'))}</div>
        <div class="afield__value">${esc(fmtBirthday(u.birthday) || notSet)}</div></div>
      <div class="afield"><div class="afield__label">${esc(t('admin.registered'))}</div>
        <div class="afield__value">${esc(fmtDate(u.created_at))}</div></div>
      <div class="afield"><div class="afield__label">${esc(t('admin.sent'))}</div>
        <div class="afield__value">${u.messages_sent}</div></div>
    </div>
    <div class="acard-user__actions">
      ${u.is_admin ? `<div class="abanner">${svg('i-crown', 'icon')}<span>${esc(t('admin.owner'))}</span></div>` : `
        ${banned
          ? `<button class="btn btn--primary" id="btnUnban">${esc(t('admin.unban'))}</button>`
          : `<button class="btn btn--danger" id="btnBan">${esc(t('admin.ban'))}</button>`}
        ${u.silenced_left
          ? `<button class="btn" id="btnUntimeout">${esc(t('admin.untimeout'))}</button>`
          : `<button class="btn" id="btnTimeout">${esc(t('admin.timeout'))}</button>`}
        ${u.premium
          ? `<button class="btn btn--ghost" id="btnPremiumOff">Снять Premium</button>`
          : `<button class="btn btn--ghost" id="btnPremiumOn">Выдать Premium</button>`}
      `}
    </div>
  </div>`;

  if (u.is_admin) return;
  const b = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  b('#btnBan', () => askPunish(u, 'ban'));
  b('#btnTimeout', () => askPunish(u, 'timeout'));
  b('#btnUnban', () => confirmDialog({
    title: t('admin.unban'),
    text: t('admin.confirmUnban', { name: u.display_name }),
    okText: t('admin.unban'),
    onOk: () => punish(u.id, 'unban', {})
  }));
  b('#btnUntimeout', () => punish(u.id, 'untimeout', {}));
  b('#btnPremiumOn', () => setAdminPremium(u.id, true));
  b('#btnPremiumOff', () => setAdminPremium(u.id, false));
}

/* Выдача/снятие Kotogram Premium из панели владельца. */
async function setAdminPremium(userId, on) {
  try {
    await api(`/api/admin/users/${userId}/premium`, { method: 'POST', body: { premium: on } });
    toast(t('admin.done'));
    await loadAdminUsers();
    await openAdminCard(userId);
  } catch (e) { toast(e.message, 'error'); }
}

/* Окно срока: число + единица. Для бана добавляется «навсегда» и причина. */
function askPunish(u, mode) {
  const isBan = mode === 'ban';
  $('#punishTitle').textContent = t(isBan ? 'admin.banTitle' : 'admin.timeoutTitle');
  $('#punishWho').textContent = `${u.display_name} · @${u.username}`;
  $('#punishReasonRow').hidden = !isBan;
  $('#punishAmount').value = isBan ? '1' : '10';
  $('#punishReason').value = '';

  const units = isBan
    ? [['min', 'admin.unitMin'], ['hour', 'admin.unitHour'], ['day', 'admin.unitDay'], ['forever', 'admin.unitForever']]
    : [['min', 'admin.unitMin'], ['hour', 'admin.unitHour'], ['day', 'admin.unitDay']];
  $('#punishUnit').innerHTML = units.map(([v, k], i) =>
    `<option value="${v}" ${i === (isBan ? 2 : 0) ? 'selected' : ''}>${esc(t(k))}</option>`).join('');

  /* «Навсегда» — число не нужно */
  const sync = () => { $('#punishAmount').disabled = $('#punishUnit').value === 'forever'; };
  $('#punishUnit').onchange = sync; sync();

  openModal('modalPunish');
  $$('#modalPunish [data-close]').forEach(el => { el.onclick = () => { closeModal(); openAdminCard(u.id); }; });
  $('#btnPunishGo').textContent = t(isBan ? 'admin.ban' : 'admin.timeout');
  $('#btnPunishGo').className = 'btn btn--block ' + (isBan ? 'btn--danger' : 'btn--primary');
  $('#btnPunishGo').onclick = () => {
    const unit = $('#punishUnit').value;
    const amount = unit === 'forever' ? 0 : Number($('#punishAmount').value);
    if (unit !== 'forever' && (!Number.isInteger(amount) || amount < 1)) {
      return toast('Укажите целое число больше нуля', 'error');
    }
    closeModal();
    punish(u.id, mode, { amount, unit, reason: $('#punishReason').value });
  };
}

async function punish(userId, action, body) {
  try {
    await api(`/api/admin/users/${userId}/${action}`, { method: 'POST', body });
    toast(t('admin.done'));
    await loadAdminUsers();
    await openAdminCard(userId);
  } catch (e) { toast(e.message, 'error'); }
}

/* ---- Галочка ---- */
let verifyDebounce = null;
function loadVerifyDebounced() {
  clearTimeout(verifyDebounce);
  verifyDebounce = setTimeout(loadVerifyTargets, 250);
}

async function loadVerifyTargets() {
  const q = $('#verifySearch').value.trim();
  try {
    const { users, chats } = await api(`/api/admin/verify/targets?q=${encodeURIComponent(q)}`);
    renderVerifyList('#verifyUsers', users, false);
    renderVerifyList('#verifyChats', chats, true);
  } catch (e) { toast(e.message, 'error'); }
}

function renderVerifyList(sel, list, isChat) {
  const box = $(sel);
  if (!list.length) { box.innerHTML = `<div class="aempty">${esc(t('admin.usersEmpty'))}</div>`; return; }
  box.innerHTML = list.map(x => {
    const name = isChat ? x.title : x.display_name;
    const sub = x.username ? '@' + x.username : (isChat ? t('common.private') || '' : '');
    const av = userAvatar({ avatar: x.avatar, avatar_color: x.avatar_color, display_name: name }, 'auser__av');
    /* Золотую галочку владельца снять нельзя — кнопку не рисуем */
    const btn = x.is_admin
      ? `<span class="auser__flag">${esc(t('admin.owner'))}</span>`
      : x.verified
        ? `<button class="btn btn--tiny btn--ghost" data-off="${esc(x.id)}">${esc(t('admin.remove'))}</button>`
        : `<button class="btn btn--tiny" data-on="${esc(x.id)}">${esc(t('admin.give'))}</button>`;
    return `<div class="auser">
      ${av}
      <div class="auser__body">
        <div class="auser__name">${premiumMark(isChat ? 0 : x.premium)}${verifyMark(x.verified)}<span>${esc(name)}</span></div>
        <div class="auser__sub">${esc(sub)}</div>
      </div>
      ${btn}
    </div>`;
  }).join('');

  $$(`${sel} [data-on]`).forEach(b => { b.onclick = () => setVerify(b.dataset.on, true); });
  $$(`${sel} [data-off]`).forEach(b => { b.onclick = () => setVerify(b.dataset.off, false); });
}

async function setVerify(id, on) {
  try {
    await api(`/api/admin/verify/${id}`, { method: 'POST', body: { verified: on } });
    toast(t('admin.done'));
    loadVerifyTargets();
  } catch (e) { toast(e.message, 'error'); }
}

/* Полоса «вам запрещено писать»: показывается, пока идёт тайм-аут аккаунта */
let silenceTick = null;
function updateSilenceBar() {
  const bar = $('#silenceBar');
  if (!bar) return;
  clearInterval(silenceTick); silenceTick = null;

  const draw = () => {
    const left = (state.silencedUntil || 0) - Math.floor(Date.now() / 1000);
    if (left <= 0) {
      bar.hidden = true;
      state.silencedUntil = 0;
      clearInterval(silenceTick); silenceTick = null;
      return;
    }
    bar.hidden = false;
    $('#silenceBarText').textContent = t('silence.bar', { time: fmtDur(left) });
  };
  draw();
  if (!bar.hidden) silenceTick = setInterval(draw, 1000);
}

/* ==================================================================== */
/*  ЭКРАН ЗАБАНЕННОГО                                                   */
/* ==================================================================== */
function showBannedScreen(ban) {
  $('#appRoot').hidden = true;
  $('#authScreen').classList.remove('is-open');
  $('#adminPanel').hidden = true;

  $('#bannedWhen').textContent = ban.forever
    ? t('ban.forever')
    : t('ban.until', { date: fmtDateTime(ban.until) });
  $('#bannedReason').textContent = ban.reason || '';
  $('#bannedHint').textContent = ban.forever ? t('ban.foreverHint') : t('ban.tryLater');
  $('#bannedScreen').hidden = false;
}


(async function boot() {
  /* Закрывают окно с недописанным — сохраняем, оно ждёт следующего запуска */
  window.addEventListener('beforeunload', () => {
    if (state.activeChat) stashDraft(state.activeChat.id);
  });

  /* Рабочий стол: клик по системному уведомлению открывает нужный чат,
     а пункт «без звука» в меню трея глушит сигнал. */
  if (window.kotogram?.notify) {
    window.kotogram.notify.onOpen((chatId) => {
      const chat = state.chats.find(c => c.id === chatId);
      if (chat) { if (state.searchMode) clearSearch(); openChat(chat); }
    });
    window.kotogram.notify.onMuted((v) => { notifyMutedFlag = !!v; });
    window.kotogram.notify.muted().then(v => { notifyMutedFlag = !!v; }).catch(() => {});
  }

  I18N.init();                     /* язык до первой отрисовки, иначе моргнёт русский */
  applyTheme(localStorage.getItem('kg_theme') || 'dark', false);
  bindUI();
  bindAuth();

  try {
    state.health = await api('/api/health');
  } catch {
    toast('Сервер недоступен', 'error');
  }

  /* Есть действующая сессия — входим сразу */
  const token = await Session.restore();
  if (token) {
    let user = null;
    try { user = (await api('/api/me')).user; }
    catch (e) {
      /* Сессия отклонена сервером — только тогда просим войти заново */
      if (e.error === 'UNAUTHORIZED' || e.status === 401) {
        Session.clear();
        /* Убираем из списка переключения аккаунт с мёртвым токеном,
           чтобы он больше не просил пароль при переключении. */
        try {
          persistAccounts(listAccounts().filter(a => a.token !== token));
        } catch (_) {}
      } else toast('Сервер недоступен, попробуйте позже', 'error');
    }
    if (user) {
      try { return await enterApp(user); }
      catch (e) { console.error('enterApp:', e); toast('Ошибка запуска: ' + e.message, 'error'); return; }
    }
  }

  /* Иначе: если пользователей нет — сразу регистрация, иначе вход */
  $('#authScreen').classList.add('is-open');
  state.health?.hasUsers ? showLogin() : showRegister();
})();

/* ==================================================================== */
/*  РЕЙТИНГ                                                             */
/*  Щит с номером уровня стоит перед @username и виден всем. Щелчок по  */
/*  нему открывает окно с правилами начисления опыта.                   */
/* ==================================================================== */

/* Ступени щита совпадают с серверными: писать их названия в интерфейсе
   не нужно, поэтому храним только машинный ключ для класса. */
const RATING_TIER_BY_LEVEL = (level) => {
  const l = Number(level) || 1;
  if (l <= 5) return 'grey';
  if (l <= 10) return 'red';
  if (l <= 15) return 'orange';
  if (l <= 20) return 'green';
  if (l <= 25) return 'blue';
  if (l <= 30) return 'yellow';
  if (l <= 60) return 'rainbow';
  return 'galaxy';
};

/**
 * Разметка значка рейтинга. Ставится ПЕРЕД @username.
 * Значок отсутствует у ботов и забаненных — сервер отдаёт им rating: null.
 */
function ratingBadgeHtml(rating, userId) {
  if (!rating || !rating.level) return '';
  const level = Math.max(1, Math.min(100, Number(rating.level) || 1));
  const tier = rating.tier || RATING_TIER_BY_LEVEL(level);
  const tip = t('rating.hint', { n: level });
  /* У галактики — мерцающие «звёзды» вокруг щита */
  const sparkles = tier === 'galaxy'
    ? '<i class="rbadge__spark s1"></i><i class="rbadge__spark s2"></i><i class="rbadge__spark s3"></i>'
    : '';
  return `<button type="button" class="rbadge rbadge--${esc(tier)}" data-rating
    ${userId ? `data-rating-user="${esc(userId)}"` : ''}
    title="${esc(tip)}" aria-label="${esc(tip)}">
    <svg class="rbadge__shield"><use href="#i-rating-shield"/></svg>
    <span class="rbadge__num">${level}</span>
    ${sparkles}
  </button>`;
}

/** Перерисовать значок в своём профиле по свежему состоянию. */
function applyMyRating(rating) {
  if (!rating || !state.me) return;
  state.me.rating = { level: rating.level, tier: rating.tier, xp: rating.xp };
  const row = $('#meUsername');
  if (row) row.innerHTML = ratingBadgeHtml(state.me.rating) + `<span>@${esc(state.me.username)}</span>`;
  /* Окно рейтинга открыто — обновим и его, чтобы полоса не отставала */
  if (!$('#modalRating').hidden) paintRating(rating);
}

/** Заполнить окно рейтинга данными карточки. */
function paintRating(r) {
  const level = Number(r.level) || 1;
  const xp = Number(r.xp) || 0;
  const max = r.to || (level * 100);

  $('#ratingXp').textContent = fmtCoins(xp);
  $('#ratingXpMax').textContent = '/' + fmtCoins(r.rules ? r.rules.maxLevel * r.rules.perLevel : 10000);

  /* Пузырь стоит над точкой заполнения, но не вылезает за края шкалы */
  const percent = Math.max(0, Math.min(100, Number(r.percent) || 0));
  const bubble = $('#ratingBubble');
  bubble.style.marginLeft = `clamp(11%, ${percent}%, 89%)`;

  $('#ratingFill').style.width = percent + '%';
  $('#ratingLvlNow').textContent = t('rating.level', { n: level });
  $('#ratingLvlNext').textContent = r.max
    ? t('rating.max')
    : t('rating.level', { n: level + 1 });

  const rules = r.rules || {};
  $('#ratingRuleGift').textContent = t('rating.ruleGift', { xp: rules.gift, min: fmtCoins(rules.giftMin) });
  $('#ratingRuleSpend').textContent = t('rating.ruleSpend', { xp: rules.spend, min: fmtCoins(rules.spendMin) });
  $('#ratingRuleViews').textContent = t('rating.ruleViews', { xp: rules.views, step: fmtCoins(rules.viewsStep) });

}

/** Открыть окно «Рейтинг». Для чужого профиля показываем ЕГО рейтинг,
    а не свой: userId задаёт, чей рейтинг грузить. */
async function openRating(userId) {
  openModal('modalRating');
  try {
    const self = !userId || String(userId) === String(state.me?.id);
    const url = self ? '/api/rating' : `/api/users/${userId}/rating`;
    const { rating } = await api(url);
    paintRating(rating);
    if (self && state.me) state.me.rating = { level: rating.level, tier: rating.tier, xp: rating.xp };
  } catch (e) {
    toast(t('rating.fail'), 'error');
  }
}

/* Щелчок по любому значку рейтинга открывает окно с правилами.
   Слушаем на документе: значки перерисовываются вместе с профилями. */
document.addEventListener('click', (e) => {
  const badge = e.target.closest('[data-rating]');
  if (!badge) return;
  e.preventDefault();
  e.stopPropagation();
  openRating(badge.dataset.ratingUser);
});

/* ==================================================================== */
/*  ЗАКРЕПЛЁННЫЕ СООБЩЕНИЯ                                              */
/*                                                                      */
/*  Закреп общий для чата: панель под шапкой видят все участники,       */
/*  группа или подписчики канала. В канале закреп ровно один — новый    */
/*  пост вытесняет прежний. В личке и группе копится список, кнопка со  */
/*  скрепкой в правом верхнем углу открывает его целиком.               */
/* ==================================================================== */
const pinState = {
  chatId: null,     // для какого чата загружен список
  items: [],        // закреплённые сообщения, свежие первыми
  canPin: false,    // вправе ли текущий человек закреплять
  single: false,    // режим канала: один закреп
  index: 0,         // какое из закреплённых показано в панели
  busy: false
};

/** Короткая подпись сообщения для панели и списка.
    Текст личного чата зашифрован, поэтому его расшифровывают заранее
    в decryptPinItems() и кладут в поле pin_text — здесь берём готовое. */
function pinPreviewText(m) {
  if (!m) return '';
  if (typeof m.pin_text === 'string' && m.pin_text) return m.pin_text.slice(0, 140);
  if (!m.kind || m.kind === 'text') {
    /* Расшифровать не удалось (нет ключа или чужое устройство) —
       нейтральная подпись лучше, чем каша из базы. */
    if (m.encrypted) return t('pin.encrypted');
    return String(m.body || '').slice(0, 140);
  }
  return mediaLabel(m);
}

/** Расшифровать закреплённые сообщения личного чата — панель и список
    должны показывать сам текст, как в остальной переписке, а не заглушку. */
async function decryptPinItems(items, peerId) {
  for (const m of items) {
    if (m.kind && m.kind !== 'text') continue;
    if (!m.encrypted) { m.pin_text = String(m.body || ''); continue; }
    if (!peerId) { m.pin_text = ''; continue; }
    try {
      const key = await E2E.sharedKey(peerId);
      const plain = await E2E.decrypt(key, m.body, m.iv);
      /* decrypt при неудаче возвращает служебную строку — её не показываем */
      m.pin_text = (plain && plain !== 'Сообщение не удалось расшифровать') ? plain : '';
    } catch { m.pin_text = ''; }
  }
  return items;
}

/** Показать или спрятать панель закрепа и кнопку со счётчиком. */
function renderPinBar() {
  const bar = $('#pinBar');
  const btn = $('#btnPinnedList');
  if (!bar || !btn) return;

  const items = pinState.items;
  const chat = state.activeChat;
  /* Панель принадлежит открытому чату: при переключении её сразу прячем */
  if (!chat || pinState.chatId !== chat.id || !items.length) {
    bar.hidden = true;
    btn.hidden = true;
    return;
  }

  /* Кнопка со скрепкой нужна, когда закреплено больше одного */
  btn.hidden = items.length < 2;
  const cnt = $('#pinnedCount');
  cnt.textContent = items.length > 99 ? '99+' : String(items.length);
  cnt.hidden = items.length < 2;

  if (pinState.index >= items.length) pinState.index = 0;
  const m = items[pinState.index];

  bar.hidden = false;
  /* Лесенка слева: по делению на каждый закреп, текущее подсвечено */
  $('#pinBarStripe').innerHTML = items.length > 1
    ? items.map((_, i) => `<span class="pinbar__seg${i === pinState.index ? ' is-active' : ''}"></span>`).join('')
    : '<span class="pinbar__seg is-active"></span>';

  /* Миниатюра: у картинки — сама картинка, у прочих вложений — иконка вида.
     У обычного текста миниатюры нет. */
  const thumbBox = $('#pinBarThumb');
  const kindIcon = { video: 'i-video', voice: 'i-mic', file: 'i-file', poll: 'i-poll' }[m.kind];
  if (m.kind === 'image' && m.media_url) {
    thumbBox.hidden = false;
    thumbBox.style.backgroundImage = `url('${m.media_url}')`;
    thumbBox.innerHTML = '';
  } else if (kindIcon) {
    thumbBox.hidden = false;
    thumbBox.style.backgroundImage = '';
    thumbBox.innerHTML = svg(kindIcon, 'icon');
  } else {
    thumbBox.hidden = true;
    thumbBox.style.backgroundImage = '';
    thumbBox.innerHTML = '';
  }

  $('#pinBarTitle').textContent = items.length > 1
    ? t('pin.barN', { n: pinState.index + 1 })
    : t('pin.bar');
  $('#pinBarText').textContent = pinPreviewText(m);
  /* Крестик открепляет — только тому, кто вправе */
  $('#btnPinBarClose').hidden = !pinState.canPin;
}

/** Загрузить закрепы открытого чата. */
async function loadPinned(chatId) {
  if (!chatId) return;
  try {
    const r = await api(`/api/chats/${chatId}/pinned`);
    /* Пока грузили, человек мог уйти в другой чат — не перетираем чужое */
    if (state.activeChat?.id !== chatId) return;
    pinState.chatId = chatId;
    pinState.items = r.items || [];
    pinState.canPin = !!r.can_pin;
    pinState.single = !!r.single;
    pinState.index = 0;
    /* Личный чат шифруется — расшифровываем до показа панели */
    await decryptPinItems(pinState.items, state.activeChat?.peer_id);
    if (state.activeChat?.id !== chatId) return;
  } catch (_) {
    /* Молча: отсутствие панели не должно ломать открытие чата */
    pinState.chatId = chatId;
    pinState.items = [];
    pinState.canPin = false;
  }
  renderPinBar();
  if (!$('#modalPins').hidden) renderPinsModal();
}

/** Перейти к сообщению в переписке и подсветить его. */
function jumpToMessage(id) {
  const target = $(`.msg[data-id="${id}"]`);
  if (!target) return toast(t('pin.notLoaded'));
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.remove('is-flash');
  void target.offsetWidth;
  target.classList.add('is-flash');
  return true;
}

/** Закрепить сообщение. В канале спрашиваем, если закреп уже занят. */
async function pinMessage(m) {
  if (pinState.busy) return;
  const replacing = pinState.single && pinState.items.length
    && pinState.items[0].id !== m.id;
  const send = async () => {
    pinState.busy = true;
    try {
      await api(`/api/messages/${m.id}/pin`, { method: 'POST' });
      toast(t('pin.done'), 'ok');
    } catch (e) {
      toast(e.message || t('pin.fail'), 'error');
    } finally { pinState.busy = false; }
  };
  /* В канале новый закреп вытесняет старый — предупреждаем об этом */
  if (replacing) {
    return confirmDialog({
      title: t('pin.replaceTitle'),
      text: t('pin.replaceText'),
      okText: t('pin.replaceOk'),
      onOk: send
    });
  }
  send();
}

/** Открепить одно сообщение — с подтверждением, оно видно всем. */
function unpinMessage(m) {
  confirmDialog({
    title: t('pin.unpinTitle'),
    text: t('pin.unpinText'),
    okText: t('pin.unpin'),
    danger: true,
    onOk: async () => {
      try { await api(`/api/messages/${m.id}/unpin`, { method: 'POST' }); }
      catch (e) { toast(e.message || t('pin.fail'), 'error'); }
    }
  });
}

/** Окно со списком всех закреплённых. */
function renderPinsModal() {
  const box = $('#pinsBody');
  if (!box) return;
  const items = pinState.items;
  $('#btnUnpinAll').hidden = !pinState.canPin || items.length < 2;

  box.innerHTML = items.length ? items.map((m) => `
    <div class="pin-item" data-pinjump="${esc(m.id)}">
      ${m.kind === 'image' && m.media_url
        ? `<div class="pin-item__thumb" style="background-image:url('${esc(m.media_url)}')"></div>`
        : `<div class="pin-item__thumb">${svg({
            video: 'i-video', voice: 'i-mic', file: 'i-file', poll: 'i-poll'
          }[m.kind] || 'i-reply', 'icon')}</div>`}
      <div class="pin-item__body">
        <div class="pin-item__top">
          <span class="pin-item__who">${esc(m.sender_name || m.channel_title || t('pin.someone'))}</span>
          <span class="pin-item__at">${esc(fmtTime(m.created_at))}</span>
        </div>
        <div class="pin-item__text">${esc(pinPreviewText(m))}</div>
      </div>
      ${pinState.canPin
        ? `<button class="icon-btn pin-item__unpin" data-pinoff="${esc(m.id)}"
             title="${esc(t('pin.unpin'))}" aria-label="${esc(t('pin.unpin'))}">
             ${svg('i-pin-off', 'icon')}</button>`
        : ''}
    </div>`).join('')
    : `<div class="pins__empty">${esc(t('pin.empty'))}</div>`;

  /* Щелчок по строке — перейти к сообщению, по крестику — открепить */
  $$('#pinsBody [data-pinjump]').forEach((el) => {
    el.onclick = (ev) => {
      if (ev.target.closest('[data-pinoff]')) return;
      closeModal();
      jumpToMessage(el.dataset.pinjump);
    };
  });
  $$('#pinsBody [data-pinoff]').forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const m = pinState.items.find((x) => x.id === el.dataset.pinoff);
      if (m) unpinMessage(m);
    };
  });
}

function openPinsModal() {
  renderPinsModal();
  openModal('modalPins');
}

/** Обработчики панели и кнопки. Вызывается один раз при запуске. */
function bindPins() {
  /* Панель: щелчок листает закрепы по кругу и переносит к сообщению */
  const body = $('#pinBarBody');
  if (body) {
    body.onclick = () => {
      const items = pinState.items;
      if (!items.length) return;
      const m = items[pinState.index];
      jumpToMessage(m.id);
      if (items.length > 1) {
        pinState.index = (pinState.index + 1) % items.length;
        renderPinBar();
      }
    };
  }
  const close = $('#btnPinBarClose');
  if (close) {
    close.onclick = (ev) => {
      ev.stopPropagation();
      const m = pinState.items[pinState.index];
      if (m) unpinMessage(m);
    };
  }
  const btn = $('#btnPinnedList');
  if (btn) btn.onclick = () => openPinsModal();

  const all = $('#btnUnpinAll');
  if (all) {
    all.onclick = () => confirmDialog({
      title: t('pin.unpinAllTitle'),
      text: t('pin.unpinAllText'),
      okText: t('pin.unpinAll'),
      danger: true,
      onOk: async () => {
        try {
          await api(`/api/chats/${pinState.chatId}/unpin-all`, { method: 'POST' });
          closeModal();
        } catch (e) { toast(e.message || t('pin.fail'), 'error'); }
      }
    });
  }
}

/** Событие «закрепили»: обновляем панель у всех участников. */
function onMessagePinned(d) {
  if (!d || d.chatId !== state.activeChat?.id) return;
  loadPinned(d.chatId);
  /* Сообщение в переписке помечается закреплённым */
  const m = state.messages.find((x) => x.id === d.msgId);
  if (m) m.pinned_msg = 1;
  for (const id of d.unpinned || []) {
    const old = state.messages.find((x) => x.id === id);
    if (old) old.pinned_msg = 0;
  }
}

/** Событие «открепили»: убираем из панели у всех. */
function onMessageUnpinned(d) {
  if (!d || d.chatId !== state.activeChat?.id) return;
  for (const id of d.msgIds || []) {
    const m = state.messages.find((x) => x.id === id);
    if (m) m.pinned_msg = 0;
  }
  loadPinned(d.chatId);
}
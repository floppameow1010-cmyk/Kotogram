/**
 * Kotogram — xray.js
 * Сканер целостности («рентген»). Проверяет, что код мессенджера не подменён:
 * считает SHA-256 каждого отслеживаемого файла и сверяет с эталоном.
 *
 * Что ловит:
 *   modified — файл изменили после снятия эталона (закладка в коде);
 *   missing  — файл удалили (например, вырезали проверку прав);
 *   added    — в папку положили посторонний .js (подсаженный модуль);
 *   а также опасные примеси в коде: eval, child_process, обращения наружу.
 *
 * Эталон лежит в data/xray.lock и создаётся при первом запуске.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const DATA_DIR = process.env.KOTOGRAM_DATA_DIR || path.join(ROOT, 'data');
const LOCK_FILE = path.join(DATA_DIR, 'xray.lock');

/* Что именно сторожим. Папки uploads и data не трогаем — там пользовательские
   данные, они меняются постоянно и подписывать их бессмысленно. */
const WATCH_FILES = [
  'database.js', 'server.js', 'main.js', 'preload.js', 'xray.js', 'package.json',
  'renderer/index.html', 'renderer/app.js', 'renderer/i18n.js', 'renderer/styles.css'
];
const WATCH_DIRS = ['renderer'];
const CODE_EXT = new Set(['.js', '.html', '.css', '.json', '.mjs', '.cjs']);

/* Признаки постороннего кода. Ищем только в отслеживаемых файлах. */
const SUSPECT_PATTERNS = [
  { re: /\beval\s*\(/, name: 'eval()', hint: 'выполнение произвольного кода' },
  { re: /new\s+Function\s*\(/, name: 'new Function()', hint: 'сборка кода на лету' },
  { re: /child_process/, name: 'child_process', hint: 'запуск сторонних программ' },
  { re: /\bexec\s*\(\s*['"`]/, name: 'exec()', hint: 'команда оболочки' },
  { re: /https?:\/\/(?!localhost|127\.0\.0\.1|k\.me|github\.com|schemas?\.|www\.w3\.org)/i, name: 'внешний адрес', hint: 'связь с чужим сервером' }
];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Все отслеживаемые файлы: явный список + весь код внутри renderer. */
function collectFiles() {
  const set = new Set(WATCH_FILES);
  for (const dir of WATCH_DIRS) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const name of fs.readdirSync(abs)) {
      const rel = path.posix.join(dir, name);
      const st = fs.statSync(path.join(ROOT, rel));
      if (st.isFile() && CODE_EXT.has(path.extname(name))) set.add(rel);
    }
  }
  return [...set].sort();
}

function hashFile(rel) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return null;
  return sha256(fs.readFileSync(abs));
}

/** Снять эталон текущего состояния кода. */
function createBaseline() {
  const list = collectFiles();
  const files = {};
  for (const rel of list) {
    const h = hashFile(rel);
    if (h) files[rel] = h;
  }
  const lock = {
    createdAt: Math.floor(Date.now() / 1000), files,
    /* Законные вхождения на момент снятия эталона */
    suspects: suspectCounts(scanSuspects(list))
  };
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(LOCK_FILE, JSON.stringify(lock, null, 2), { mode: 0o600 });
  return lock;
}

function readBaseline() {
  try {
    if (!fs.existsSync(LOCK_FILE)) return null;
    const lock = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
    return lock && lock.files ? lock : null;
  } catch { return null; }
}

/**
 * Поиск подозрительных конструкций.
 * Возвращает каждое вхождение отдельно. Собственные файлы проекта законно
 * используют часть этих конструкций (Electron запускает сервер через
 * child_process, а сам сканер хранит образцы в коде), поэтому «чистотой»
 * считается совпадение с эталоном, а тревогой — только НОВЫЕ вхождения.
 */
function scanSuspects(files) {
  const out = [];
  for (const rel of files) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    if (!['.js', '.mjs', '.cjs', '.html'].includes(path.extname(rel))) continue;
    /* Сам сканер не проверяем на образцы: они и есть его содержимое.
       Подмену xray.js всё равно поймает хеш — этого достаточно. */
    if (rel === 'xray.js') continue;
    let text;
    try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    for (const p of SUSPECT_PATTERNS) {
      const re = new RegExp(p.re.source, p.re.flags.includes('g') ? p.re.flags : p.re.flags + 'g');
      let m;
      while ((m = re.exec(text)) !== null) {
        const line = text.slice(0, m.index).split('\n').length;
        out.push({ file: rel, pattern: p.name, hint: p.hint, line });
        if (out.length > 500) return out;            // защита от разрастания
      }
    }
  }
  return out;
}

/* Отпечаток без номера строки: правка соседнего кода не должна давать ложную тревогу */
const suspectKey = (s) => `${s.file}|${s.pattern}`;

/** Сводка «сколько каких примесей» — её и кладём в эталон. */
function suspectCounts(list) {
  const map = {};
  for (const s of list) map[suspectKey(s)] = (map[suspectKey(s)] || 0) + 1;
  return map;
}

/**
 * Полная проверка. Возвращает статус, список расхождений и оценку защиты.
 * status: 'clean' — всё совпало, 'warning' — есть примеси,
 *         'compromised' — код подменён, 'unknown' — эталона ещё нет.
 */
function scan() {
  const startedAt = Date.now();
  const baseline = readBaseline();
  const files = collectFiles();

  if (!baseline) {
    const lock = createBaseline();
    return {
      status: 'unknown', score: 100, checked: Object.keys(lock.files).length,
      baselineAt: lock.createdAt, issues: [], suspects: [],
      durationMs: Date.now() - startedAt,
      message: 'Эталон создан при первом запуске. Код принят за чистый.'
    };
  }

  const issues = [];
  for (const rel of files) {
    const actual = hashFile(rel);
    const expected = baseline.files[rel];
    if (expected && !actual) { issues.push({ file: rel, type: 'missing' }); continue; }
    if (!expected && actual) { issues.push({ file: rel, type: 'added' }); continue; }
    if (expected && actual && expected !== actual) issues.push({ file: rel, type: 'modified' });
  }
  for (const rel of Object.keys(baseline.files)) {
    if (!files.includes(rel) && !fs.existsSync(path.join(ROOT, rel))) {
      if (!issues.some(i => i.file === rel)) issues.push({ file: rel, type: 'missing' });
    }
  }

  /* Тревожат только примеси, которых в эталоне не было или стало больше */
  const known = baseline.suspects || {};
  const found = scanSuspects(files);
  const counts = suspectCounts(found);
  const seen = {};
  const suspects = found.filter(s => {
    const k = suspectKey(s);
    seen[k] = (seen[k] || 0) + 1;
    return seen[k] > (known[k] || 0);        // лишние сверх эталона
  });
  void counts;

  /* Оценка неуязвимости: подмена кода бьёт сильнее, чем примесь. */
  let score = 100;
  for (const i of issues) score -= (i.type === 'modified' ? 25 : i.type === 'missing' ? 30 : 15);
  score -= suspects.length * 5;
  score = Math.max(0, Math.min(100, score));

  const status = issues.length ? 'compromised' : suspects.length ? 'warning' : 'clean';
  const message = status === 'clean'
    ? 'Код мессенджера не изменён. Посторонних вложений не найдено.'
    : status === 'warning'
      ? `Код не подменён, но найдено подозрительных мест: ${suspects.length}.`
      : `Обнаружено расхождений с эталоном: ${issues.length}.`;

  return {
    status, score, checked: files.length, baselineAt: baseline.createdAt,
    issues: issues.slice(0, 50), suspects: suspects.slice(0, 50),
    durationMs: Date.now() - startedAt, message
  };
}

module.exports = { scan, createBaseline, readBaseline, LOCK_FILE };
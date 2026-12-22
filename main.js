/**
 * Kotogram — main.js (Electron main process)
 *
 * ИСПРАВЛЕНО (причины ошибки «Не удалось запустить локальный сервер»):
 *  1. fork() внутри Electron запускал дочерний процесс САМИМ Electron-бинарником,
 *     а не Node. Теперь ELECTRON_RUN_AS_NODE=1 — дочерний процесс работает как чистый Node.
 *  2. Порт мог быть занят (второй запуск, «залипший» процесс) -> EADDRINUSE -> мгновенная смерть.
 *     Теперь порт подбирается автоматически из свободных.
 *  3. Ошибки сервера молча терялись. Теперь stderr перехватывается и показывается
 *     в диалоге с реальной причиной, а не абстрактным «сервер остановлен».
 *  4. Добавлен автоперезапуск сервера при аварийном падении (до 3 попыток).
 *  5. Fallback: если дочерний процесс невозможен — сервер стартует внутри main-процесса.
 */
'use strict';

const { app, BrowserWindow, ipcMain, shell, dialog, Menu, Tray, Notification, nativeImage, nativeTheme, desktopCapturer, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const net = require('net');
const { fork } = require('child_process');

let PORT = Number(process.env.KOTOGRAM_PORT || 47821);
let mainWindow = null;
let serverProcess = null;
let inlineServer = null;
let restarts = 0;
let serverLog = '';
let tray = null;
let unreadTotal = 0;
let notifyMuted = false;

const urlBase = () => `http://127.0.0.1:${PORT}`;

/* ---------- Одна копия приложения ---------- */
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }
});

/* ---------- Поиск свободного порта ---------- */
function isPortFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '0.0.0.0');
  });
}
async function findPort(start) {
  for (let p = start; p < start + 60; p++) if (await isPortFree(p)) return p;
  return 0;                                  // 0 = пусть ОС выберет любой
}

/* ---------- Запомненный порт ----------
   localStorage привязан к origin (http://127.0.0.1:ПОРТ). Если порт при каждом
   запуске новый, браузер отдаёт пустое хранилище и токен «теряется» — выглядит
   как вылет из аккаунта. Поэтому держимся одного порта между запусками.        */
function portFile() {
  return path.join(app.getPath('userData'), 'port.json');
}

function readSavedPort() {
  try {
    const p = Number(JSON.parse(fs.readFileSync(portFile(), 'utf8')).port);
    return Number.isInteger(p) && p >= 1024 && p <= 65535 ? p : 0;
  } catch { return 0; }
}

function savePort(port) {
  try {
    fs.mkdirSync(path.dirname(portFile()), { recursive: true });
    fs.writeFileSync(portFile(), JSON.stringify({ port }), 'utf8');
  } catch (e) { console.warn('[kotogram] не удалось запомнить порт:', e.message); }
}

/* ---------- Размер и положение окна ----------
   Раньше окно всегда создавалось как 1360x880 в центре. На мониторах, где
   рабочая область ниже (панель задач, масштаб 125%, ноутбучные экраны 768p),
   такое окно не помещалось: низ уходил под панель задач, и казалось, будто
   окно «само уехало вниз». Теперь размер подгоняется под доступную область,
   а положение и размер запоминаются между запусками.                       */
function boundsFile() {
  return path.join(app.getPath('userData'), 'window.json');
}

function readSavedBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(boundsFile(), 'utf8'));
    const okNum = (v) => Number.isFinite(Number(v));
    if (!okNum(b.width) || !okNum(b.height)) return null;
    return {
      x: okNum(b.x) ? Math.round(b.x) : undefined,
      y: okNum(b.y) ? Math.round(b.y) : undefined,
      width: Math.round(b.width), height: Math.round(b.height),
      maximized: b.maximized === true
    };
  } catch { return null; }
}

function saveBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    /* В развёрнутом и свёрнутом виде запоминаем ПРЕЖНИЙ обычный размер,
       иначе после разворота окно навсегда осталось бы во весь экран. */
    const maximized = mainWindow.isMaximized();
    const b = mainWindow.isMinimized() ? null : mainWindow.getNormalBounds();
    const prev = readSavedBounds();
    const box = b || (prev ? { x: prev.x, y: prev.y, width: prev.width, height: prev.height } : null);
    if (!box) return;
    fs.mkdirSync(path.dirname(boundsFile()), { recursive: true });
    fs.writeFileSync(boundsFile(), JSON.stringify({ ...box, maximized }), 'utf8');
  } catch (_) { /* не смогли запомнить — не беда, возьмём размер по умолчанию */ }
}

/* Окно должно целиком помещаться в рабочую область того экрана, где оно
   окажется, и не прятаться за пределами всех мониторов. */
function fitToScreen(saved) {
  const MIN_W = 1024, MIN_H = 640;
  const point = saved && saved.x !== undefined && saved.y !== undefined
    ? { x: saved.x, y: saved.y } : screen.getCursorScreenPoint();
  let display;
  try { display = screen.getDisplayNearestPoint(point); }
  catch { display = screen.getPrimaryDisplay(); }
  const area = display.workArea;              // без панели задач и доков

  /* Ширина и высота: желаемые, но не больше рабочей области.
     Нижняя граница minWidth/minHeight обязана уважать саму область,
     иначе на маленьком экране окно снова вылезет за край. */
  const wantW = saved ? saved.width : 1360;
  const wantH = saved ? saved.height : 880;
  const width = Math.max(Math.min(MIN_W, area.width), Math.min(Math.round(wantW), area.width));
  const height = Math.max(Math.min(MIN_H, area.height), Math.min(Math.round(wantH), area.height));

  /* Положение: сохранённое — прижимаем к области, иначе по центру экрана */
  let x, y;
  if (saved && saved.x !== undefined && saved.y !== undefined) {
    x = Math.min(Math.max(saved.x, area.x), area.x + area.width - width);
    y = Math.min(Math.max(saved.y, area.y), area.y + area.height - height);
  } else {
    x = area.x + Math.round((area.width - width) / 2);
    y = area.y + Math.round((area.height - height) / 2);
  }
  return {
    x, y, width, height,
    minWidth: Math.min(MIN_W, area.width),
    minHeight: Math.min(MIN_H, area.height),
    maximized: !!(saved && saved.maximized)
  };
}

/* ---------- Health-check ---------- */
function waitForServer(attempts = 80, delay = 250) {
  return new Promise((resolve, reject) => {
    const tick = (left) => {
      if (left <= 0) return reject(new Error('SERVER_TIMEOUT'));
      const req = http.get(`${urlBase()}/api/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve(true);
        setTimeout(() => tick(left - 1), delay);
      });
      req.on('error', () => setTimeout(() => tick(left - 1), delay));
      req.setTimeout(1500, () => { req.destroy(); });
    };
    tick(attempts);
  });
}

/* ---------- Запуск сервера в дочернем процессе ---------- */
function spawnServer() {
  serverLog = '';
  serverProcess = fork(path.join(__dirname, 'server.js'), [], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',            // дочерний процесс = чистый Node
      KOTOGRAM_PORT: String(PORT),
      KOTOGRAM_HOST: '0.0.0.0',             // хостинг включён сразу: доступ из локальной сети
      KOTOGRAM_PUBLIC: '1',
      KOTOGRAM_DATA_DIR: path.join(app.getPath('userData'), 'data'),
      KOTOGRAM_UPLOAD_DIR: path.join(app.getPath('userData'), 'uploads')
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true
  });

  serverProcess.stdout.on('data', d => { serverLog += d; process.stdout.write(`[server] ${d}`); });
  serverProcess.stderr.on('data', d => { serverLog += d; process.stderr.write(`[server:err] ${d}`); });

  serverProcess.on('exit', (code, signal) => {
    if (app.isQuiting || code === 0) return;
    if (restarts < 3) {
      restarts++;
      console.warn(`[kotogram] сервер упал (код ${code}), перезапуск ${restarts}/3`);
      setTimeout(() => spawnServer(), 600);
      return;
    }
    dialog.showErrorBox('Kotogram — сервер остановлен',
      `Локальный сервер завершился (код ${code}${signal ? ', сигнал ' + signal : ''}).\n\n` +
      `Последний вывод:\n${serverLog.slice(-1200) || '(пусто)'}`);
  });

  serverProcess.on('error', (e) => { serverLog += `\nfork error: ${e.message}`; });
}

/** Fallback — поднять сервер прямо в main-процессе, если fork недоступен. */
async function startInline() {
  process.env.KOTOGRAM_PORT = String(PORT);
  process.env.KOTOGRAM_HOST = '0.0.0.0';
  process.env.KOTOGRAM_PUBLIC = '1';
  process.env.KOTOGRAM_DATA_DIR = path.join(app.getPath('userData'), 'data');
  process.env.KOTOGRAM_UPLOAD_DIR = path.join(app.getPath('userData'), 'uploads');
  inlineServer = require('./server.js');
  const info = await inlineServer.start();
  PORT = info.port;
  return true;
}

async function bootServer() {
  /* Порядок: порт из переменной окружения -> прошлый запуск -> обычный поиск */
  const preferred = Number(process.env.KOTOGRAM_PORT) || readSavedPort() || PORT;
  PORT = (await isPortFree(preferred)) ? preferred : (await findPort(preferred) || preferred);
  savePort(PORT);
  spawnServer();
  try {
    await waitForServer();
    return true;
  } catch (_) {
    console.warn('[kotogram] дочерний процесс не ответил, пробую inline-режим');
    try { serverProcess?.kill(); } catch (_) {}
    serverProcess = null;
    try { await startInline(); return true; }
    catch (e) {
      dialog.showErrorBox('Kotogram — не удалось запустить сервер',
        `Причина: ${e.message}\n\nВывод сервера:\n${serverLog.slice(-1200) || '(пусто)'}\n\n` +
        `Проверьте, что выполнена команда: npm install`);
      return false;
    }
  }
}

/* ---------- Окно ---------- */
/* Иконка окна и панели задач: в сборке лежит в resources, в разработке — в assets */
function appIcon() {
  const candidates = [
    path.join(process.resourcesPath || '', 'icon.png'),
    path.join(__dirname, 'assets', 'icon.png'),
    path.join(__dirname, 'renderer', 'logo.png')
  ];
  for (const p of candidates) { try { if (fs.existsSync(p)) return p; } catch (_) {} }
  return undefined;
}

function createWindow() {
  /* Геометрия считается ДО создания окна: так оно сразу открывается по месту,
     без рывка и без съезда за нижний край экрана. */
  const geom = fitToScreen(readSavedBounds());
  mainWindow = new BrowserWindow({
    x: geom.x, y: geom.y,
    width: geom.width, height: geom.height,
    minWidth: geom.minWidth, minHeight: geom.minHeight,
    show: false,
    icon: appIcon(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17212B' : '#FFFFFF',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false,
      spellcheck: true, webSecurity: true
    }
  });

  mainWindow.once('ready-to-show', () => {
    /* Разворачиваем, только если в прошлый раз окно было развёрнутым */
    if (geom.maximized) mainWindow.maximize();
    mainWindow.show();
  });

  /* Запоминаем размер и положение. Пишем не на каждый пиксель перетаскивания,
     а через паузу после того, как человек отпустил окно. */
  let boundsTimer = null;
  const rememberBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(saveBounds, 400);
  };
  mainWindow.on('resize', rememberBounds);
  mainWindow.on('move', rememberBounds);
  mainWindow.on('maximize', rememberBounds);
  mainWindow.on('unmaximize', rememberBounds);
  mainWindow.loadURL(urlBase());

  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    if (code === -3) return;
    dialog.showErrorBox('Kotogram', `Не удалось открыть интерфейс: ${desc} (${code})`);
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(urlBase())) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(urlBase())) { e.preventDefault(); shell.openExternal(url); }
  });

  mainWindow.webContents.session.setPermissionRequestHandler((_wc, permission, cb) =>
    cb(['media', 'audioCapture', 'videoCapture', 'display-capture', 'clipboard-sanitized-write'].includes(permission)));

  /* Рендерер сам выбирает источник в своём окне и передаёт id в chromeMediaSourceId,
     поэтому системное окно выбора Chromium не нужно — отдаём поток без него. */
  if (mainWindow.webContents.session.setDisplayMediaRequestHandler) {
    mainWindow.webContents.session.setDisplayMediaRequestHandler(async (_req, cb) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'] });
        cb({ video: sources[0], audio: 'loopback' });
      } catch { cb({}); }
    }, { useSystemPicker: false });
  }

  /* Крестик прячет окно в трей, как в Telegram. Настоящий выход — только
     через меню трея или app.isQuiting. */
  mainWindow.on('close', (e) => {
    clearTimeout(boundsTimer);
    saveBounds();
    if (!app.isQuiting && tray) {
      e.preventDefault();
      mainWindow.hide();
      /* Никаких всплывающих подсказок при сворачивании: раньше здесь
         показывался системный шарик «Kotogram продолжает работать», и он
         вылезал при каждом закрытии окна. Мессенджер молча уходит в трей,
         как это делает Telegram. */
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });

  /* Показали окно — счётчик непрочитанных больше не актуален */
  mainWindow.on('focus', () => setUnread(0));
}

/* ------------------------------------------------------------------ */
/*  ЗНАЧОК В ОБЛАСТИ УВЕДОМЛЕНИЙ (ТРЕЙ)                                */
/* ------------------------------------------------------------------ */
function showWindow() {
  if (!mainWindow) return createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: unreadTotal ? `Kotogram — непрочитанных: ${unreadTotal}` : 'Kotogram', enabled: false },
    { type: 'separator' },
    { label: 'Открыть Kotogram', click: showWindow },
    {
      label: 'Уведомления без звука',
      type: 'checkbox',
      checked: notifyMuted,
      click: (item) => {
        notifyMuted = item.checked;
        mainWindow?.webContents.send('notify:muted', notifyMuted);
        tray?.setContextMenu(trayMenu());
      }
    },
    { type: 'separator' },
    { label: 'Выход', click: () => { app.isQuiting = true; app.quit(); } }
  ]);
}

/* Счётчик рисуем поверх значка: цифра у часов и на кнопке панели задач */
function trayImage(count) {
  const base = appIcon();
  let img = base ? nativeImage.createFromPath(base) : nativeImage.createEmpty();
  if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 });
  return img;
}

function setUnread(n, badgeDataUrl) {
  unreadTotal = Math.max(0, Number(n) || 0);
  if (tray) {
    tray.setToolTip(unreadTotal ? `Kotogram — непрочитанных: ${unreadTotal}` : 'Kotogram');
    tray.setContextMenu(trayMenu());
  }
  /* Windows: цифра на кнопке в панели задач; macOS: бейдж на иконке в доке */
  if (process.platform === 'darwin') app.setBadgeCount(unreadTotal);
  if (process.platform === 'win32' && mainWindow) {
    try {
      if (!unreadTotal) {
        mainWindow.setOverlayIcon(null, '');
      } else {
        /* Бейдж рисует рендерер (красный кружок с цифрой). Если его нет —
           рисуем собственный: иконка в углу не подойдёт, нужен именно бейдж. */
        let img = null;
        if (badgeDataUrl) { try { img = nativeImage.createFromDataURL(badgeDataUrl); } catch (_) {} }
        if (!img || img.isEmpty()) img = trayImage(unreadTotal);
        mainWindow.setOverlayIcon(img, `${unreadTotal} непрочитанных`);
      }
    } catch (_) { /* оверлей доступен не везде */ }
  }
}

function createTray() {
  try {
    const icon = appIcon();
    tray = new Tray(icon ? nativeImage.createFromPath(icon).resize({ width: 16, height: 16 })
                         : nativeImage.createEmpty());
    tray.setToolTip('Kotogram');
    tray.setContextMenu(trayMenu());
    /* Одиночный клик разворачивает окно — привычное поведение Windows */
    tray.on('click', showWindow);
    tray.on('double-click', showWindow);
  } catch (e) {
    console.warn('[kotogram] трей недоступен:', e.message);
    tray = null;
  }
}

/* ---------- IPC ---------- */
/* ---------- Токен сессии на диске ----------
   Страховка на случай, если порт всё-таки сменится: localStorage тогда пуст,
   а этот файл остаётся, и приложение молча входит под прежним аккаунтом.     */
function tokenFile() {
  return path.join(app.getPath('userData'), 'session.json');
}

ipcMain.handle('session:get', () => {
  try { return JSON.parse(fs.readFileSync(tokenFile(), 'utf8')).token || null; }
  catch { return null; }
});

ipcMain.handle('session:set', (_e, token) => {
  try {
    fs.mkdirSync(path.dirname(tokenFile()), { recursive: true });
    if (token) fs.writeFileSync(tokenFile(), JSON.stringify({ token }), 'utf8');
    else fs.rmSync(tokenFile(), { force: true });
    return true;
  } catch (e) { console.warn('[kotogram] сессия не сохранена:', e.message); return false; }
});

ipcMain.handle('app:info', () => ({
  version: app.getVersion(), platform: process.platform, port: PORT, lan: lanAddresses()
}));

/* Сведения о самом устройстве для списка активных сеансов.
   Берём только то, что реально знаем: имя машины, разрядность и версию —
   город по IP не определяем, базы геолокации в приложении нет. */
ipcMain.handle('app:device', () => {
  const os = require('os');
  let name = '';
  try { name = os.hostname(); } catch (_) {}
  return {
    name: String(name || '').slice(0, 48) || 'Компьютер',
    platform: process.platform,
    arch: process.arch,
    app: 'Kotogram Desktop',
    version: app.getVersion()
  };
});

function lanAddresses() {
  const out = [];
  const nets = require('os').networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const ni of nets[name] || []) if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
  }
  return out;
}
ipcMain.handle('window:minimize', () => mainWindow?.minimize());
ipcMain.handle('window:maximize', () =>
  mainWindow?.isMaximized() ? mainWindow.unmaximize() : mainWindow?.maximize());
ipcMain.handle('window:close', () => mainWindow?.close());
/* ---------- Демонстрация экрана ----------
   Отдаём рендереру список окон и экранов с миниатюрами. Прямой доступ к
   desktopCapturer из рендерера в Electron 31 закрыт, поэтому только через IPC. */
ipcMain.handle('screen:sources', async () => {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 480, height: 270 },
      fetchWindowIcons: true
    });
    return sources
      /* Само окно выбора показывать в списке незачем */
      .filter(s => s.name !== 'Kotogram' || s.id.startsWith('screen:'))
      .map(s => ({
        id: s.id,
        name: s.name,
        kind: s.id.startsWith('screen:') ? 'screen' : 'window',
        thumbnail: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null,
        icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null
      }));
  } catch (e) {
    console.warn('[kotogram] источники экрана недоступны:', e.message);
    return [];
  }
});

/* ---------- Уведомления рабочего стола ---------- */
ipcMain.handle('notify:show', (_e, data) => {
  if (!Notification.isSupported()) return false;
  const title = String(data?.title || 'Kotogram').slice(0, 120);
  const body = String(data?.body || '').slice(0, 300);
  try {
    const n = new Notification({
      title, body, icon: appIcon(), silent: true   // звук играет сам мессенджер
    });
    /* Клик по уведомлению поднимает окно и открывает нужный чат */
    n.on('click', () => {
      showWindow();
      if (data?.chatId) mainWindow?.webContents.send('notify:open', String(data.chatId));
    });
    n.show();
    return true;
  } catch (e) { console.warn('[kotogram] уведомление не показано:', e.message); return false; }
});

ipcMain.handle('notify:unread', (_e, n, badge) => { setUnread(n, badge); return true; });
ipcMain.handle('notify:focus', () => { showWindow(); return true; });
ipcMain.handle('notify:muted', () => notifyMuted);

ipcMain.handle('dialog:openFile', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'] });
  return r.canceled ? null : r.filePaths[0];
});

/* «Сохранить как…»: системное окно выбора папки и имени, затем скачивание
   вложения с сервера прямо в выбранный файл. Диалог обязан жить в main —
   у рендерера нет доступа к файловой системе. */
ipcMain.handle('dialog:saveAs', async (_e, { url, name } = {}) => {
  try {
    if (!url) return { ok: false, error: 'NO_URL' };
    const suggested = String(name || 'file').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) || 'file';
    const ext = path.extname(suggested).replace('.', '');
    const r = await dialog.showSaveDialog(mainWindow, {
      title: 'Сохранить как',
      defaultPath: path.join(app.getPath('downloads'), suggested),
      filters: ext
        ? [{ name: ext.toUpperCase(), extensions: [ext] }, { name: 'Все файлы', extensions: ['*'] }]
        : [{ name: 'Все файлы', extensions: ['*'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };

    /* Ссылка приходит относительной (/uploads/…) — дополняем адресом сервера */
    const full = /^https?:/i.test(url) ? url : `${urlBase()}${url}`;
    await new Promise((resolve, reject) => {
      const req = http.get(full, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error('HTTP ' + res.statusCode));
        }
        const out = fs.createWriteStream(r.filePath);
        res.pipe(out);
        out.on('finish', () => out.close(() => resolve()));
        out.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(120000, () => { req.destroy(new Error('TIMEOUT')); });
    });
    return { ok: true, path: r.filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});


/* ------------------------------------------------------------------ */
/*  АВТООБНОВЛЕНИЕ                                                     */
/*  Работает только в собранном приложении. Обновление берётся оттуда, */
/*  куда опубликован релиз (см. build.publish в package.json).         */
/* ------------------------------------------------------------------ */
let updater = null;
let updateState = { status: 'idle', version: null, total: 0, transferred: 0, percent: 0, speed: 0 };

/* Байты в человекочитаемый вид: КБ, МБ, ГБ */
function fmtBytes(b) {
  const n = Number(b) || 0;
  if (n < 1024) return n + ' Б';
  const units = ['КБ', 'МБ', 'ГБ'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/* Ошибки от сервера обновлений приходят простынёй на пол-экрана: с заголовками,
   адресами и токенами. Показывать такое обычному человеку нельзя, поэтому
   переводим самые частые случаи в одну понятную фразу, а полный текст
   оставляем только в журнале для разработчика. */
function humanUpdateError(raw) {
  const s = String(raw || '');
  const low = s.toLowerCase();

  /* Релизов ещё нет, репозиторий закрыт или в настройках указан не тот адрес */
  if (/\b404\b/.test(s) || low.includes('no published versions'))
    return 'NO_RELEASE';
  /* Репозиторий приватный или токен недействителен */
  if (/\b(401|403)\b/.test(s) || low.includes('authentication'))
    return 'NO_ACCESS';
  /* Интернета нет или сервер недоступен */
  if (low.includes('enotfound') || low.includes('econnrefused') ||
      low.includes('etimedout') || low.includes('econnreset') ||
      low.includes('getaddrinfo') || low.includes('net::'))
    return 'NO_NETWORK';
  /* Файл обновления повреждён или подпись не сошлась */
  if (low.includes('sha512') || low.includes('checksum') || low.includes('signature'))
    return 'BROKEN_FILE';
  return 'OTHER';
}

function sendUpdate(patch) {
  updateState = { ...updateState, ...patch };
  /* Готовые строки считаем здесь, чтобы окно их просто показало */
  const payload = {
    ...updateState,
    totalText: fmtBytes(updateState.total),
    transferredText: fmtBytes(updateState.transferred),
    speedText: updateState.speed ? fmtBytes(updateState.speed) + '/с' : ''
  };
  try { mainWindow?.webContents.send('update:state', payload); } catch (_) {}
}

function initUpdater() {
  if (!app.isPackaged) {
    /* В режиме разработки обновляться неоткуда — это нормально */
    updateState.status = 'dev';
    return;
  }
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); }
  catch (e) {
    console.warn('[kotogram] electron-updater недоступен:', e.message);
    updateState.status = 'unavailable';
    return;
  }

  updater = autoUpdater;
  autoUpdater.autoDownload = false;          // спрашиваем пользователя
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => sendUpdate({ status: 'checking' }));
  autoUpdater.on('update-available', (info) =>
    sendUpdate({ status: 'available', version: info.version, total: 0, transferred: 0, percent: 0 }));
  autoUpdater.on('update-not-available', () => sendUpdate({ status: 'latest' }));
  autoUpdater.on('download-progress', (p) => sendUpdate({
    status: 'downloading',
    percent: Math.round(p.percent || 0),
    total: p.total || 0,
    transferred: p.transferred || 0,
    speed: p.bytesPerSecond || 0
  }));
  autoUpdater.on('update-downloaded', (info) =>
    sendUpdate({ status: 'downloaded', version: info.version, percent: 100 }));
  autoUpdater.on('error', (err) => {
    const full = String(err?.message || err);
    /* Подробности — разработчику в журнал, пользователю — короткая причина */
    console.warn('[kotogram] обновление:', full);
    sendUpdate({ status: 'error', reason: humanUpdateError(full), message: '' });
  });

  /* Проверяем через 4 секунды после старта и затем раз в 3 часа */
  setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 4000);
  setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 3 * 60 * 60 * 1000);
}

ipcMain.handle('update:check', async () => {
  if (!updater) return { ok: false, status: updateState.status };
  try { await updater.checkForUpdates(); return { ok: true }; }
  catch (e) { return { ok: false, message: e.message }; }
});

ipcMain.handle('update:download', async () => {
  if (!updater) return { ok: false, status: updateState.status };
  try { await updater.downloadUpdate(); return { ok: true }; }
  catch (e) { return { ok: false, message: e.message }; }
});

ipcMain.handle('update:install', () => {
  if (!updater) return { ok: false };
  setImmediate(() => updater.quitAndInstall(false, true));
  return { ok: true };
});

ipcMain.handle('update:state', () => ({
  ...updateState,
  totalText: fmtBytes(updateState.total),
  transferredText: fmtBytes(updateState.transferred)
}));

/* ---------- Жизненный цикл ---------- */
app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  if (!await bootServer()) return app.quit();
  console.log(`[kotogram] хостинг активен: http://127.0.0.1:${PORT}`);
  for (const ip of lanAddresses()) console.log(`[kotogram] в сети:         http://${ip}:${PORT}`);
  createWindow();
  createTray();
  initUpdater();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => { app.isQuiting = true; });
app.on('quit', () => {
  if (serverProcess && !serverProcess.killed) serverProcess.kill('SIGTERM');
  inlineServer?.server?.close();
});
app.on('window-all-closed', () => {
  /* С живым треем приложение продолжает работать свёрнутым */
  if (process.platform !== 'darwin' && !tray) app.quit();
});
process.on('exit', () => { try { serverProcess?.kill(); } catch (_) {} });
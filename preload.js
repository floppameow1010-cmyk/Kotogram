/**
 * Kotogram — preload.js
 * Безопасный мост между рендерером и main-процессом (contextIsolation: true).
 */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kotogram', {
  info: () => ipcRenderer.invoke('app:info'),
  /* Имя устройства, платформа и версия — для списка активных сеансов */
  device: () => ipcRenderer.invoke('app:device'),
  /* Токен сессии переживает смену порта и очистку localStorage */
  session: {
    get: () => ipcRenderer.invoke('session:get'),
    set: (token) => ipcRenderer.invoke('session:set', token)
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close')
  },
  openFile: () => ipcRenderer.invoke('dialog:openFile'),
  /* Демонстрация экрана: список окон и мониторов с миниатюрами */
  screen: {
    sources: () => ipcRenderer.invoke('screen:sources')
  },
  /* Уведомления рабочего стола и значок в области уведомлений */
  notify: {
    show: (data) => ipcRenderer.invoke('notify:show', data),
    unread: (n, badge) => ipcRenderer.invoke('notify:unread', n, badge),
    focus: () => ipcRenderer.invoke('notify:focus'),
    muted: () => ipcRenderer.invoke('notify:muted'),
    /* Клик по системному уведомлению — открыть этот чат */
    onOpen: (cb) => {
      const h = (_e, chatId) => cb(chatId);
      ipcRenderer.on('notify:open', h);
      return () => ipcRenderer.removeListener('notify:open', h);
    },
    /* Переключатель «без звука» из меню трея */
    onMuted: (cb) => {
      const h = (_e, v) => cb(v);
      ipcRenderer.on('notify:muted', h);
      return () => ipcRenderer.removeListener('notify:muted', h);
    }
  },
  /* Автообновление: проверка, загрузка, установка и подписка на прогресс */
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    state: () => ipcRenderer.invoke('update:state'),
    onState: (cb) => {
      const h = (_e, data) => cb(data);
      ipcRenderer.on('update:state', h);
      return () => ipcRenderer.removeListener('update:state', h);
    }
  },
  isDesktop: true
});
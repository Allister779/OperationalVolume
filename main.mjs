// Electron main process: window, native dialogs, theme, terrain lookup and PDF reports.
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, session, shell, Menu } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isMac = process.platform === 'darwin';
let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    title: 'Operational Volume Calculator',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1115' : '#f5f6f8',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  if (process.env.OVC_AUTOTEST) runAutotest(win, process.env.OVC_AUTOTEST).catch((e) => { console.log("[autotest] failed", e); app.exit(1); });
  // Links open in the system browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:')) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
}

function buildMenu() {
  const send = (cmd) => () => win?.webContents.send('menu', cmd);
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Import mission…', accelerator: 'CmdOrCtrl+O', click: send('import') },
        { label: 'Open project…', accelerator: 'CmdOrCtrl+Shift+O', click: send('open-project') },
        { label: 'Save project…', accelerator: 'CmdOrCtrl+S', click: send('save-project') },
        { type: 'separator' },
        { label: 'Export…', accelerator: 'CmdOrCtrl+E', click: send('export') },
        { label: 'Export report (PDF)…', accelerator: 'CmdOrCtrl+P', click: send('report') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Theme: follow system', click: send('theme-system') },
        { label: 'Theme: light', click: send('theme-light') },
        { label: 'Theme: dark', click: send('theme-dark') },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'AC 903-001 (Transport Canada)', click: () => shell.openExternal('https://tc.canada.ca/en/aviation/reference-centre/advisory-circulars/advisory-circular-ac-no-903-001') },
        { label: 'Drone safety (Transport Canada)', click: () => shell.openExternal('https://tc.canada.ca/en/aviation/drone-safety') },
        { label: 'About', click: send('about') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------ IPC

ipcMain.handle('theme:set', (_e, source) => {
  nativeTheme.themeSource = ['light', 'dark'].includes(source) ? source : 'system';
  return nativeTheme.shouldUseDarkColors;
});

ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform }));

// In self-test mode, save dialogs are skipped and files go straight to the output folder
async function askSavePath(defaultName, filters) {
  if (process.env.OVC_AUTOTEST) return { canceled: false, filePath: path.join(process.env.OVC_AUTOTEST, defaultName) };
  return dialog.showSaveDialog(win, { defaultPath: defaultName, filters });
}

ipcMain.handle('file:save', async (_e, { defaultName, filters, data, encoding }) => {
  const res = await askSavePath(defaultName, filters);
  if (res.canceled || !res.filePath) return null;
  const buf = encoding === 'base64' ? Buffer.from(data, 'base64') : typeof data === 'string' ? data : Buffer.from(data);
  await fs.writeFile(res.filePath, buf);
  return res.filePath;
});

ipcMain.handle('file:open', async (_e, { filters }) => {
  const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
  if (res.canceled || !res.filePaths.length) return null;
  const p = res.filePaths[0];
  const data = await fs.readFile(p);
  return { name: path.basename(p), data: new Uint8Array(data) };
});

// NRCan CDEM elevation service (geogratis.gc.ca). Done here to avoid browser CORS limits.
ipcMain.handle('terrain:profile', async (_e, { wkt, steps }) => {
  const url = `https://geogratis.gc.ca/services/elevation/cdem/profile?path=${encodeURIComponent(wkt)}${steps > 0 ? `&steps=${steps}` : ''}`;
  const r = await net.fetch(url, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`Elevation service returned HTTP ${r.status}`);
  return r.json();
});

ipcMain.handle('terrain:point', async (_e, { lat, lon }) => {
  const url = `https://geogratis.gc.ca/services/elevation/cdem/altitude?lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}`;
  const r = await net.fetch(url, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`Elevation service returned HTTP ${r.status}`);
  return r.json();
});

ipcMain.handle('map:capture', async (_e, rect) => {
  const img = await win.webContents.capturePage({
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  });
  return img.toDataURL();
});

ipcMain.handle('report:pdf', async (_e, { html, defaultName }) => {
  const res = await askSavePath(defaultName, [{ name: 'PDF', extensions: ['pdf'] }]);
  if (res.canceled || !res.filePath) return null;
  const tmp = path.join(app.getPath('temp'), `ovc-report-${Date.now()}.html`);
  await fs.writeFile(tmp, html, 'utf8');
  const pdfWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await pdfWin.loadFile(tmp);
    const pdf = await pdfWin.webContents.printToPDF({ pageSize: 'Letter', printBackground: true, margins: { marginType: 'default' } });
    await fs.writeFile(res.filePath, pdf);
  } finally {
    pdfWin.destroy();
    fs.unlink(tmp).catch(() => {});
  }
  return res.filePath;
});

ipcMain.handle('shell:open', (_e, url) => {
  if (/^https:\/\//.test(url)) shell.openExternal(url);
});

// Developer self-test: OVC_AUTOTEST=<out dir> renders each example in both themes and saves screenshots.
async function runAutotest(w, outDir) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  w.webContents.on('console-message', (e) => console.log('[renderer]', e.message));
  await new Promise((r) => w.webContents.once('did-finish-load', r));
  await fs.mkdir(outDir, { recursive: true });
  const shots = (process.env.OVC_SHOTS || 'Carp-ON-inspection.waypoints:light:along').split(',');
  for (const s of shots) {
    console.log('[autotest] shot', s);
    const [sample, theme, view, units, fakeTerrain, preset] = s.split(':');
    await w.webContents.executeJavaScript(`(async () => {
      await window.__ovc.setTheme('${theme}');
      if ('${preset || ''}') { const sel = document.querySelector('#inputs select'); sel.value = '${preset || ''}'; sel.dispatchEvent(new Event('change')); }
      window.__ovc.setUnits('${units || 'metric'}');
      await window.__ovc.importFile(${JSON.stringify(path.basename(sample))}, window.__ovc.SAMPLES[${JSON.stringify(sample)}] ?? ${JSON.stringify(sample.startsWith('/') ? await fs.readFile(sample, 'utf8') : '')});
      document.querySelector('#seg-profile [data-view="${view}"]').click();
      if (${fakeTerrain ? 'true' : 'false'}) {
        // synthetic rolling terrain for visual checks (the real data comes from NRCan CDEM)
        const L = window.__ovc.state.result.routeLength;
        window.__ovc.state.terrain = { source: 'synthetic test terrain', samples: Array.from({ length: 120 }, (_, i) => ({ d: (L * i) / 119, elev: 128 + 18 * Math.sin(i / 12) + 6 * Math.sin(i / 3.7) })) };
        window.__ovc.compute();
      }
    })()`);
    await wait(1500);
    const img = await w.webContents.capturePage();
    await fs.writeFile(path.join(outDir, `${path.basename(sample)}-${theme}-${view}.png`), img.toPNG());
  }
  if (process.env.OVC_UNITS_SHOT) {
    await w.webContents.executeJavaScript(`document.getElementById('btn-units').click()`);
    await wait(500);
    await fs.writeFile(path.join(outDir, 'units-dialog.png'), (await w.webContents.capturePage()).toPNG());
  }
  if (process.env.OVC_EXPORTS) {
    await w.webContents.executeJavaScript(`(async () => {
      for (const f of ['mp','qgc','kml','kmz','geojson','param']) await window.__ovc.doExport(f);
      await window.__ovc.exportReport();
      await window.__ovc.saveProject();
    })()`);
    await wait(1500);
  }
  app.quit();
}

// ------------------------------------------------------------------ app lifecycle

app.whenReady().then(() => {
  // Tile servers (OpenStreetMap in particular) require an identifying Referer / User-Agent
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://*/*'] }, (details, cb) => {
    const h = details.requestHeaders;
    h['User-Agent'] = `OperationalVolumeCalculator/${app.getVersion()} (Electron desktop app)`;
    if (!h.Referer) h.Referer = 'https://operational-volume-calculator.local/';
    cb({ requestHeaders: h });
  });
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});

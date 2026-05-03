/**
 * Stub mínimo do módulo electron para vitest.
 * Os mocks reais são configurados via vi.mock() em cada arquivo de teste.
 */
export const app = {
  isPackaged: false,
  isReady: () => true,
  getVersion: () => '1.0.0-test',
  getPath: () => '/mock/path',
  setAsDefaultProtocolClient: () => {},
  once: () => {},
  on: () => {},
  removeAllListeners: () => {},
  whenReady: () => Promise.resolve(),
  commandLine: {
    appendSwitch: () => {},
  },
  name: 'Lexato Desktop Test',
};

export const shell = {
  openExternal: async () => {},
};

export const BrowserWindow = class MockBrowserWindow {
  loadURL = async () => {};
  loadFile = async () => {};
  destroy = () => {};
  show = () => {};
  isDestroyed = () => false;
  isVisible = () => false;
  getBounds = () => ({ x: 0, y: 0, width: 1280, height: 800 });
  webContents = {
    session: {
      webRequest: {
        onHeadersReceived: () => {},
      },
    },
  };
  on = () => {};
  once = () => {};
  static fromWebContents = () => null;
};

export const desktopCapturer = {
  getSources: async () => [],
};

export const Menu = {
  buildFromTemplate: () => ({}),
  setApplicationMenu: () => {},
};

export const session = {
  defaultSession: {
    webRequest: {
      onHeadersReceived: () => {},
      onBeforeSendHeaders: () => {},
    },
    setDisplayMediaRequestHandler: () => {},
    cookies: {
      get: async () => [],
      on: () => {},
    },
  },
};

export const protocol = {
  registerSchemesAsPrivileged: () => {},
  handle: () => {},
};

export const net = {
  fetch: async () => new Response(),
};

export const ipcMain = {
  on: () => {},
  handle: () => {},
  removeHandler: () => {},
};

export const ipcRenderer = {
  on: () => {},
  send: () => {},
  invoke: async () => {},
  sendSync: () => '',
};

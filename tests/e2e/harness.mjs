// Real-Chrome test harness: loads the unpacked extension, serves fixture pages,
// and mocks every external AI/network call (the sandbox cannot reach them).
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = process.env.EXT_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const GOOD_RESULT = {
  title: 'Photosynthesis Explained',
  authors: 'Dr. Jane Green',
  summary: ['Plants convert light to chemical energy.', 'Chlorophyll absorbs red and blue light.', 'Oxygen is a by-product.'],
  flashcards: [
    { q: 'What do plants convert light into?', a: 'Chemical energy stored in glucose.' },
    { q: 'Which pigment absorbs light?', a: 'Chlorophyll.' },
    { q: 'What gas is released?', a: 'Oxygen.' },
    { q: 'Where do light reactions occur?', a: 'In the thylakoid membranes.' }
  ]
};

const PARAGRAPH = 'Photosynthesis is the process by which plants convert light energy into chemical energy stored in glucose. '
  + 'Chlorophyll absorbs mostly red and blue wavelengths of light while reflecting green light. '
  + 'The light dependent reactions occur in the thylakoid membranes of the chloroplast. '
  + 'The Calvin cycle then uses ATP and NADPH to fix carbon dioxide into sugars. ';

export const PAGES = {
  '/article': `<!doctype html><title>Photosynthesis Article</title><body><nav>menu menu</nav><article><h1>Photosynthesis</h1><p>${PARAGRAPH.repeat(4)}</p></article></body>`,
  '/plain': `<!doctype html><title>Plain Page</title><body><p>${PARAGRAPH.repeat(2)}</p></body>`,
  '/short': '<!doctype html><title>Short</title><body>Hi there</body>',
  '/huge': `<!doctype html><title>Huge</title><body><p>${PARAGRAPH.repeat(400)}</p></body>`,
  '/doc.pdf': '<!doctype html><title>Pretend PDF</title><body>pdf</body>'
};

export function startFixtureServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const body = PAGES[req.url.split('?')[0]];
      res.writeHead(body ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body || 'not found');
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

export async function launch() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skimr-e2e-'));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: false,
    args: [
      '--headless=new', '--no-sandbox', '--disable-gpu',
      `--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`
    ]
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = sw.url().split('/')[2];
  return { ctx, sw, extId, userDataDir };
}

/**
 * Create a full test environment.
 * ai.handler(body, url) -> { status, body } lets each test script the AI.
 */
export async function createEnv() {
  const { server, base } = await startFixtureServer();
  const { ctx, sw, extId, userDataDir } = await launch();

  const ai = {
    requests: [],
    delayMs: 0,
    handler: () => ({ status: 200, body: JSON.stringify(GOOD_RESULT, null, 2) })
  };
  const pageErrors = [];
  ctx.on('page', p => p.on('pageerror', e => pageErrors.push(e.message)));

  await ctx.route(/text\.pollinations\.ai|generativelanguage\.googleapis\.com/, async route => {
    const req = route.request();
    let parsed = null;
    try { parsed = JSON.parse(req.postData() || 'null'); } catch { /* ignore */ }
    ai.requests.push({ url: req.url(), headers: req.headers(), body: parsed, raw: req.postData() });
    if (ai.delayMs) await new Promise(r => setTimeout(r, ai.delayMs));
    const out = ai.handler(parsed, req.url(), ai.requests.length);
    if (out === 'abort') return route.abort('failed').catch(() => {});
    return route.fulfill({ status: out.status, contentType: 'application/json', body: out.body }).catch(() => {});
  });

  // Existing tests start past the first-run tour; tour tests clear this flag.
  await sw.evaluate(() => chrome.storage.local.set({ onboardingDone: true }));

  // Never let a print dialog block a headless run; record the call instead.
  await ctx.addInitScript(() => { window.print = () => { window.__printed = true; }; });

  const env = {
    ctx, sw, extId, base, ai, pageErrors,
    async openTarget(pathname) {
      const page = await ctx.newPage();
      await page.goto(pathname.startsWith('http') ? pathname : base + pathname);
      return page;
    },
    /** Open the side panel as a tab; chrome.tabs.query({active}) is pointed at the tab whose URL contains `target`. */
    async openPanel(target = '') {
      const panel = await ctx.newPage();
      await panel.addInitScript(() => {
        window.__TARGET__ = '';
        const real = chrome.tabs.query.bind(chrome.tabs);
        chrome.tabs.query = async q => {
          if (q && q.active && q.currentWindow) {
            const all = await real({});
            const T = window.__TARGET__;
            // Without the "tabs" permission Chrome hides the url of chrome:// and about: pages (like a real user would see).
            const t = all.find(x => T && (x.url ? x.url.includes(T) : /^(chrome|about):/.test(T)));
            return t ? [t] : [];
          }
          return real(q);
        };
      });
      await panel.goto(`chrome-extension://${extId}/sidepanel.html`);
      await panel.evaluate(t => { window.__TARGET__ = t; }, target);
      return panel;
    },
    async scan(panel) {
      await panel.click('#ignite-btn');
    },
    async storage(key) {
      return sw.evaluate(k => chrome.storage.local.get(k).then(r => r[k]), key);
    },
    async setStorage(obj) {
      return sw.evaluate(o => chrome.storage.local.set(o), obj);
    },
    async close() {
      await ctx.close().catch(() => {});
      await new Promise(r => server.close(r));
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  };
  return env;
}

/** Run `fn(env)` with automatic cleanup. */
export async function withEnv(fn) {
  const env = await createEnv();
  try {
    await fn(env);
  } finally {
    await env.close();
  }
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv, GOOD_RESULT } from './harness.mjs';

const GOOD_KEY = 'AQ.FakeTestKeyForTourTests0123456789abc';
const okBody = { candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] };

async function freshUser(env) {
  await env.sw.evaluate(() => chrome.storage.local.remove(['onboardingDone', 'gemini_key']));
}
const tourVisible = panel => panel.locator('#tour-overlay').isVisible();
const title = panel => panel.textContent('#tour-title');

test('tour: appears automatically for a brand-new user and not for a returning one', () => withEnv(async env => {
  await freshUser(env);
  let panel = await env.openPanel('');
  await panel.waitForSelector('#tour-overlay:not(.hidden)');
  assert.match(await title(panel), /Welcome to Skimr/);
  assert.equal(await panel.locator('#tour-dots span').count(), 4);
  await panel.click('#tour-skip');
  await panel.close();

  panel = await env.openPanel('');
  await panel.waitForTimeout(500);
  assert.ok(!(await tourVisible(panel)), 'skipped users are not nagged again');

  await env.sw.evaluate(() => chrome.storage.local.remove('onboardingDone'));
  await env.setStorage({ gemini_key: GOOD_KEY });
  await panel.close();
  panel = await env.openPanel('');
  await panel.waitForTimeout(500);
  assert.ok(!(await tourVisible(panel)), 'users who already have a key never see it');
}));

test('tour: walks through all four steps, Back works, Finish is locked until the key is verified', () => withEnv(async env => {
  await freshUser(env);
  const panel = await env.openPanel('');
  await panel.waitForSelector('#tour-overlay:not(.hidden)');
  assert.ok(await panel.locator('#tour-back').evaluate(e => e.classList.contains('hidden')));
  assert.equal(await panel.textContent('#tour-next'), "Let's go");
  await panel.click('#tour-next');
  assert.match(await title(panel), /Step 1: Open Google AI Studio/);
  assert.ok(await panel.locator('#tour-open').isVisible());
  assert.equal(await panel.locator('#tour-stage .mock-url').count(), 1);
  await panel.click('#tour-next');
  assert.match(await title(panel), /Step 2: Create and copy your key/);
  assert.equal(await panel.locator('.tour-list li').count(), 3);
  assert.match(await panel.textContent('.tour-list'), /Create API key/);
  await panel.click('#tour-back');
  assert.match(await title(panel), /Step 1/);
  await panel.click('#tour-next');
  await panel.click('#tour-next');
  assert.match(await title(panel), /Step 3: Paste your key here/);
  assert.equal(await panel.textContent('#tour-next'), 'Finish');
  assert.ok(await panel.locator('#tour-next').isDisabled(), 'cannot finish without a working key');
  assert.deepEqual(env.pageErrors, []);
}));

test('tour: "Open Google AI Studio" opens the right page in a new tab', () => withEnv(async env => {
  await freshUser(env);
  const panel = await env.openPanel('');
  await panel.waitForSelector('#tour-overlay:not(.hidden)');
  await panel.click('#tour-next');
  // Record the real chrome.tabs.create call (the sandbox cannot load aistudio.google.com itself).
  await panel.evaluate(() => {
    const real = chrome.tabs.create.bind(chrome.tabs);
    window.__created = [];
    chrome.tabs.create = async opts => { window.__created.push(opts.url); return real({ url: 'about:blank' }); };
  });
  const [opened] = await Promise.all([env.ctx.waitForEvent('page'), panel.click('#tour-open')]);
  assert.ok(opened);
  assert.deepEqual(await panel.evaluate(() => window.__created), ['https://aistudio.google.com/apikey']);
}));

test('tour: a bad key shows a friendly error, is not saved, and cannot finish', () => withEnv(async env => {
  env.ai.handler = () => ({ status: 400, body: JSON.stringify({ error: { message: 'API key not valid. Please pass a valid API key.' } }) });
  await freshUser(env);
  const panel = await env.openPanel('');
  await panel.waitForSelector('#tour-overlay:not(.hidden)');
  for (let i = 0; i < 3; i++) await panel.click('#tour-next');
  await panel.click('#tour-test'); // empty box
  assert.match(await panel.textContent('#tour-status'), /Paste your key first/);
  await panel.fill('#tour-key-input', 'definitely-not-a-key-1234567890');
  await panel.click('#tour-test');
  await panel.waitForFunction(() => /✗/.test(document.getElementById('tour-status').textContent));
  assert.match(await panel.textContent('#tour-status'), /isn't valid/);
  assert.equal(await env.storage('gemini_key'), undefined);
  assert.ok(await panel.locator('#tour-next').isDisabled());
  assert.ok(await panel.locator('#tour-test').isEnabled(), 'user can try again');
}));

test('tour: a good key is verified (header auth, not URL), saved, tour closes, and real scans use it', () => withEnv(async env => {
  env.ai.handler = (_b, url) => url.includes('googleapis')
    ? { status: 200, body: JSON.stringify(url.includes('/models?') ? { models: [] } : (env.ai.requests.length <= 1 ? okBody : { candidates: [{ content: { parts: [{ text: JSON.stringify(GOOD_RESULT) }] } }] })) }
    : { status: 500, body: '' };
  await freshUser(env);
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await panel.waitForSelector('#tour-overlay:not(.hidden)');
  for (let i = 0; i < 3; i++) await panel.click('#tour-next');
  await panel.fill('#tour-key-input', GOOD_KEY);
  await panel.press('#tour-key-input', 'Enter');
  await panel.waitForFunction(() => /✓/.test(document.getElementById('tour-status').textContent));
  assert.equal(await env.storage('gemini_key'), GOOD_KEY);
  assert.equal(env.ai.requests[0].headers['x-goog-api-key'], GOOD_KEY);
  assert.ok(!env.ai.requests[0].url.includes(GOOD_KEY));
  assert.ok(await panel.locator('#tour-next').isEnabled());
  await panel.click('#tour-next');
  assert.ok(!(await tourVisible(panel)));
  assert.equal(await env.storage('onboardingDone'), true);
  assert.ok(await panel.locator('#setup-link').evaluate(e => e.classList.contains('hidden')), 'banner hidden once a key exists');
  assert.equal(await panel.inputValue('#gemini-key-input'), GOOD_KEY, 'settings shows the saved key');

  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.equal(await panel.textContent('#res-title'), GOOD_RESULT.title);
  assert.ok(await panel.locator('#res-engine').evaluate(e => e.classList.contains('hidden')));
}));

test('tour: key that is valid but out of free quota (429) is still saved with a clear note', () => withEnv(async env => {
  env.ai.handler = () => ({ status: 429, body: JSON.stringify({ error: { message: 'quota' } }) });
  await freshUser(env);
  const panel = await env.openPanel('');
  await panel.waitForSelector('#tour-overlay:not(.hidden)');
  for (let i = 0; i < 3; i++) await panel.click('#tour-next');
  await panel.fill('#tour-key-input', GOOD_KEY);
  await panel.click('#tour-test');
  await panel.waitForFunction(() => /✓/.test(document.getElementById('tour-status').textContent));
  assert.match(await panel.textContent('#tour-status'), /free limit is used up/);
  assert.equal(await env.storage('gemini_key'), GOOD_KEY);
}));

test('tour: network failure while testing gives a plain message', () => withEnv(async env => {
  env.ai.handler = () => 'abort';
  await freshUser(env);
  const panel = await env.openPanel('');
  await panel.waitForSelector('#tour-overlay:not(.hidden)');
  for (let i = 0; i < 3; i++) await panel.click('#tour-next');
  await panel.fill('#tour-key-input', GOOD_KEY);
  await panel.click('#tour-test');
  await panel.waitForFunction(() => /✗/.test(document.getElementById('tour-status').textContent));
  assert.match(await panel.textContent('#tour-status'), /Couldn't reach Google/);
}));

test('tour: skipping keeps basic mode working, shows the setup banner, and the banner / settings button reopen the tour', () => withEnv(async env => {
  env.ai.handler = () => 'abort';
  await freshUser(env);
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await panel.waitForSelector('#tour-overlay:not(.hidden)');
  await panel.click('#tour-skip');
  assert.ok(!(await tourVisible(panel)));
  assert.equal(await env.storage('onboardingDone'), true);
  assert.ok(await panel.locator('#setup-link').isVisible());

  await env.scan(panel); // still works offline
  await panel.waitForSelector('#res-summary li', { timeout: 20000 });
  await panel.click('#rescan-btn');

  await panel.click('#setup-link');
  assert.ok(await tourVisible(panel));
  assert.match(await title(panel), /Welcome/);
  await panel.keyboard.press('Escape');
  assert.ok(!(await tourVisible(panel)), 'Escape closes the tour');

  await panel.click('#settings-toggle-btn');
  await panel.click('#show-tour-btn');
  assert.ok(await tourVisible(panel));
  await panel.click('#tour-skip');
}));

test('tour: layout fits a narrow side panel with no horizontal overflow on every step', () => withEnv(async env => {
  await freshUser(env);
  const panel = await env.openPanel('');
  await panel.setViewportSize({ width: 340, height: 640 });
  await panel.waitForSelector('#tour-overlay:not(.hidden)');
  for (let i = 0; i < 4; i++) {
    const overflow = await panel.evaluate(() => {
      const o = document.getElementById('tour-overlay');
      return o.scrollWidth - o.clientWidth;
    });
    assert.ok(overflow <= 1, `step ${i} overflows by ${overflow}px`);
    assert.ok(await panel.locator('#tour-next').isVisible());
    if (i < 3) await panel.click('#tour-next');
  }
}));

test('tour: animations exist and are disabled for users who prefer reduced motion', () => withEnv(async env => {
  await freshUser(env);
  const panel = await env.openPanel('');
  await panel.waitForSelector('#tour-overlay:not(.hidden)');
  await panel.click('#tour-next');
  await panel.click('#tour-next');
  assert.notEqual(await panel.locator('.mock-btn').evaluate(e => getComputedStyle(e).animationName), 'none');
  await panel.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await panel.locator('.mock-btn').evaluate(e => getComputedStyle(e).animationName), 'none');
}));

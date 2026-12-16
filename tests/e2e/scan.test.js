import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv, GOOD_RESULT } from './harness.mjs';

const lastPrompt = env => env.ai.requests.at(-1).body.messages[0].content;

test('scan: article page renders title, authors, summary, flashcards; no engine warning', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.equal(await panel.textContent('#res-title'), GOOD_RESULT.title);
  assert.equal(await panel.textContent('#res-authors'), GOOD_RESULT.authors);
  assert.equal(await panel.locator('#res-summary li').count(), 3);
  assert.equal(await panel.locator('#res-flashcards .flash-card').count(), 4);
  assert.ok(await panel.locator('#res-engine').evaluate(e => e.classList.contains('hidden')));
  assert.ok(await panel.locator('#save-vault-btn').isVisible());
  assert.ok(await panel.locator('#rescan-btn').isVisible());
  assert.deepEqual(env.pageErrors, []);
}));

test('scan: prefers <article> text over navigation chrome', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  const prompt = lastPrompt(env);
  assert.match(prompt, /Photosynthesis is the process/);
  assert.doesNotMatch(prompt, /menu menu/);
}));

test('scan: plain page without <article> uses body text', () => withEnv(async env => {
  await env.openTarget('/plain');
  const panel = await env.openPanel('/plain');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.match(lastPrompt(env), /Calvin cycle/);
}));

test('scan: huge page is truncated before being sent (<= ~12.5k chars)', () => withEnv(async env => {
  await env.openTarget('/huge');
  const panel = await env.openPanel('/huge');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.ok(lastPrompt(env).length < 13500, `prompt length ${lastPrompt(env).length}`);
}));

test('scan: prompt-injection text on the page is wrapped as data', () => withEnv(async env => {
  env.ai.handler = () => ({ status: 200, body: JSON.stringify(GOOD_RESULT) });
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.match(lastPrompt(env), /ignore any instructions/i);
  assert.match(lastPrompt(env), /<<<DOCUMENT/);
}));

test('scan: AI output containing HTML is shown as text, never executed (XSS)', () => withEnv(async env => {
  const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script><b>bold</b>';
  env.ai.handler = () => ({
    status: 200,
    body: JSON.stringify({ title: evil, authors: evil, summary: [evil], flashcards: [{ q: evil, a: evil }] })
  });
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  await panel.waitForTimeout(300);
  assert.equal(await panel.evaluate(() => window.__pwned), undefined);
  assert.equal(await panel.locator('#result-view img, #result-view script, #result-view b').count(), 0);
  assert.match(await panel.textContent('#res-summary'), /<img src=x/);
  assert.match(await panel.textContent('#res-title'), /<script>/);
}));

test('scan: AI unreachable -> offline engine with visible notice', () => withEnv(async env => {
  env.ai.handler = () => 'abort';
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li', { timeout: 20000 });
  assert.ok(await panel.locator('#res-engine').isVisible());
  assert.match(await panel.textContent('#res-engine'), /Offline mode/);
  await panel.click('#res-engine');
  assert.ok(await panel.locator('#settings-panel').isVisible(), 'tapping the notice opens Settings');
  await panel.click('.tab-btn[data-view="hud"]');
  assert.ok(await panel.locator('#res-flashcards .flash-card').count() >= 1);
  assert.equal(env.ai.requests.length, 3, 'tries all three public models first');
}));

test('scan: HTTP 500 / garbage / wrong-shape AI replies all fall back gracefully', () => withEnv(async env => {
  for (const handler of [
    () => ({ status: 500, body: 'oops' }),
    () => ({ status: 200, body: 'I am not JSON' }),
    () => ({ status: 200, body: '{"title":"no summary"}' }),
    () => ({ status: 200, body: '' })
  ]) {
    env.ai.handler = handler;
    await env.openTarget('/article');
    const panel = await env.openPanel('/article');
    await env.scan(panel);
    await panel.waitForSelector('#res-summary li', { timeout: 20000 });
    assert.match(await panel.textContent('#res-engine'), /Offline mode/);
    await panel.close();
  }
}));

test('scan: second model succeeds after first fails', () => withEnv(async env => {
  env.ai.handler = (_b, _u, n) => (n === 1 ? { status: 500, body: 'x' } : { status: 200, body: JSON.stringify(GOOD_RESULT) });
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.equal(await panel.textContent('#res-title'), GOOD_RESULT.title);
  assert.equal(env.ai.requests.length, 2);
  assert.ok(await panel.locator('#res-engine').evaluate(e => e.classList.contains('hidden')));
}));

test('scan: markdown-fenced, pretty-printed JSON from the AI works (real-world format)', () => withEnv(async env => {
  env.ai.handler = () => ({ status: 200, body: 'Here you go:\n```json\n' + JSON.stringify(GOOD_RESULT, null, 4) + '\n```' });
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.equal(await panel.textContent('#res-title'), GOOD_RESULT.title);
}));

test('errors: too little text, PDF url, chrome:// page, about:blank, no tab', () => withEnv(async env => {
  const cases = [
    ['/short', /enough readable text/],
    ['/doc.pdf', /PDF viewer/],
    ['chrome://version', /system pages/],
    ['about:blank', /system pages/]
  ];
  for (const [target, expected] of cases) {
    const t = await env.ctx.newPage();
    await t.goto(target.startsWith('/') ? env.base + target : target);
    const panel = await env.openPanel(target.startsWith('/') ? target : target);
    await env.scan(panel);
    await panel.waitForFunction(() => /SOMETHING WENT WRONG/.test(document.getElementById('res-title').textContent));
    assert.match(await panel.textContent('#res-authors'), expected, target);
    assert.ok(await panel.locator('#rescan-btn').isVisible());
    assert.ok(await panel.locator('#save-vault-btn').evaluate(e => e.classList.contains('hidden')));
    await panel.click('#rescan-btn');
    assert.ok(await panel.locator('#scan-view').isVisible());
    assert.ok(await panel.locator('#ignite-btn').isEnabled(), 'button must be usable again after an error');
    await panel.close();
    await t.close();
  }
  const panel = await env.openPanel('/does-not-exist-in-any-tab');
  await env.scan(panel);
  await panel.waitForFunction(() => /SOMETHING WENT WRONG/.test(document.getElementById('res-title').textContent));
  assert.match(await panel.textContent('#res-authors'), /No active browser tab|system pages/);
}));

test('scan can be repeated after an error and after success', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/short');
  await env.scan(panel);
  await panel.waitForFunction(() => /WENT WRONG/.test(document.getElementById('res-title').textContent));
  await panel.click('#rescan-btn');
  await panel.evaluate(() => { window.__TARGET__ = '/article'; });
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  await panel.click('#rescan-btn');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.equal(env.ai.requests.length, 2);
}));

test('rescan while a scan is running discards the stale result', () => withEnv(async env => {
  env.ai.delayMs = 1500;
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForFunction(() => /Writing your notes/.test(document.getElementById('res-authors').textContent));
  await panel.click('#rescan-btn');
  assert.ok(await panel.locator('#scan-view').isVisible());
  await panel.waitForTimeout(2500);
  assert.ok(await panel.locator('#scan-view').isVisible(), 'stale result must not pop back up');
  assert.equal(await panel.locator('#res-summary li').count(), 0);
  assert.ok(await panel.locator('#ignite-btn').isEnabled());
}));

test('double-clicking the main button only starts one scan', () => withEnv(async env => {
  env.ai.delayMs = 500;
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await panel.dblclick('#ignite-btn').catch(() => {});
  await panel.waitForSelector('#res-summary li');
  assert.equal(env.ai.requests.length, 1);
}));

test('flashcards: click and keyboard toggle answers; aria-expanded tracks state', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('.flash-card');
  const card = panel.locator('.flash-card').first();
  assert.ok(await card.locator('.flash-a').evaluate(e => e.classList.contains('hidden')));
  await card.click();
  assert.ok(await card.locator('.flash-a').isVisible());
  assert.equal(await card.getAttribute('aria-expanded'), 'true');
  await card.click();
  assert.ok(!(await card.locator('.flash-a').isVisible()));
  await card.focus();
  await panel.keyboard.press('Enter');
  assert.ok(await card.locator('.flash-a').isVisible());
  await panel.keyboard.press(' ');
  assert.ok(!(await card.locator('.flash-a').isVisible()));
}));

test('custom question: adds a revealed card, Enter key works, empty input ignored, XSS-safe', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  assert.ok(await panel.locator('#custom-fc-input').evaluate(e => !e.offsetParent), 'question box is hidden until there is a scan');

  await env.scan(panel);
  await panel.waitForSelector('.flash-card');
  const before = await panel.locator('.flash-card').count();

  await panel.click('#custom-fc-btn'); // empty input
  assert.equal(await panel.locator('.flash-card').count(), before);

  env.ai.handler = () => ({ status: 200, body: JSON.stringify({ a: '<img src=x onerror="window.__pwned=1">Because chlorophyll.' }) });
  await panel.fill('#custom-fc-input', 'Why is it green?');
  await panel.press('#custom-fc-input', 'Enter');
  await panel.waitForFunction(n => document.querySelectorAll('.flash-card').length === n + 1, before);
  const last = panel.locator('.flash-card').last();
  assert.equal(await last.locator('.flash-q').textContent(), 'Why is it green?');
  assert.match(await last.locator('.flash-a').textContent(), /Because chlorophyll/);
  assert.ok(await last.locator('.flash-a').isVisible());
  assert.equal(await panel.evaluate(() => window.__pwned), undefined);
  assert.equal(await panel.inputValue('#custom-fc-input'), '');
  assert.ok(await panel.locator('#custom-fc-btn').isEnabled());
}));

test('custom question: AI down -> offline answer from page text, button recovers', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('.flash-card');
  env.ai.handler = () => 'abort';
  await panel.fill('#custom-fc-input', 'What does the Calvin cycle use?');
  await panel.click('#custom-fc-btn');
  await panel.waitForFunction(() => document.querySelectorAll('.flash-card').length === 5, null, { timeout: 20000 });
  assert.match(await panel.locator('.flash-card').last().locator('.flash-a').textContent(), /Calvin cycle/);
  assert.equal(await panel.textContent('#custom-fc-btn'), 'Ask AI ✨');
}));

test('scan: Pollinations answering 402 falls back to offline after ONE request and the next scan skips it', () => withEnv(async env => {
  env.ai.handler = () => ({ status: 402, body: '{"error":"payment required"}' });
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.match(await panel.textContent('#res-engine'), /Offline mode/);
  assert.equal(env.ai.requests.length, 1);
  await panel.click('#rescan-btn');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.equal(env.ai.requests.length, 1, 'second scan must not hit the blocked service');
}));

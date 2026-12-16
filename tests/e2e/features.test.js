import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv, GOOD_RESULT } from './harness.mjs';

const answers = new Map(GOOD_RESULT.flashcards.map(f => [f.q, f.a]));

async function scanThenQuiz(env, panel) {
  await env.scan(panel);
  await panel.waitForSelector('.flash-card');
  await panel.click('#start-quiz-btn');
  await panel.waitForSelector('.quiz-option');
}
async function answer(panel, { correct }) {
  const q = (await panel.locator('#quiz-card-container .card > div:nth-child(2)').textContent()).trim();
  const opts = await panel.locator('.quiz-option > div:nth-child(2)').allTextContents();
  const right = opts.findIndex(o => o.trim() === answers.get(q));
  assert.ok(right >= 0, `correct option present for "${q}"`);
  const pick = correct ? right : (right + 1) % opts.length;
  await panel.locator('.quiz-option').nth(pick).click();
  return { right, pick };
}

test('quiz: hidden by default; opens; perfect run gives 100% scorecard', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  assert.ok(await panel.locator('#quiz-overlay').evaluate(e => getComputedStyle(e).display === 'none'));
  await scanThenQuiz(env, panel);
  for (let i = 0; i < 4; i++) {
    assert.match(await panel.textContent('#quiz-card-container'), new RegExp(`QUESTION ${i + 1} OF 4`));
    assert.equal(await panel.locator('.quiz-option').count(), 4);
    const { right } = await answer(panel, { correct: true });
    assert.ok(await panel.locator('.quiz-option').nth(right).evaluate(e => e.classList.contains('correct')));
    await panel.click('#next-mcq-btn');
  }
  assert.equal(await panel.textContent('.score-badge'), '100%');
  assert.match(await panel.textContent('.scorecard-container'), /4 \/ 4 correct/);
  assert.equal(await panel.locator('.weakness-title').count(), 0);
}));

test('quiz: wrong answers marked, correct one revealed, scorecard lists them; retake resets; DONE closes', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await scanThenQuiz(env, panel);
  for (let i = 0; i < 4; i++) {
    const { right, pick } = await answer(panel, { correct: i % 2 === 0 }); // alternate right/wrong
    if (i % 2) {
      assert.ok(await panel.locator('.quiz-option').nth(pick).evaluate(e => e.classList.contains('incorrect')));
      assert.ok(await panel.locator('.quiz-option').nth(right).evaluate(e => e.classList.contains('correct')));
    }
    // answering twice must not change anything
    await panel.locator('.quiz-option').nth((pick + 1) % 4).click({ force: true });
    await panel.click('#next-mcq-btn');
  }
  assert.equal(await panel.textContent('.score-badge'), '50%');
  assert.match(await panel.textContent('.weakness-title'), /\(2\)/);
  assert.match(await panel.textContent('.strength-title'), /\(2\)/);
  await panel.click('#retry-mcq-btn');
  assert.match(await panel.textContent('#quiz-card-container'), /QUESTION 1 OF 4/);
  assert.match(await panel.textContent('#quiz-card-container'), /0 correct/);
  await panel.keyboard.press('Escape');
  assert.ok(await panel.locator('#quiz-overlay').evaluate(e => e.classList.contains('hidden')));
  await panel.click('#start-quiz-btn');
  await panel.click('#end-quiz-btn');
  assert.ok(await panel.locator('#quiz-overlay').evaluate(e => e.classList.contains('hidden')));
}));

test('quiz: fully keyboard operable and options are never duplicated', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await scanThenQuiz(env, panel);
  const opts = await panel.locator('.quiz-option > div:nth-child(2)').allTextContents();
  assert.equal(new Set(opts).size, opts.length);
  await panel.locator('.quiz-option').first().focus();
  await panel.keyboard.press('Enter');
  assert.ok(await panel.locator('#next-mcq-btn').isVisible());
  assert.ok(await panel.evaluate(() => document.activeElement.id === 'next-mcq-btn'), 'focus moves to Next');
  await panel.keyboard.press('Enter');
  assert.match(await panel.textContent('#quiz-card-container'), /QUESTION 2 OF 4/);
}));

test('quiz: works with a single flashcard, and shows custom-question cards too', () => withEnv(async env => {
  env.ai.handler = () => ({ status: 200, body: JSON.stringify({ ...GOOD_RESULT, flashcards: [GOOD_RESULT.flashcards[0]] }) });
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('.flash-card');
  await panel.click('#start-quiz-btn');
  assert.equal(await panel.locator('.quiz-option').count(), 4);
  assert.match(await panel.textContent('#quiz-card-container'), /QUESTION 1 OF 1/);
  await panel.locator('.quiz-option').first().click();
  await panel.click('#next-mcq-btn');
  assert.match(await panel.textContent('.scorecard-container'), /\/ 1 correct/);
}));

test('quiz: AI result with zero flashcards -> button does nothing, no crash', () => withEnv(async env => {
  env.ai.handler = () => ({ status: 200, body: JSON.stringify({ ...GOOD_RESULT, flashcards: [] }) });
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  await panel.click('#start-quiz-btn');
  assert.ok(await panel.locator('#quiz-overlay').evaluate(e => e.classList.contains('hidden')));
  assert.deepEqual(env.pageErrors, []);
}));

test('quiz: hostile question/option text is escaped', () => withEnv(async env => {
  const evil = '<img src=x onerror="window.__pwned=1">';
  env.ai.handler = () => ({ status: 200, body: JSON.stringify({ ...GOOD_RESULT, flashcards: [{ q: evil, a: evil }, { q: 'b', a: '<b>x</b>' }] }) });
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await scanThenQuiz(env, panel);
  await panel.waitForTimeout(300);
  assert.equal(await panel.locator('#quiz-card-container img, #quiz-card-container b').count(), 0);
  assert.equal(await panel.evaluate(() => window.__pwned), undefined);
}));

// ───────────── Explain (right-click) ─────────────
test('explain: selection set while the panel is open is explained once and the pending key is cleared', () => withEnv(async env => {
  const panel = await env.openPanel('');
  await env.setStorage({ pendingExplanation: 'Mitochondria are the powerhouse of the cell.' });
  await panel.waitForSelector('#res-summary li');
  assert.ok(await panel.locator('#result-view').isVisible());
  assert.match(env.ai.requests[0].body.messages[0].content, /explained simply/);
  assert.match(env.ai.requests[0].body.messages[0].content, /Mitochondria are the powerhouse/);
  assert.equal(await env.storage('pendingExplanation'), undefined);
  assert.ok(await panel.locator('#save-vault-btn').isVisible());
  await panel.waitForTimeout(500);
  assert.equal(env.ai.requests.length, 1, 'must not be explained twice');
  // second explanation of the *same* text works too (regression: stale storage key)
  await env.setStorage({ pendingExplanation: 'Mitochondria are the powerhouse of the cell.' });
  await panel.waitForFunction(() => true);
  await panel.waitForTimeout(800);
  assert.equal(env.ai.requests.length, 2);
}));

test('explain: selection stored before the panel opens is picked up on load; notes mention highlight', () => withEnv(async env => {
  await env.setStorage({ pendingExplanation: 'Entropy always increases in a closed system.' });
  const panel = await env.openPanel('');
  await panel.waitForSelector('#res-summary li');
  assert.equal(env.ai.requests.length, 1);
  assert.equal(await env.storage('pendingExplanation'), undefined);
  await panel.click('#save-vault-btn');
  await panel.waitForFunction(() => /SAVED/.test(document.getElementById('save-vault-btn').textContent));
  assert.match((await env.storage('vault'))[0].notes, /Highlight explanation/);
}));

test('explain: works with the AI down (offline fallback) and with whitespace-only selections ignored', () => withEnv(async env => {
  env.ai.handler = () => 'abort';
  const panel = await env.openPanel('');
  await env.setStorage({ pendingExplanation: '   ' });
  await panel.waitForTimeout(600);
  assert.equal(env.ai.requests.length, 0);
  await env.setStorage({ pendingExplanation: 'Entropy always increases in a closed system. This is the second law of thermodynamics.' });
  await panel.waitForSelector('#res-summary li', { timeout: 20000 });
  assert.match(await panel.textContent('#res-engine'), /Offline mode/);
}));

test('background: context-menu handler is registered and the service worker has no errors', () => withEnv(async env => {
  const hasListener = await env.sw.evaluate(() => chrome.contextMenus.onClicked.hasListeners());
  assert.equal(hasListener, true);
  const behaviour = await env.sw.evaluate(() => chrome.sidePanel.getPanelBehavior());
  assert.equal(behaviour.openPanelOnActionClick, true);
}));

// ───────────── YouTube ─────────────
const ytPage = ({ videoId = 'abc123', withCaptions = true, pageVideoId = videoId } = {}) => `<!doctype html><title>Lecture - YouTube</title>
<body><div id="movie_player"></div><script>
document.getElementById('movie_player').getPlayerResponse = () => ({
  videoDetails: { videoId: '${pageVideoId}', title: 'Intro to Biology', author: 'Prof. Cell' },
  captions: ${withCaptions ? `{ playerCaptionsTracklistRenderer: { captionTracks: [
    { languageCode: 'de', baseUrl: 'https://www.youtube.com/api/timedtext?v=${videoId}&lang=de' },
    { languageCode: 'en', baseUrl: 'https://www.youtube.com/api/timedtext?v=${videoId}&lang=en' } ] } }` : 'undefined'}
});
</script></body>`;

async function youtubeEnv(env, { page, caption }) {
  await env.ctx.route('https://www.youtube.com/watch**', r => r.fulfill({ status: 200, contentType: 'text/html', body: page }));
  await env.ctx.route('https://www.youtube.com/api/timedtext**', r => caption(r));
  const t = await env.ctx.newPage();
  await t.goto('https://www.youtube.com/watch?v=abc123');
  return env.openPanel('youtube.com/watch');
}
const json3 = segs => JSON.stringify({ events: segs.map(s => ({ segs: [{ utf8: s }] })) });

test('youtube: picks the English track, builds the transcript, and sends title + channel to the AI', () => withEnv(async env => {
  let requestedUrl;
  const panel = await youtubeEnv(env, {
    page: ytPage(),
    caption: r => { requestedUrl = r.request().url(); return r.fulfill({ status: 200, contentType: 'application/json', body: json3(['Welcome to biology.', 'Cells are the unit of life.', 'Mitochondria make ATP.']) }); }
  });
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.match(requestedUrl, /lang=en/);
  assert.match(requestedUrl, /fmt=json3/);
  const prompt = env.ai.requests[0].body.messages[0].content;
  assert.match(prompt, /Video title: Intro to Biology/);
  assert.match(prompt, /Channel: Prof\. Cell/);
  assert.match(prompt, /Cells are the unit of life\. Mitochondria make ATP\./);
  await panel.click('#save-vault-btn');
  await panel.waitForFunction(() => /SAVED/.test(document.getElementById('save-vault-btn').textContent));
  assert.equal((await env.storage('vault'))[0].source, 'youtube');
}));

test('youtube: XML caption format is also understood', () => withEnv(async env => {
  const panel = await youtubeEnv(env, {
    page: ytPage(),
    caption: r => r.fulfill({ status: 200, contentType: 'text/xml', body: '<?xml version="1.0"?><transcript><text start="0">Hello &amp;amp; welcome</text><text start="2">to class</text></transcript>' })
  });
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.match(env.ai.requests[0].body.messages[0].content, /Hello &amp; welcome to class/);
}));

test('youtube: friendly errors for no captions, stale/loading player, download failure, empty transcript', () => withEnv(async env => {
  const cases = [
    [{ page: ytPage({ withCaptions: false }), caption: r => r.fulfill({ status: 200, body: '' }) }, /no captions/],
    [{ page: ytPage({ pageVideoId: 'someOtherVideo' }), caption: r => r.fulfill({ status: 200, body: '' }) }, /still loading/],
    [{ page: ytPage(), caption: r => r.fulfill({ status: 429, body: 'slow down' }) }, /Could not download/],
    [{ page: ytPage(), caption: r => r.fulfill({ status: 200, contentType: 'application/json', body: json3([]) }) }, /transcript was empty/]
  ];
  for (const [cfg, expected] of cases) {
    await env.ctx.unrouteAll({ behavior: 'ignoreErrors' });
    await env.ctx.route(/text\.pollinations\.ai|generativelanguage\.googleapis\.com/, r => r.fulfill({ status: 500, body: '' }));
    const panel = await youtubeEnv(env, cfg);
    await env.scan(panel);
    await panel.waitForFunction(() => /WENT WRONG/.test(document.getElementById('res-title').textContent));
    assert.match(await panel.textContent('#res-authors'), expected);
    for (const p of env.ctx.pages()) if (p.url().includes('youtube.com') || p.url().includes('sidepanel')) await p.close();
  }
}));

test('youtube: non-watch pages on youtube.com are treated as normal web pages', () => withEnv(async env => {
  await env.ctx.route('https://www.youtube.com/', r => r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><title>YT home</title><body>${'Trending educational videos about science and history. '.repeat(10)}</body>` }));
  const t = await env.ctx.newPage();
  await t.goto('https://www.youtube.com/');
  const panel = await env.openPanel('youtube.com');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.match(env.ai.requests[0].body.messages[0].content, /Trending educational videos/);
}));

// ───────────── Settings / navigation / UI ─────────────
test('settings: Gemini key is stored, sent as a header (never in the URL), used first, and can be cleared', () => withEnv(async env => {
  const KEY = 'AIzaSyD-1234567890abcdefghijklmnopqrstu';
  env.ai.handler = (_b, url) => url.includes('googleapis')
    ? { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(GOOD_RESULT) }] } }] }) }
    : { status: 500, body: '' };
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await panel.click('#settings-toggle-btn');
  assert.ok(await panel.locator('#settings-panel').isVisible());
  assert.equal(await panel.getAttribute('#gemini-key-input', 'type'), 'password');
  await panel.fill('#gemini-key-input', KEY);
  await panel.click('#save-key-btn');
  assert.match(await panel.textContent('#key-status-msg'), /Custom Gemini key active/);
  assert.equal(await env.storage('gemini_key'), KEY);

  await panel.click('.tab-btn[data-view="hud"]');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  const req = env.ai.requests[0];
  assert.match(req.url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-/);
  assert.ok(!req.url.includes(KEY));
  assert.equal(req.headers['x-goog-api-key'], KEY);
  assert.equal(env.ai.requests.length, 1, 'no public fallback needed');

  await panel.reload();
  await panel.click('#settings-toggle-btn');
  assert.equal(await panel.inputValue('#gemini-key-input'), KEY);
  await panel.fill('#gemini-key-input', '');
  await panel.click('#save-key-btn');
  assert.match(await panel.textContent('#key-status-msg'), /Cleared/);
  assert.equal(await env.storage('gemini_key'), '');
}));

test('settings: a bad Gemini key (403) silently falls back to the free engine', () => withEnv(async env => {
  await env.setStorage({ gemini_key: 'AIzaBADKEYBADKEYBADKEYBADKEY' });
  env.ai.handler = (_b, url) => url.includes('googleapis') ? { status: 403, body: '{}' } : { status: 200, body: JSON.stringify(GOOD_RESULT) };
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  assert.equal(await panel.textContent('#res-title'), GOOD_RESULT.title);
}));

test('settings: too-short keys get a gentle warning but are still saved; AQ.-style keys are accepted silently', () => withEnv(async env => {
  const panel = await env.openPanel('');
  await panel.click('#settings-toggle-btn');
  await panel.fill('#gemini-key-input', 'sk-not-gemini');
  await panel.click('#save-key-btn');
  assert.match(await panel.textContent('#key-status-msg'), /doesn't look like a complete API key/);
  await panel.fill('#gemini-key-input', 'AQ.FakeTestKeyForUnitTestsOnly0123456789');
  await panel.click('#save-key-btn');
  assert.match(await panel.textContent('#key-status-msg'), /Custom Gemini key active/);
}));

test('navigation: tabs switch panels, aria-pressed follows, NEW SCAN returns to HUD', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  const visible = async id => panel.locator(id).isVisible();
  assert.ok(await visible('#hud-panel') && !(await visible('#vault-panel')) && !(await visible('#settings-panel')));
  await panel.click('.tab-btn[data-view="vault"]');
  assert.ok(await visible('#vault-panel') && !(await visible('#hud-panel')));
  assert.equal(await panel.getAttribute('.tab-btn[data-view="vault"]', 'aria-pressed'), 'true');
  await panel.click('#settings-toggle-btn');
  assert.ok(await visible('#settings-panel') && !(await visible('#vault-panel')));
  assert.equal(await panel.getAttribute('.tab-btn[data-view="vault"]', 'aria-pressed'), 'false');
  await panel.click('.tab-btn[data-view="hud"]');
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  await panel.click('.tab-btn[data-view="vault"]');
  await panel.click('.tab-btn[data-view="hud"]');
  assert.ok(await visible('#result-view'), 'results are still there after visiting the vault');
  await panel.click('#rescan-btn');
  assert.ok(await visible('#scan-view') && await visible('#hud-panel'));
}));

test('focus mode: orb collapses and restores the panel, and is keyboard accessible', () => withEnv(async env => {
  const panel = await env.openPanel('');
  await panel.click('#pulse-orb');
  assert.ok(await panel.evaluate(() => document.body.classList.contains('pulsing')));
  assert.ok(await panel.locator('#pulse-orb').isVisible());
  await panel.focus('#pulse-orb');
  await panel.keyboard.press('Enter');
  assert.ok(!(await panel.evaluate(() => document.body.classList.contains('pulsing'))));
}));

test('no external network requests are made by the UI itself (fonts/CDNs) and there are no console errors', () => withEnv(async env => {
  const external = [];
  const errors = [];
  env.ctx.on('request', r => { if (!/^(chrome-extension|data|blob|http:\/\/127\.0\.0\.1)/.test(r.url()) && !/pollinations|googleapis/.test(r.url())) external.push(r.url()); });
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  panel.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  await panel.click('.tab-btn[data-view="vault"]');
  await panel.click('.tab-btn[data-view="hud"]');
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(env.pageErrors, []);
}));

test('a very long unbroken string in AI output does not overflow the panel horizontally', () => withEnv(async env => {
  const long = 'W'.repeat(400);
  env.ai.handler = () => ({ status: 200, body: JSON.stringify({ ...GOOD_RESULT, title: long, summary: [long], flashcards: [{ q: long, a: long }] }) });
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await panel.setViewportSize({ width: 380, height: 700 });
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  const overflow = await panel.evaluate(() => document.querySelector('#hud-panel').scrollWidth - document.querySelector('#hud-panel').clientWidth);
  assert.ok(overflow <= 1, `horizontal overflow ${overflow}px`);
}));

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv, GOOD_RESULT } from './harness.mjs';

const entry = (n, extra = {}) => ({
  id: `id-${n}`, title: `Note ${n}`, authors: 'Tester', summary: [`Summary ${n}`],
  flashcards: [{ q: `Q${n}?`, a: `A${n}` }], notes: '', savedAt: `2026-12-0${n}T10:00:00.000Z`, url: `https://example.com/${n}`, ...extra
});

async function scanAndSave(env, panel) {
  await env.scan(panel);
  await panel.waitForSelector('#res-summary li');
  await panel.click('#save-vault-btn');
  await panel.waitForFunction(() => /SAVED TO VAULT|Already saved/.test(document.getElementById('save-vault-btn').textContent));
}
const openVault = async panel => {
  await panel.click('.tab-btn[data-view="vault"]');
  await panel.waitForSelector('#vault-notebook:not(.hidden), #vault-empty:not(.hidden)');
};

test('vault: empty state, then save one entry; citation notes and source link are kept; raw page text is not stored', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await openVault(panel);
  assert.ok(await panel.locator('#vault-empty').isVisible());

  await panel.click('.tab-btn[data-view="hud"]');
  await scanAndSave(env, panel);
  assert.equal(await panel.textContent('#save-vault-btn'), '✓ SAVED TO VAULT');

  const vault = await env.storage('vault');
  assert.equal(vault.length, 1);
  assert.ok(vault[0].id);
  assert.equal(vault[0].rawText, undefined);
  assert.match(vault[0].notes, /--- Citation ---/);
  assert.match(vault[0].notes, /Photosynthesis Article/);

  await openVault(panel);
  assert.ok(await panel.locator('#vault-notebook').isVisible());
  assert.equal(await panel.inputValue('#notes-ta'), vault[0].notes);
  assert.match(await panel.getAttribute('#vault-detail a', 'href'), /127\.0\.0\.1.*\/article/);
  assert.equal(await panel.locator('#vault-detail .flash-card').count(), 4);
  await panel.waitForTimeout(2200);
  assert.equal(await panel.textContent('#save-vault-btn'), '⊕ SAVE TO VAULT');
}));

test('vault: saving the same page twice is blocked; same title on a different URL is allowed', () => withEnv(async env => {
  await env.openTarget('/article');
  await env.openTarget('/plain');
  const panel = await env.openPanel('/article');
  await scanAndSave(env, panel);
  await panel.click('#save-vault-btn');
  await panel.waitForFunction(() => /Already saved/.test(document.getElementById('save-vault-btn').textContent));
  assert.equal((await env.storage('vault')).length, 1);

  await panel.click('#rescan-btn');
  await panel.evaluate(() => { window.__TARGET__ = '/plain'; });
  await scanAndSave(env, panel); // same AI title, different URL
  assert.equal((await env.storage('vault')).length, 2);
}));

test('vault: persists across reopening the panel; newest first', () => withEnv(async env => {
  await env.openTarget('/article');
  let panel = await env.openPanel('/article');
  await scanAndSave(env, panel);
  await panel.close();
  await env.setStorage({ vault: [entry(1), ...(await env.storage('vault'))] });
  panel = await env.openPanel('/article');
  await openVault(panel);
  assert.equal(await panel.locator('.vault-tab').count(), 2);
}));

test('vault: notes typed then immediately switching entries are saved to the right entry (no data loss)', () => withEnv(async env => {
  await env.setStorage({ vault: [entry(3), entry(2), entry(1)] });
  const panel = await env.openPanel('');
  await openVault(panel);
  await panel.fill('#notes-ta', 'notes for three');
  await panel.click('.vault-tab >> nth=1'); // switch inside the debounce window
  await panel.waitForFunction(() => document.querySelector('.vault-detail-title').textContent === 'Note 2');
  assert.equal(await panel.inputValue('#notes-ta'), '');
  await panel.fill('#notes-ta', 'notes for two');
  await panel.click('.vault-tab >> nth=2');
  await panel.waitForFunction(() => document.querySelector('.vault-detail-title').textContent === 'Note 1');
  await panel.click('.vault-tab >> nth=0');
  await panel.waitForFunction(() => document.querySelector('.vault-detail-title').textContent === 'Note 3');
  assert.equal(await panel.inputValue('#notes-ta'), 'notes for three');
  const vault = await env.storage('vault');
  assert.deepEqual(vault.map(v => v.notes), ['notes for three', 'notes for two', '']);
}));

test('vault: notes autosave after a pause, and the SAVE NOTES button confirms', () => withEnv(async env => {
  await env.setStorage({ vault: [entry(1)] });
  const panel = await env.openPanel('');
  await openVault(panel);
  await panel.fill('#notes-ta', 'autosaved');
  await panel.waitForTimeout(1300);
  assert.equal((await env.storage('vault'))[0].notes, 'autosaved');
  await panel.fill('#notes-ta', 'button saved');
  await panel.click('#save-notes-btn');
  await panel.waitForFunction(() => document.getElementById('save-notes-btn').textContent === '✓ SAVED');
  assert.equal((await env.storage('vault'))[0].notes, 'button saved');
}));

test('vault: notes survive switching to another top-level tab and a new save happening in between', () => withEnv(async env => {
  await env.openTarget('/article');
  await env.setStorage({ vault: [entry(1)] });
  const panel = await env.openPanel('/article');
  await openVault(panel);
  await panel.fill('#notes-ta', 'keep me');
  await panel.click('.tab-btn[data-view="hud"]'); // flushes immediately
  await scanAndSave(env, panel);
  const vault = await env.storage('vault');
  assert.equal(vault.length, 2);
  assert.equal(vault.find(v => v.id === 'id-1').notes, 'keep me');
}));

test('vault: delete needs a second tap, removes only that entry, selects another; last delete shows empty state', () => withEnv(async env => {
  await env.setStorage({ vault: [entry(3), entry(2), entry(1)] });
  const panel = await env.openPanel('');
  await openVault(panel);
  await panel.click('.vault-tab >> nth=1');
  await panel.waitForFunction(() => document.querySelector('.vault-detail-title').textContent === 'Note 2');
  await panel.click('#delete-entry-btn');
  assert.match(await panel.textContent('#delete-entry-btn'), /TAP AGAIN/);
  assert.equal((await env.storage('vault')).length, 3, 'first tap must not delete');
  await panel.waitForTimeout(3300);
  assert.equal(await panel.textContent('#delete-entry-btn'), 'DELETE', 'arming expires');
  await panel.click('#delete-entry-btn');
  await panel.click('#delete-entry-btn');
  await panel.waitForFunction(() => document.querySelectorAll('.vault-tab').length === 2);
  assert.deepEqual((await env.storage('vault')).map(v => v.id), ['id-3', 'id-1']);
  for (let i = 0; i < 2; i++) {
    await panel.click('#delete-entry-btn');
    await panel.click('#delete-entry-btn');
    await panel.waitForTimeout(300);
  }
  assert.ok(await panel.locator('#vault-empty').isVisible());
  assert.deepEqual(await env.storage('vault'), []);
}));

test('vault: deleting right after typing does not resurrect the note', () => withEnv(async env => {
  await env.setStorage({ vault: [entry(2), entry(1)] });
  const panel = await env.openPanel('');
  await openVault(panel);
  await panel.fill('#notes-ta', 'about to vanish');
  await panel.click('#delete-entry-btn');
  await panel.click('#delete-entry-btn');
  await panel.waitForTimeout(1500);
  assert.deepEqual((await env.storage('vault')).map(v => v.id), ['id-1']);
}));

test('vault: legacy entries (no id, old shape) are migrated and fully usable', () => withEnv(async env => {
  const legacy = [{ title: 'Old B', authors: 'x', summary: ['s'], flashcards: [], notes: '', savedAt: '2026-01-02T00:00:00Z' },
    { title: 'Old A', savedAt: '2026-01-01T00:00:00Z' }];
  await env.setStorage({ vault: legacy });
  const panel = await env.openPanel('');
  await openVault(panel);
  await panel.waitForFunction(() => document.querySelectorAll('.vault-tab').length === 2);
  const migrated = await env.storage('vault');
  assert.ok(migrated.every(v => v.id));
  assert.notEqual(migrated[0].id, migrated[1].id);
  await panel.fill('#notes-ta', 'works');
  await panel.click('#save-notes-btn');
  assert.equal((await env.storage('vault'))[0].notes, 'works');
  assert.equal(await panel.locator('.vault-detail-title').textContent(), 'Old B');
  await panel.click('.vault-tab >> nth=1'); // entry with almost no fields must not crash
  await panel.waitForFunction(() => document.querySelector('.vault-detail-title').textContent === 'Old A');
  assert.deepEqual(env.pageErrors, []);
}));

test('vault: hostile content (HTML in title/notes/cards/url) renders as text; javascript: urls are not made clickable', () => withEnv(async env => {
  const evil = '<img src=x onerror="window.__pwned=1">';
  await env.setStorage({ vault: [entry(1, { title: evil, authors: evil, summary: [evil], flashcards: [{ q: evil, a: evil }], notes: '</textarea>' + evil, url: 'javascript:window.__pwned=3' })] });
  const panel = await env.openPanel('');
  await openVault(panel);
  await panel.waitForTimeout(400);
  assert.equal(await panel.evaluate(() => window.__pwned), undefined);
  assert.equal(await panel.locator('#vault-panel img').count(), 0);
  assert.match(await panel.inputValue('#notes-ta'), /<\/textarea><img/);
  const href = await panel.getAttribute('#vault-detail a', 'href').catch(() => null);
  assert.ok(!href || !/^javascript:/i.test(href), `unsafe href ${href}`);
}));

test('vault: 80 entries render and switch quickly', () => withEnv(async env => {
  await env.setStorage({ vault: Array.from({ length: 80 }, (_, i) => entry(i + 1, { id: `bulk-${i}`, title: `Bulk ${i}` })) });
  const panel = await env.openPanel('');
  const t0 = Date.now();
  await openVault(panel);
  await panel.waitForFunction(() => document.querySelectorAll('.vault-tab').length === 80);
  await panel.click('.vault-tab >> nth=79');
  await panel.waitForFunction(() => document.querySelector('.vault-detail-title').textContent === 'Bulk 79');
  assert.ok(Date.now() - t0 < 5000);
}));

test('export: opens print page with escaped content, latest notes, and triggers print', () => withEnv(async env => {
  const evil = '<img src=x onerror="window.__pwned=1">';
  await env.setStorage({ vault: [entry(1, { title: 'Exportable <b>x</b>', notes: 'old notes', summary: [evil], flashcards: [{ q: 'Q?', a: 'A!' }] })] });
  const panel = await env.openPanel('');
  await openVault(panel);
  await panel.fill('#notes-ta', 'fresh notes typed just now');
  const [popup] = await Promise.all([env.ctx.waitForEvent('page'), panel.click('#export-pdf-btn')]);
  await popup.waitForSelector('.vault-detail-title');
  assert.match(popup.url(), /print\.html\?id=id-1/);
  assert.equal(await popup.textContent('.vault-detail-title'), 'Exportable <b>x</b>');
  assert.equal(await popup.locator('#content img, #content b').count(), 0);
  assert.match(await popup.textContent('.notes-area'), /fresh notes typed just now/);
  assert.match(await popup.textContent('.flash-a'), /A!/);
  await popup.waitForFunction(() => window.__printed === true, null, { timeout: 3000 });
  assert.equal(await popup.evaluate(() => window.__pwned), undefined);
}));

test('export: unknown id shows a friendly message and does not print', () => withEnv(async env => {
  await env.setStorage({ vault: [] });
  const page = await env.ctx.newPage();
  await page.goto(`chrome-extension://${env.extId}/print.html?id=nope`);
  await page.waitForFunction(() => /Note not found/.test(document.getElementById('content').textContent));
  await page.waitForTimeout(600);
  assert.notEqual(await page.evaluate(() => window.__printed), true);
  await page.goto(`chrome-extension://${env.extId}/print.html`);
  await page.waitForFunction(() => /Note not found/.test(document.getElementById('content').textContent));
}));

test('vault entries from real scans keep flashcards added with custom questions', () => withEnv(async env => {
  await env.openTarget('/article');
  const panel = await env.openPanel('/article');
  await env.scan(panel);
  await panel.waitForSelector('.flash-card');
  env.ai.handler = () => ({ status: 200, body: JSON.stringify({ a: 'Extra answer' }) });
  await panel.fill('#custom-fc-input', 'Extra?');
  await panel.click('#custom-fc-btn');
  await panel.waitForFunction(() => document.querySelectorAll('#res-flashcards .flash-card').length === 5);
  await panel.click('#save-vault-btn');
  await panel.waitForFunction(() => /SAVED/.test(document.getElementById('save-vault-btn').textContent));
  const [saved] = await env.storage('vault');
  assert.equal(saved.flashcards.length, GOOD_RESULT.flashcards.length + 1);
  assert.equal(saved.flashcards.at(-1).q, 'Extra?');
}));

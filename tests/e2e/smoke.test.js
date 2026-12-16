import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withEnv } from './harness.mjs';

test('smoke: extension loads and a scan renders results', async () => {
  await withEnv(async env => {
    assert.match(env.extId, /^[a-p]{32}$/);
    await env.openTarget('/article');
    const panel = await env.openPanel('/article');
    await panel.click('#ignite-btn');
    await panel.waitForSelector('#res-summary li', { timeout: 15000 });
    assert.equal(await panel.textContent('#res-title'), 'Photosynthesis Explained');
    assert.equal(await panel.locator('#res-flashcards .flash-card').count(), 4);
    console.log('AI requests:', env.ai.requests.length, 'pageErrors:', env.pageErrors);
  });
});

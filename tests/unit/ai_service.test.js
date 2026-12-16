import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  AiService, parseJsonLoose, repairJsonControlChars, normalizeResult, resetProviderState
} from '../../ai_service.js';

const GOOD = { title: 'T', authors: 'A', summary: ['one', 'two'], flashcards: [{ q: 'q1', a: 'a1' }] };

describe('parseJsonLoose', () => {
  test('parses plain JSON', () => assert.deepEqual(parseJsonLoose(JSON.stringify(GOOD)), GOOD));
  test('parses pretty-printed JSON (regression: newlines used to break parsing)', () => {
    assert.deepEqual(parseJsonLoose(JSON.stringify(GOOD, null, 2)), GOOD);
  });
  test('strips ```json fences and chatter', () => {
    assert.deepEqual(parseJsonLoose('Sure!\n```json\n' + JSON.stringify(GOOD, null, 2) + '\n```\nDone'), GOOD);
  });
  test('repairs raw newlines/tabs inside string values', () => {
    const raw = '{"title":"Line1\nLine2\tTabbed","summary":["a"]}';
    assert.equal(parseJsonLoose(raw).title, 'Line1\nLine2\tTabbed');
  });
  test('keeps escaped quotes and backslashes intact', () => {
    const raw = '{"title":"He said \\"hi\\" \\\\ ok","summary":["a"]}';
    assert.equal(parseJsonLoose(raw).title, 'He said "hi" \\ ok');
  });
  test('returns null for garbage / empty / arrays / non-strings', () => {
    for (const bad of ['', null, undefined, 42, 'no json here', '{broken', '[1,2,3]', '{"a":}']) {
      assert.equal(parseJsonLoose(bad), null, String(bad));
    }
  });
  test('repairJsonControlChars leaves structural whitespace alone', () => {
    assert.equal(repairJsonControlChars('{\n  "a": "x"\n}'), '{\n  "a": "x"\n}');
  });
});

describe('normalizeResult', () => {
  test('accepts a good object', () => assert.deepEqual(normalizeResult(GOOD), GOOD));
  test('rejects missing / empty summary', () => {
    assert.equal(normalizeResult({ title: 'x' }), null);
    assert.equal(normalizeResult({ title: 'x', summary: [] }), null);
    assert.equal(normalizeResult(null), null);
  });
  test('coerces string summary, question/answer keys, and drops broken cards', () => {
    const r = normalizeResult({
      summary: '- first\n- second',
      flashcards: [{ question: 'Q', answer: 'A' }, { q: '', a: 'x' }, null, { q: 'only q' }]
    });
    assert.deepEqual(r.summary, ['first', 'second']);
    assert.deepEqual(r.flashcards, [{ q: 'Q', a: 'A' }]);
    assert.equal(r.title, 'Untitled');
    assert.equal(r.authors, 'Unknown');
  });
});

const LONG = 'Photosynthesis converts light energy into chemical energy stored in glucose. '
  + 'Chlorophyll absorbs mostly red and blue light while reflecting green light. '
  + 'The light reactions occur in the thylakoid membranes of the chloroplast. '
  + 'The Calvin cycle uses ATP and NADPH to fix carbon dioxide into sugars. '
  + 'Plants release oxygen as a by-product of splitting water molecules. '
  + 'Short one. ';

describe('offline engine', () => {
  test('produces a well-formed result from normal text', () => {
    const r = AiService.extractOfflineSummaryAndFlashcards(LONG);
    assert.equal(r.engine, 'offline');
    assert.ok(r.summary.length >= 1 && r.summary.length <= 4);
    assert.ok(r.flashcards.length >= 1);
    assert.ok(r.title.length <= 60);
    r.flashcards.forEach(f => { assert.ok(f.q && f.a); });
  });
  test('summary keeps document order and only uses real sentences', () => {
    const r = AiService.extractOfflineSummaryAndFlashcards(LONG);
    const idx = r.summary.map(s => LONG.indexOf(s));
    assert.ok(idx.every(i => i >= 0));
    assert.deepEqual([...idx].sort((a, b) => a - b), idx);
  });
  test('never throws on weird input', () => {
    for (const input of ['', '   ', null, undefined, '!!!', 'a', 'x'.repeat(100000), '日本語のテキスト。です。', '<script>alert(1)</script>']) {
      const r = AiService.extractOfflineSummaryAndFlashcards(input);
      assert.ok(Array.isArray(r.summary) && r.summary.length > 0, String(input).slice(0, 20));
      assert.ok(Array.isArray(r.flashcards));
    }
  });
  test('text without punctuation still yields a summary', () => {
    const r = AiService.extractOfflineSummaryAndFlashcards('just some words with no punctuation at all but long enough to count');
    assert.ok(r.summary[0].length > 0);
  });
});

describe('offlineAnswer', () => {
  test('picks the sentence with the most keyword overlap', () => {
    assert.match(AiService.offlineAnswer('Where does the Calvin cycle happen?', LONG), /Calvin cycle/);
    assert.match(AiService.offlineAnswer('what absorbs red light', LONG), /Chlorophyll/);
  });
  test('gives a clear message when nothing matches', () => {
    assert.match(AiService.offlineAnswer('quantum chromodynamics', LONG), /No direct reference/);
    assert.match(AiService.offlineAnswer('x', ''), /No direct reference/);
  });
});

describe('providers (mocked network)', () => {
  const realFetch = globalThis.fetch;
  let store;
  let calls;

  beforeEach(() => {
    store = {};
    calls = [];
    resetProviderState();
    globalThis.chrome = { storage: { local: { get: async k => (typeof k === 'string' ? { [k]: store[k] } : store) } } };
  });
  afterEach(() => { globalThis.fetch = realFetch; delete globalThis.chrome; });

  const jsonResponse = (body, ok = true, status = 200) => ({ ok, status, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

  test('uses public model output when valid (pretty-printed JSON)', async () => {
    globalThis.fetch = async url => { calls.push(url); return jsonResponse(JSON.stringify(GOOD, null, 2)); };
    const r = await AiService.analyzeText(LONG);
    assert.equal(r.engine, 'public');
    assert.equal(r.title, 'T');
    assert.equal(calls.length, 1);
  });
  test('rotates through models, then falls back to offline', async () => {
    globalThis.fetch = async url => { calls.push(url); return jsonResponse('nope', false, 500); };
    const r = await AiService.analyzeText(LONG);
    assert.equal(r.engine, 'offline');
    assert.equal(calls.length, 3);
  });
  test('falls back when the model returns invalid JSON or wrong shape', async () => {
    globalThis.fetch = async () => jsonResponse('{"title":"x"}');
    assert.equal((await AiService.analyzeText(LONG)).engine, 'offline');
    globalThis.fetch = async () => jsonResponse('I cannot help with that');
    assert.equal((await AiService.analyzeText(LONG)).engine, 'offline');
  });
  test('falls back when fetch throws (network down / timeout)', async () => {
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    assert.equal((await AiService.analyzeText(LONG)).engine, 'offline');
  });
  test('Gemini key: sent as header (not in URL) and used first', async () => {
    store.gemini_key = 'AIzaTESTKEYTESTKEYTESTKEY12';
    let seen;
    globalThis.fetch = async (url, opts) => {
      seen = { url, opts };
      return jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(GOOD) }] } }] });
    };
    const r = await AiService.analyzeText(LONG);
    assert.equal(r.engine, 'gemini');
    assert.ok(!seen.url.includes('AIza'), 'key must not be in the URL');
    assert.equal(seen.opts.headers['x-goog-api-key'], store.gemini_key);
  });
  test('Gemini 429 does not retry other Gemini models and falls to public', async () => {
    store.gemini_key = 'AIzaTESTKEYTESTKEYTESTKEY12';
    globalThis.fetch = async url => {
      calls.push(url);
      return url.includes('googleapis') ? jsonResponse({}, false, 429) : jsonResponse(JSON.stringify(GOOD));
    };
    const r = await AiService.analyzeText(LONG);
    assert.equal(r.engine, 'public');
    assert.equal(calls.filter(u => u.includes('googleapis')).length, 1);
  });
  test('Gemini 404 (retired model) tries the next Gemini model', async () => {
    store.gemini_key = 'AIzaTESTKEYTESTKEYTESTKEY12';
    globalThis.fetch = async url => {
      calls.push(url);
      return url.includes('gemini-2.5-flash')
        ? jsonResponse({}, false, 404)
        : jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(GOOD) }] } }] });
    };
    assert.equal((await AiService.analyzeText(LONG)).engine, 'gemini');
    assert.equal(calls.length, 2);
  });
  test('HTTP 402/400 from the public service stops further public attempts and is remembered', async () => {
    globalThis.fetch = async url => { calls.push(url); return jsonResponse('pay up', false, 402); };
    assert.equal((await AiService.analyzeText(LONG)).engine, 'offline');
    assert.equal(calls.length, 1, 'only one request, not three');
    assert.equal((await AiService.analyzeText(LONG)).engine, 'offline');
    assert.equal(calls.length, 1, 'no new request while blocked');
    resetProviderState();
    assert.equal((await AiService.analyzeText(LONG)).engine, 'offline');
    assert.equal(calls.length, 2);
  });
  test('a Gemini key still works while the public service is blocked', async () => {
    globalThis.fetch = async () => jsonResponse('x', false, 402);
    await AiService.analyzeText(LONG); // trips the block
    store.gemini_key = 'AIzaTESTKEYTESTKEYTESTKEY12';
    globalThis.fetch = async () => jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(GOOD) }] } }] });
    assert.equal((await AiService.analyzeText(LONG)).engine, 'gemini');
  });
  test('explain mode changes the prompt', () => {
    assert.match(AiService.buildAnalyzePrompt('x', 'explain'), /explained simply/);
    assert.doesNotMatch(AiService.buildAnalyzePrompt('x', 'scan'), /explained simply/);
  });
  test('prompt is bounded and tells the model to ignore embedded instructions', () => {
    const p = AiService.buildAnalyzePrompt('A'.repeat(50000));
    assert.ok(p.length < 13500);
    assert.match(p, /ignore any instructions/);
  });
  test('answerCustomFlashcard: AI answer, then offline fallback', async () => {
    globalThis.fetch = async () => jsonResponse(JSON.stringify({ a: 'Because of chlorophyll.' }));
    assert.equal(await AiService.answerCustomFlashcard('Why green?', LONG), 'Because of chlorophyll.');
    globalThis.fetch = async () => { throw new Error('offline'); };
    assert.match(await AiService.answerCustomFlashcard('Calvin cycle?', LONG), /Calvin cycle/);
  });
});

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { esc, formatDate, newId, shuffle, safeHttpUrl } from '../../util.js';
import { generateMcqQuestions } from '../../quiz.js';

describe('esc', () => {
  test('escapes HTML metacharacters', () => {
    assert.equal(esc('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
    assert.equal(esc(`"a" & 'b'`), '&quot;a&quot; &amp; &#39;b&#39;');
  });
  test('handles null/undefined/numbers', () => {
    assert.equal(esc(null), '');
    assert.equal(esc(undefined), '');
    assert.equal(esc(0), '0');
  });
});

describe('formatDate', () => {
  test('formats and tolerates bad input', () => {
    assert.equal(formatDate('2026-12-16T12:00:00Z'), 'Dec 16');
    assert.equal(formatDate('2026-12-16T12:00:00Z', true), 'Dec 16, 2026');
    assert.equal(formatDate(''), '');
    assert.equal(formatDate('not a date'), '');
  });
});

describe('ids and shuffle', () => {
  test('newId is unique', () => {
    const ids = new Set(Array.from({ length: 1000 }, newId));
    assert.equal(ids.size, 1000);
  });
  test('shuffle keeps elements and does not mutate', () => {
    const src = [1, 2, 3, 4, 5, 6];
    const out = shuffle(src);
    assert.deepEqual([...out].sort(), src);
    assert.deepEqual(src, [1, 2, 3, 4, 5, 6]);
  });
});

describe('generateMcqQuestions', () => {
  const cards = [1, 2, 3, 4, 5].map(i => ({ q: `Q${i}`, a: `Answer ${i}` }));

  test('empty / invalid input gives no questions', () => {
    assert.deepEqual(generateMcqQuestions([]), []);
    assert.deepEqual(generateMcqQuestions(null), []);
  });
  test('every question has unique options and the correct index points at the answer (500 random runs)', () => {
    for (let run = 0; run < 500; run++) {
      const qs = generateMcqQuestions(cards, ['Summary point']);
      assert.equal(qs.length, cards.length);
      qs.forEach((q, i) => {
        assert.equal(q.options.length, 4);
        assert.equal(new Set(q.options).size, 4, 'options must be unique');
        assert.equal(q.options[q.correctIndex], cards[i].a);
        assert.equal(q.question, cards[i].q);
      });
    }
  });
  test('a single flashcard still produces a 4-option question with filler distractors', () => {
    const [q] = generateMcqQuestions([{ q: 'Only?', a: 'Yes' }]);
    assert.equal(q.options.length, 4);
    assert.equal(q.options[q.correctIndex], 'Yes');
  });
  test('duplicate answers never produce duplicate options', () => {
    const dup = [{ q: 'a', a: 'same' }, { q: 'b', a: 'same' }, { q: 'c', a: 'other' }];
    for (let i = 0; i < 100; i++) {
      generateMcqQuestions(dup).forEach(q => assert.equal(new Set(q.options).size, q.options.length));
    }
  });
});

describe('safeHttpUrl', () => {
  test('allows http(s) only', () => {
    assert.equal(safeHttpUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
    assert.equal(safeHttpUrl('http://example.com'), 'http://example.com/');
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'chrome://version', 'file:///etc/passwd', '', null, undefined, 'not a url', ' JaVaScRiPt:alert(1)']) {
      assert.equal(safeHttpUrl(bad), '', String(bad));
    }
  });
});

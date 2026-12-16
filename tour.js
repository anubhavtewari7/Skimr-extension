// First-run setup tour: walks a new user through creating their own free Google Gemini key.
import { AiService } from './ai_service.js';

const AI_STUDIO_URL = 'https://aistudio.google.com/apikey';

const el = id => document.getElementById(id);

// Illustrations are our own simplified drawings (not Google's interface) animated with CSS.
const STAGES = {
  welcome: `
    <div class="stage-flow">
      <div class="flow-item f1">📄<small>Any page</small></div>
      <div class="flow-arrow">→</div>
      <div class="flow-item f2">📝<small>Notes</small></div>
      <div class="flow-arrow">→</div>
      <div class="flow-item f3">🎮<small>Quiz</small></div>
    </div>`,
  open: `
    <div class="mock">
      <div class="mock-bar"><i></i><i></i><i></i><span class="mock-url"><span class="typing">aistudio.google.com/apikey</span></span></div>
      <div class="mock-body">
        <div class="mock-line w60"></div>
        <div class="mock-line w40"></div>
        <div class="mock-signin">Sign in with Google</div>
        <div class="mock-cursor c-open"></div>
      </div>
    </div>`,
  create: `
    <div class="mock">
      <div class="mock-bar"><i></i><i></i><i></i><span class="mock-url">aistudio.google.com/apikey</span></div>
      <div class="mock-body">
        <div class="mock-line w50"></div>
        <div class="mock-btn">+ Create API key</div>
        <div class="mock-key"><span>AQ.Ab••••••••••••</span><b class="mock-copy">⧉</b></div>
        <div class="mock-cursor c-create"></div>
      </div>
    </div>`,
  paste: `
    <div class="mock">
      <div class="mock-bar"><i></i><i></i><i></i><span class="mock-url">Skimr · Settings</span></div>
      <div class="mock-body">
        <div class="mock-line w40"></div>
        <div class="mock-input"><span class="mock-pasted">AQ.Ab••••••••••••</span></div>
        <div class="mock-btn small">Save &amp; test</div>
        <div class="mock-ok">✓ Key works</div>
      </div>
    </div>`
};

const STEPS = [
  {
    id: 'welcome',
    title: 'Welcome to Skimr 👋',
    body: 'Skimr turns any article or YouTube lecture into cliff notes, flashcards and a quiz. To get the best notes, it needs a free key from Google. It takes about 2 minutes and you only do it once.',
    note: 'The key is your own, so you get your own free daily allowance from Google, shared with nobody. Google sets the limits and may change them. Your key stays in this browser.'
  },
  {
    id: 'open',
    title: 'Step 1: Open Google AI Studio',
    body: 'Click the button below. It opens Google AI Studio in a new tab. Sign in with any Google account (a normal Gmail works) and accept the terms if it asks.',
    action: 'open'
  },
  {
    id: 'create',
    title: 'Step 2: Create and copy your key',
    list: [
      'On that page, click <b>Create API key</b>.',
      'If it asks for a project, choose <b>Create API key in new project</b>.',
      'Click the <b>copy</b> icon next to your new key.'
    ],
    note: 'Button names can change slightly. Look for the one that creates an API key. Your key starts with AQ. or AIza and is long.'
  },
  {
    id: 'paste',
    title: 'Step 3: Paste your key here',
    body: 'Come back to this panel, paste the key below and press Save &amp; test. Skimr checks that Google accepts it.',
    action: 'key'
  }
];

let index = 0;
let keyVerified = false;
let onFinish = () => {};
let lastFocus = null;

function render() {
  const step = STEPS[index];
  const isLast = index === STEPS.length - 1;

  el('tour-stage').innerHTML = STAGES[step.id];
  el('tour-stage').dataset.step = step.id;
  el('tour-title').textContent = step.title;

  let bodyHtml = '';
  if (step.body) bodyHtml += `<p>${step.body}</p>`;
  if (step.list) bodyHtml += `<ol class="tour-list">${step.list.map(i => `<li>${i}</li>`).join('')}</ol>`;
  if (step.note) bodyHtml += `<p class="tour-note">${step.note}</p>`;
  el('tour-body').innerHTML = bodyHtml;

  const extra = el('tour-extra');
  extra.innerHTML = '';
  if (step.action === 'open') {
    extra.innerHTML = '<button id="tour-open" class="scan-btn" type="button">Open Google AI Studio ↗</button>';
    el('tour-open').addEventListener('click', () => chrome.tabs.create({ url: AI_STUDIO_URL }));
  } else if (step.action === 'key') {
    extra.innerHTML = `
      <input type="password" id="tour-key-input" placeholder="Paste your key here" autocomplete="off" spellcheck="false" aria-label="Your Google Gemini API key" />
      <button id="tour-test" class="scan-btn" type="button">Save &amp; test</button>
      <div id="tour-status" class="tour-status" role="status" aria-live="polite"></div>`;
    el('tour-test').addEventListener('click', testAndSave);
    el('tour-key-input').addEventListener('keydown', e => { if (e.key === 'Enter') testAndSave(); });
    if (keyVerified) setStatus('✓ Your key works. You are all set!', 'ok');
  }

  el('tour-dots').innerHTML = STEPS.map((_, i) => `<span class="${i === index ? 'on' : i < index ? 'done' : ''}"></span>`).join('');
  el('tour-back').classList.toggle('hidden', index === 0);
  const next = el('tour-next');
  next.textContent = isLast ? 'Finish' : index === 0 ? "Let's go" : 'Next';
  next.disabled = isLast && !keyVerified;
  el('tour-title').focus();
}

function setStatus(text, kind) {
  const status = el('tour-status');
  if (!status) return;
  status.textContent = text;
  status.className = `tour-status ${kind || ''}`;
}

async function testAndSave() {
  const input = el('tour-key-input');
  const button = el('tour-test');
  const key = input.value.trim();
  if (!key) {
    setStatus('Paste your key first.', 'bad');
    return;
  }
  button.disabled = true;
  setStatus('Checking with Google...', '');
  const result = await AiService.testGeminiKey(key);
  button.disabled = false;

  if (result.ok) {
    await chrome.storage.local.set({ gemini_key: key });
    keyVerified = true;
    setStatus(result.limited
      ? '✓ Key saved. Google says today\'s free limit is used up for now, so full AI notes will work again after it resets.'
      : '✓ Your key works. You are all set!', 'ok');
    el('tour-next').disabled = false;
    el('tour-next').focus();
  } else {
    keyVerified = false;
    setStatus(`✗ ${result.error}`, 'bad');
    el('tour-next').disabled = true;
  }
}

async function finish({ skipped }) {
  await chrome.storage.local.set({ onboardingDone: true });
  el('tour-overlay').classList.add('hidden');
  if (lastFocus && lastFocus.focus) lastFocus.focus();
  onFinish({ skipped });
}

export function openTour() {
  index = 0;
  keyVerified = false;
  lastFocus = document.activeElement;
  el('tour-overlay').classList.remove('hidden');
  render();
}

export function initTour({ onFinish: callback }) {
  onFinish = callback || onFinish;

  el('tour-next').addEventListener('click', () => {
    if (index < STEPS.length - 1) {
      index++;
      render();
    } else if (keyVerified) {
      finish({ skipped: false });
    }
  });
  el('tour-back').addEventListener('click', () => {
    if (index > 0) {
      index--;
      render();
    }
  });
  el('tour-skip').addEventListener('click', () => finish({ skipped: true }));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !el('tour-overlay').classList.contains('hidden')) finish({ skipped: !keyVerified });
  });
}

/** Show the tour automatically for brand-new users (no key, never finished or skipped it). */
export async function maybeShowTour() {
  const { gemini_key: key, onboardingDone } = await chrome.storage.local.get(['gemini_key', 'onboardingDone']);
  if (!key && !onboardingDone) openTour();
}

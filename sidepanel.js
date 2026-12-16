import { AiService } from './ai_service.js';
import { esc, formatDate, newId, safeHttpUrl } from './util.js';
import { generateMcqQuestions } from './quiz.js';
import { initTour, openTour, maybeShowTour } from './tour.js';

// ═══════════════════════════════════════════
// ELEMENT REFS
// ═══════════════════════════════════════════
const $ = id => document.getElementById(id);

const igniteBtn      = $('ignite-btn');
const pulseOrb       = $('pulse-orb');
const scanView       = $('scan-view');
const resultView     = $('result-view');
const panels         = { hud: $('hud-panel'), vault: $('vault-panel'), settings: $('settings-panel') };
const tabButtons     = document.querySelectorAll('.tab-btn');
const settingsBtn    = $('settings-toggle-btn');
const geminiKeyInput = $('gemini-key-input');
const saveKeyBtn     = $('save-key-btn');
const keyStatusMsg   = $('key-status-msg');
const saveVaultBtn   = $('save-vault-btn');
const rescanBtn      = $('rescan-btn');
const vaultEmpty     = $('vault-empty');
const vaultNotebook  = $('vault-notebook');
const vaultTabsCol   = $('vault-tabs-col');
const vaultDetail    = $('vault-detail');
const customFcInput  = $('custom-fc-input');
const customFcBtn    = $('custom-fc-btn');
const customFcError  = $('custom-fc-error');
const resFlashcards  = $('res-flashcards');
const engineNote     = $('res-engine');
const setupLink      = $('setup-link');

const MAX_PAGE_CHARS = 15000;
const RESTRICTED_PREFIXES = [
  'chrome://', 'chrome-extension://', 'edge://', 'about:', 'view-source:', 'devtools://',
  'https://chromewebstore.google.com', 'https://chrome.google.com/webstore'
];

let latestScan = null;       // last scan result shown in the HUD
let activeVaultId = null;    // vault entry currently open
let runId = 0;               // increments to cancel stale scans
let busy = false;
let errorRevertTimer = null;

// ═══════════════════════════════════════════
// SETTINGS + FIRST-RUN SETUP TOUR
// ═══════════════════════════════════════════
async function refreshKeyUi() {
  const { gemini_key: key } = await chrome.storage.local.get('gemini_key');
  geminiKeyInput.value = key || '';
  keyStatusMsg.textContent = key ? '✓ Custom Gemini key active' : '';
  setupLink.classList.toggle('hidden', Boolean(key));
}
refreshKeyUi();

saveKeyBtn.addEventListener('click', async () => {
  const val = geminiKeyInput.value.trim();
  // Google has more than one key format, so only reject obviously wrong input.
  if (val && (val.length < 20 || /\s/.test(val))) {
    keyStatusMsg.textContent = "That doesn't look like a complete API key (too short or has spaces). Saved anyway.";
  } else {
    keyStatusMsg.textContent = val ? '✓ Custom Gemini key active' : 'Cleared. Using the free default.';
  }
  await chrome.storage.local.set({ gemini_key: val });
  setupLink.classList.toggle('hidden', Boolean(val));
});

initTour({
  onFinish: ({ skipped }) => {
    refreshKeyUi();
    if (!skipped) showPanel('hud');
  }
});
setupLink.addEventListener('click', openTour);
$('show-tour-btn').addEventListener('click', openTour);
maybeShowTour();

// ═══════════════════════════════════════════
// VIEW NAVIGATION
// ═══════════════════════════════════════════
function showPanel(name) {
  flushNotes();
  Object.entries(panels).forEach(([key, el]) => el.classList.toggle('hidden', key !== name));
  tabButtons.forEach(b => {
    const isActive = name === 'settings' ? b === settingsBtn : b.dataset.view === name;
    b.classList.toggle('active', isActive);
    b.setAttribute('aria-pressed', String(isActive));
  });
  if (name === 'vault') renderVault();
}

tabButtons.forEach(btn => {
  btn.addEventListener('click', () => showPanel(btn === settingsBtn ? 'settings' : btn.dataset.view));
});

engineNote.addEventListener('click', () => showPanel('settings'));

pulseOrb.addEventListener('click', () => document.body.classList.toggle('pulsing'));

function showScanView() {
  clearTimeout(errorRevertTimer);
  resultView.classList.add('hidden');
  scanView.classList.remove('hidden');
  saveVaultBtn.classList.add('hidden');
  rescanBtn.classList.add('hidden');
}

function showResultView() {
  scanView.classList.add('hidden');
  resultView.classList.remove('hidden');
  saveVaultBtn.classList.add('hidden');
  rescanBtn.classList.remove('hidden');
  engineNote.classList.add('hidden');
  resFlashcards.innerHTML = '';
  $('res-summary').innerHTML = '';
}

rescanBtn.addEventListener('click', () => {
  runId++; // cancel anything still running
  busy = false;
  igniteBtn.disabled = false;
  latestScan = null;
  showScanView();
  showPanel('hud');
});

// ═══════════════════════════════════════════
// SHARED RENDER HELPERS
// ═══════════════════════════════════════════
function updateStatus(title, sub) {
  $('res-title').textContent = title;
  $('res-authors').textContent = sub;
}

function flashcardHtml(f) {
  return `
    <div class="flash-card" role="button" tabindex="0" aria-expanded="false">
      <div class="flash-q">${esc(f.q)}</div>
      <div class="flash-a hidden">${esc(f.a)}</div>
    </div>`;
}

function summaryHtml(items) {
  return `<ul class="summary-list">${(items || []).map(s => `<li>${esc(s)}</li>`).join('')}</ul>`;
}

function toggleFlashcard(card) {
  const answer = card.querySelector('.flash-a');
  const nowHidden = answer.classList.toggle('hidden');
  card.setAttribute('aria-expanded', String(!nowHidden));
}

// One delegated handler per container (works for cards added later too).
function enableFlashcardToggles(container) {
  container.addEventListener('click', e => {
    const card = e.target.closest('.flash-card');
    if (card && container.contains(card)) toggleFlashcard(card);
  });
  container.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.flash-card');
    if (card && container.contains(card)) {
      e.preventDefault();
      toggleFlashcard(card);
    }
  });
}
enableFlashcardToggles(resFlashcards);
enableFlashcardToggles(vaultDetail);

function renderResults(data) {
  $('res-title').textContent = data.title || 'Untitled';
  $('res-authors').textContent = data.authors || '';
  $('res-summary').innerHTML = summaryHtml(data.summary);
  resFlashcards.innerHTML = (data.flashcards || []).map(flashcardHtml).join('');

  if (data.engine === 'offline') {
    engineNote.textContent = data.geminiMessage
      ? `Google's AI didn't answer: ${data.geminiMessage} Showing a basic summary instead. Tap here to check your key in Settings.${data.geminiTrace ? ` [${data.geminiTrace}]` : ''}`
      : 'Offline mode: the free AI service did not answer, so this is a basic summary. Tap here and add a free Gemini key in Settings for full AI notes.';
    engineNote.classList.remove('hidden');
  } else {
    engineNote.classList.add('hidden');
  }
}

function finishScan(results, { source, url, notes }) {
  latestScan = {
    ...results,
    savedAt: new Date().toISOString(),
    notes,
    source,
    url,
    rawText: results.rawText
  };
  renderResults(results);
  saveVaultBtn.classList.remove('hidden');
  rescanBtn.classList.remove('hidden');
}

function longDate() {
  return new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

// ═══════════════════════════════════════════
// PAGE / TRANSCRIPT EXTRACTION
// ═══════════════════════════════════════════
async function extractYouTubeTranscript(tabId, videoId) {
  let injection;
  try {
    injection = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [videoId],
      func: async wantedId => {
        try {
          const candidates = [];
          const player = document.getElementById('movie_player');
          if (player && typeof player.getPlayerResponse === 'function') candidates.push(player.getPlayerResponse());
          const flexy = document.querySelector('ytd-watch-flexy');
          if (flexy && flexy.playerData) candidates.push(flexy.playerData);
          if (window.ytInitialPlayerResponse) candidates.push(window.ytInitialPlayerResponse);

          // YouTube is a single-page app: make sure we use the response for *this* video.
          const pr = candidates.find(c => c && c.videoDetails && (!wantedId || c.videoDetails.videoId === wantedId));
          if (!pr) return { error: 'NO_PLAYER' };

          const tracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks;
          if (!tracks || tracks.length === 0) return { error: 'NO_CAPTIONS' };
          const track = tracks.find(t => (t.languageCode || '').startsWith('en')) || tracks[0];

          const res = await fetch(`${track.baseUrl}&fmt=json3`, { credentials: 'include' });
          if (!res.ok) return { error: 'FETCH_FAILED' };
          const body = await res.text();

          let text = '';
          try {
            const json = JSON.parse(body);
            text = (json.events || [])
              .flatMap(ev => (ev.segs || []).map(s => s.utf8 || ''))
              .join(' ');
          } catch {
            const doc = new DOMParser().parseFromString(body, 'text/xml');
            text = Array.from(doc.getElementsByTagName('text')).map(n => n.textContent).join(' ');
          }
          text = text.replace(/\s+/g, ' ').trim();
          return {
            ok: true,
            title: pr.videoDetails.title || '',
            author: pr.videoDetails.author || '',
            text
          };
        } catch {
          return { error: 'UNEXPECTED' };
        }
      }
    });
  } catch {
    throw new Error('Skimr could not read this YouTube tab. Try reloading the video page.');
  }

  const result = injection && injection[0] && injection[0].result;
  if (!result || result.error === 'NO_PLAYER') {
    throw new Error('The video is still loading. Wait a moment and try again.');
  }
  if (result.error === 'NO_CAPTIONS') {
    throw new Error('This video has no captions, so there is no transcript to summarize.');
  }
  if (result.error || !result.ok) {
    throw new Error('Could not download the transcript from YouTube. Try again in a moment.');
  }
  if (!result.text) throw new Error('The transcript was empty.');

  const header = [result.title && `Video title: ${result.title}`, result.author && `Channel: ${result.author}`]
    .filter(Boolean)
    .join('\n');
  return `${header}\n\n${result.text}`.substring(0, MAX_PAGE_CHARS);
}

async function extractPageText(tab) {
  const url = tab.url || '';
  if (/\.pdf($|[?#])/i.test(url)) {
    throw new Error("Skimr can't read text inside Chrome's PDF viewer yet. Open an HTML article instead, or copy a passage, right-click and choose 'Skimr: Explain this'.");
  }
  let injection;
  try {
    injection = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: limit => {
        const main = document.querySelector('article') || document.querySelector('main');
        const text = main && main.innerText.trim().length > 500 ? main.innerText : document.body.innerText;
        return text.substring(0, limit);
      },
      args: [MAX_PAGE_CHARS]
    });
  } catch {
    throw new Error("Skimr can't read this page. Some sites (like the Chrome Web Store) block extensions.");
  }
  const text = injection && injection[0] && injection[0].result;
  if (!text || text.trim().length < 50) {
    throw new Error('Could not find enough readable text on this page.');
  }
  return text;
}

// ═══════════════════════════════════════════
// SCAN CURRENT PAGE
// ═══════════════════════════════════════════
function showScanError(message, myRun) {
  updateStatus('SOMETHING WENT WRONG', message);
  saveVaultBtn.classList.add('hidden');
  rescanBtn.classList.remove('hidden');
  clearTimeout(errorRevertTimer);
  errorRevertTimer = setTimeout(() => {
    if (myRun === runId && latestScan === null) showScanView();
  }, 8000);
}

igniteBtn.addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  igniteBtn.disabled = true;
  const myRun = ++runId;
  const stale = () => myRun !== runId;

  try {
    showResultView();
    updateStatus('PREPARING...', 'Reading the current tab');

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active browser tab found.');

    const tabUrl = tab.url || '';
    if (!tabUrl || RESTRICTED_PREFIXES.some(p => tabUrl.startsWith(p))) {
      throw new Error('Skimr cannot scan Chrome system pages or the Web Store. Switch to a regular article or video tab.');
    }

    let pageText;
    let parsedUrl = null;
    try { parsedUrl = new URL(tabUrl); } catch { /* keep null */ }
    const isYouTubeWatch = parsedUrl
      && /(^|\.)youtube\.com$/.test(parsedUrl.hostname)
      && parsedUrl.pathname === '/watch';

    if (isYouTubeWatch) {
      updateStatus('PROCESSING...', 'Getting the video transcript');
      pageText = await extractYouTubeTranscript(tab.id, parsedUrl.searchParams.get('v'));
    } else {
      updateStatus('PROCESSING...', 'Reading the page');
      pageText = await extractPageText(tab);
    }
    if (stale()) return;

    updateStatus('PROCESSING...', 'Writing your notes (can take up to 30 seconds)');
    const results = await AiService.analyzeText(pageText);
    if (stale()) return;

    finishScan({ ...results, rawText: pageText }, {
      source: isYouTubeWatch ? 'youtube' : 'web',
      url: tabUrl,
      notes: `--- Citation ---\n${tab.title || 'Unknown source'}. Retrieved ${longDate()}, from ${tabUrl}`
    });
  } catch (err) {
    if (!stale()) showScanError(err.message || String(err), myRun);
  } finally {
    if (!stale()) {
      busy = false;
      igniteBtn.disabled = false;
    }
  }
});

// ═══════════════════════════════════════════
// EXPLAIN SELECTED TEXT (context menu)
// ═══════════════════════════════════════════
async function handleExplainText(text) {
  if (!text || !text.trim()) return;
  const myRun = ++runId;
  busy = true;
  igniteBtn.disabled = true;
  showPanel('hud');
  showResultView();
  updateStatus('EXPLAINING...', 'Skimr is breaking down your selection');

  try {
    const results = await AiService.analyzeText(text, { mode: 'explain' });
    if (myRun !== runId) return;
    finishScan({ ...results, rawText: text }, {
      source: 'selection',
      url: '',
      notes: `--- Highlight explanation ---\nRetrieved ${longDate()}`
    });
  } catch (err) {
    if (myRun === runId) showScanError(err.message || String(err), myRun);
  } finally {
    if (myRun === runId) {
      busy = false;
      igniteBtn.disabled = false;
    }
  }
}

async function consumePendingExplanation() {
  const { pendingExplanation } = await chrome.storage.local.get('pendingExplanation');
  if (!pendingExplanation) return;
  await chrome.storage.local.remove('pendingExplanation');
  handleExplainText(pendingExplanation);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.pendingExplanation && changes.pendingExplanation.newValue) {
    consumePendingExplanation();
  }
});
consumePendingExplanation();

// ═══════════════════════════════════════════
// CUSTOM QUESTIONS
// ═══════════════════════════════════════════
async function askCustomQuestion() {
  const q = customFcInput.value.trim();
  customFcError.classList.add('hidden');
  if (!q) return;
  if (!latestScan || !latestScan.rawText) {
    customFcError.textContent = 'Scan a page first, then ask questions about it.';
    customFcError.classList.remove('hidden');
    return;
  }

  const originalText = customFcBtn.textContent;
  customFcBtn.textContent = 'Thinking...';
  customFcBtn.disabled = true;
  const scanAtAsk = latestScan;

  try {
    const answer = await AiService.answerCustomFlashcard(q, scanAtAsk.rawText);
    if (latestScan !== scanAtAsk) return; // user started a new scan meanwhile
    scanAtAsk.flashcards = [...(scanAtAsk.flashcards || []), { q, a: answer }];
    resFlashcards.insertAdjacentHTML('beforeend', flashcardHtml({ q, a: answer }));
    const added = resFlashcards.lastElementChild;
    added.querySelector('.flash-a').classList.remove('hidden');
    added.setAttribute('aria-expanded', 'true');
    customFcInput.value = '';
  } catch (err) {
    customFcError.textContent = `Could not get an answer: ${err.message}`;
    customFcError.classList.remove('hidden');
  } finally {
    customFcBtn.textContent = originalText;
    customFcBtn.disabled = false;
  }
}
customFcBtn.addEventListener('click', askCustomQuestion);
customFcInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') askCustomQuestion();
});

// ═══════════════════════════════════════════
// VAULT STORAGE (all writes are serialized and re-read fresh)
// ═══════════════════════════════════════════
let writeQueue = Promise.resolve();

function mutateVault(fn) {
  writeQueue = writeQueue
    .then(async () => {
      const { vault = [] } = await chrome.storage.local.get('vault');
      const next = fn(vault);
      await chrome.storage.local.set({ vault: next });
      return next;
    })
    .catch(err => {
      console.error('Skimr: vault write failed', err);
    });
  return writeQueue;
}

async function loadVault() {
  const { vault = [] } = await chrome.storage.local.get('vault');
  if (vault.some(item => !item.id)) {
    // Entries saved by older versions have no id: add one so edits target the right note.
    return (await mutateVault(v => v.map(item => (item.id ? item : { ...item, id: newId() })))) || vault;
  }
  return vault;
}

const sameEntry = (a, b) => a.title === b.title && (a.url || '') === (b.url || '');

saveVaultBtn.addEventListener('click', async () => {
  if (!latestScan) return;
  const scan = latestScan;
  let duplicate = false;

  await mutateVault(vault => {
    if (vault.some(item => sameEntry(item, scan))) {
      duplicate = true;
      return vault;
    }
    const entry = { ...scan };
    delete entry.rawText; // the full page text is not stored
    activeVaultId = null;
    return [{ ...entry, id: newId() }, ...vault];
  });

  if (duplicate) {
    saveVaultBtn.textContent = '✓ Already saved';
  } else {
    saveVaultBtn.classList.add('saved');
    saveVaultBtn.textContent = '✓ SAVED TO VAULT';
  }
  setTimeout(() => {
    saveVaultBtn.classList.remove('saved');
    saveVaultBtn.textContent = '⊕ SAVE TO VAULT';
  }, 2000);
});

// ═══════════════════════════════════════════
// VAULT UI
// ═══════════════════════════════════════════
let notesTimer = null;
let pendingNotes = null; // { id, value }

function flushNotes() {
  clearTimeout(notesTimer);
  notesTimer = null;
  if (!pendingNotes) return Promise.resolve();
  const { id, value } = pendingNotes;
  pendingNotes = null;
  return mutateVault(vault => vault.map(item => (item.id === id ? { ...item, notes: value } : item)));
}

window.addEventListener('pagehide', flushNotes);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushNotes();
});

async function renderVault() {
  const vault = await loadVault();

  if (vault.length === 0) {
    vaultEmpty.classList.remove('hidden');
    vaultNotebook.classList.add('hidden');
    return;
  }
  vaultEmpty.classList.add('hidden');
  vaultNotebook.classList.remove('hidden');

  if (!vault.some(item => item.id === activeVaultId)) activeVaultId = vault[0].id;

  vaultTabsCol.innerHTML = vault.map(item => `
    <div class="vault-tab ${item.id === activeVaultId ? 'active' : ''}" data-id="${esc(item.id)}" role="button" tabindex="0">
      <div class="vault-tab-title">${esc(item.title || 'Untitled')}</div>
      <div class="vault-tab-date">${esc(formatDate(item.savedAt))}</div>
    </div>
  `).join('');

  renderVaultDetail(vault.find(item => item.id === activeVaultId));
}

function selectVaultTab(tabEl) {
  if (!tabEl) return;
  flushNotes().then(() => {
    activeVaultId = tabEl.dataset.id;
    renderVault();
  });
}
vaultTabsCol.addEventListener('click', e => selectVaultTab(e.target.closest('.vault-tab')));
vaultTabsCol.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    selectVaultTab(e.target.closest('.vault-tab'));
  }
});

function renderVaultDetail(item) {
  const id = item.id;
  const sourceUrl = safeHttpUrl(item.url);
  vaultDetail.innerHTML = `
    <div class="vault-detail-title">${esc(item.title || 'Untitled')}</div>
    <div class="vault-detail-author">${[item.authors, formatDate(item.savedAt)].filter(Boolean).map(esc).join(' · ')}</div>
    ${sourceUrl ? `<div class="vault-detail-author"><a href="${esc(sourceUrl)}" target="_blank" rel="noopener noreferrer" style="color: var(--accent);">Open source page</a></div>` : ''}

    <div class="card">
      <div class="card-label">CLIFF NOTES</div>
      ${summaryHtml(item.summary)}
    </div>

    <div class="card">
      <div class="card-label">FLASHCARDS <span class="hint">(tap to reveal)</span></div>
      ${(item.flashcards || []).map(flashcardHtml).join('') || '<div class="sub-text">No flashcards for this note.</div>'}
    </div>

    <div class="card">
      <div class="card-label" style="margin-bottom: 8px;">✏ MY NOTES</div>
      <textarea class="notes-area" id="notes-ta" aria-label="My notes" placeholder="Add your own notes, scribbles, thoughts...">${esc(item.notes || '')}</textarea>
      <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 10px; gap: 8px; flex-wrap: wrap;">
        <button id="save-notes-btn" class="scan-btn" style="padding: 8px 18px; font-size: 0.75rem;">SAVE NOTES</button>
        <div>
          <button class="scan-btn" id="export-pdf-btn" style="padding: 8px 18px; font-size: 0.75rem; background: var(--glass-mid); color: var(--text-vivid); margin-right: 8px;">🖨 EXPORT</button>
          <button class="danger-btn" id="delete-entry-btn">DELETE</button>
        </div>
      </div>
    </div>
  `;

  const notesTa = $('notes-ta');
  const saveNotesBtn = $('save-notes-btn');

  notesTa.addEventListener('input', () => {
    pendingNotes = { id, value: notesTa.value };
    clearTimeout(notesTimer);
    notesTimer = setTimeout(flushNotes, 800);
  });

  saveNotesBtn.addEventListener('click', async () => {
    pendingNotes = { id, value: notesTa.value };
    await flushNotes();
    saveNotesBtn.textContent = '✓ SAVED';
    setTimeout(() => { saveNotesBtn.textContent = 'SAVE NOTES'; }, 1500);
  });

  $('export-pdf-btn').addEventListener('click', async () => {
    await flushNotes(); // make sure the printout has the latest notes
    chrome.tabs.create({ url: chrome.runtime.getURL(`print.html?id=${encodeURIComponent(id)}`) });
  });

  const deleteBtn = $('delete-entry-btn');
  let confirmTimer = null;
  deleteBtn.addEventListener('click', async () => {
    if (!deleteBtn.dataset.armed) {
      deleteBtn.dataset.armed = 'true';
      deleteBtn.textContent = 'TAP AGAIN TO DELETE';
      confirmTimer = setTimeout(() => {
        delete deleteBtn.dataset.armed;
        deleteBtn.textContent = 'DELETE';
      }, 3000);
      return;
    }
    clearTimeout(confirmTimer);
    pendingNotes = null; // don't resurrect the note we are deleting
    clearTimeout(notesTimer);
    activeVaultId = null;
    await mutateVault(vault => vault.filter(v => v.id !== id));
    renderVault();
  });
}

// ═══════════════════════════════════════════
// QUIZ MODE
// ═══════════════════════════════════════════
const quizOverlay       = $('quiz-overlay');
const startQuizBtn      = $('start-quiz-btn');
const endQuizBtn        = $('end-quiz-btn');
const quizCardContainer = $('quiz-card-container');

let mcqQuestions = [];
let quizIdx = 0;
let quizScore = 0;
let quizStrengths = [];
let quizWeaknesses = [];

function startQuiz() {
  if (!latestScan || !latestScan.flashcards || latestScan.flashcards.length === 0) return;
  mcqQuestions = generateMcqQuestions(latestScan.flashcards, latestScan.summary || []);
  quizIdx = 0;
  quizScore = 0;
  quizStrengths = [];
  quizWeaknesses = [];
  quizOverlay.classList.remove('hidden');
  renderMcqQuestion();
}

function closeQuiz() {
  quizOverlay.classList.add('hidden');
}

startQuizBtn.addEventListener('click', startQuiz);
endQuizBtn.addEventListener('click', closeQuiz);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !quizOverlay.classList.contains('hidden')) closeQuiz();
});

function renderMcqQuestion() {
  if (quizIdx >= mcqQuestions.length) {
    renderScorecard();
    return;
  }

  const item = mcqQuestions[quizIdx];
  const letters = ['A', 'B', 'C', 'D'];
  const isLast = quizIdx === mcqQuestions.length - 1;

  quizCardContainer.innerHTML = `
    <div class="card" style="width: 100%; border-color: var(--glass-border); box-shadow: 0 0 24px rgba(167, 243, 208, 0.08); text-align: left;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
        <div class="card-label" style="margin: 0; font-size: 0.75rem;">QUESTION ${quizIdx + 1} OF ${mcqQuestions.length}</div>
        <div style="font-size: 0.75rem; font-weight: 700; color: var(--accent);">${quizScore} correct</div>
      </div>
      <div style="font-size: 0.95rem; font-weight: 700; margin-bottom: 18px; line-height: 1.45; color: var(--text-vivid);">${esc(item.question)}</div>
      <div class="quiz-options-box">
        ${item.options.map((opt, i) => `
          <div class="quiz-option" data-idx="${i}" role="button" tabindex="0">
            <div class="quiz-opt-letter">${letters[i]}</div>
            <div style="flex: 1;">${esc(opt)}</div>
          </div>
        `).join('')}
      </div>
      <div id="quiz-next-container" class="hidden" style="margin-top: 16px;">
        <button id="next-mcq-btn" class="scan-btn" style="width: 100%; font-size: 0.8rem; padding: 12px;">
          ${isLast ? 'VIEW SCORECARD 🏆' : 'NEXT QUESTION →'}
        </button>
      </div>
    </div>
  `;

  let answered = false;
  const optionEls = quizCardContainer.querySelectorAll('.quiz-option');

  const choose = optEl => {
    if (answered) return;
    answered = true;
    const selectedIdx = Number(optEl.dataset.idx);
    optionEls.forEach(el => el.classList.add('disabled'));

    if (selectedIdx === item.correctIndex) {
      optEl.classList.add('correct');
      quizScore++;
      quizStrengths.push({ q: item.question, a: item.correctAnswer });
    } else {
      optEl.classList.add('incorrect');
      optionEls[item.correctIndex].classList.add('correct');
      quizWeaknesses.push({ q: item.question, a: item.correctAnswer, chosen: item.options[selectedIdx] });
    }
    $('quiz-next-container').classList.remove('hidden');
    $('next-mcq-btn').focus();
  };

  optionEls.forEach(optEl => {
    optEl.addEventListener('click', () => choose(optEl));
    optEl.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        choose(optEl);
      }
    });
  });

  $('next-mcq-btn').addEventListener('click', () => {
    quizIdx++;
    renderMcqQuestion();
  });
}

function renderScorecard() {
  const total = mcqQuestions.length;
  const percentage = total ? Math.round((quizScore / total) * 100) : 0;

  quizCardContainer.innerHTML = `
    <div class="scorecard-container">
      <div style="text-align: center; margin-bottom: 16px;">
        <div style="font-size: 2.8rem; margin-bottom: 4px;">🏆</div>
        <h2 class="title-vivid" style="font-size: 1.3rem;">Quiz complete</h2>
        <div class="score-badge">${percentage}%</div>
        <div style="color: var(--text-dim); font-size: 0.85rem; font-weight: 600;">
          Score: <span style="color: var(--accent);">${quizScore} / ${total} correct</span>
        </div>
      </div>

      ${quizStrengths.length > 0 ? `
        <div class="section-box">
          <div class="strength-title">💪 MASTERED (${quizStrengths.length})</div>
          ${quizStrengths.map(s => `
            <div class="result-item"><div style="color: var(--success); font-weight: 600;">✓ ${esc(s.q)}</div></div>
          `).join('')}
        </div>` : ''}

      ${quizWeaknesses.length > 0 ? `
        <div class="section-box">
          <div class="weakness-title">⚠️ REVIEW THESE (${quizWeaknesses.length})</div>
          ${quizWeaknesses.map(w => `
            <div class="result-item">
              <div style="color: var(--danger); font-weight: 600;">✗ ${esc(w.q)}</div>
              <div style="color: var(--accent); margin-top: 4px; font-size: 0.75rem; line-height: 1.4;">
                <span style="color: var(--text-dim);">Correct answer:</span> ${esc(w.a)}
              </div>
            </div>
          `).join('')}
        </div>` : ''}

      <div style="display: flex; gap: 10px; margin-top: 18px; margin-bottom: 10px;">
        <button id="retry-mcq-btn" class="scan-btn" style="flex: 1; font-size: 0.75rem; padding: 10px;">⟳ RETAKE QUIZ</button>
        <button id="close-scorecard-btn" class="scan-btn" style="flex: 1; font-size: 0.75rem; padding: 10px; background: var(--glass-mid); color: var(--text-vivid);">DONE</button>
      </div>
    </div>
  `;

  $('retry-mcq-btn').addEventListener('click', startQuiz);
  $('close-scorecard-btn').addEventListener('click', closeQuiz);
}

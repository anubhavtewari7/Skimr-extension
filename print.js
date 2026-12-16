import { esc, formatDate } from './util.js';

const content = document.getElementById('content');

function render(item) {
  document.title = `Skimr - ${item.title || 'Untitled'}`;
  const date = formatDate(item.savedAt, true);
  const byline = [item.authors, date].filter(Boolean).map(esc).join(' · ');

  content.innerHTML = `
    <div class="vault-detail-title">${esc(item.title || 'Untitled')}</div>
    <div class="vault-detail-author">${byline}</div>

    <div class="card">
      <div class="card-label">CLIFF NOTES</div>
      <ul class="summary-list">
        ${(item.summary || []).map(s => `<li>${esc(s)}</li>`).join('')}
      </ul>
    </div>

    <div class="card">
      <div class="card-label">FLASHCARDS</div>
      ${(item.flashcards || []).map(f => `
        <div class="flash-card">
          <div class="flash-q">${esc(f.q)}</div>
          <div class="flash-a">${esc(f.a)}</div>
        </div>
      `).join('') || '<div class="notes-area">No flashcards.</div>'}
    </div>

    <div class="card">
      <div class="card-label">MY NOTES</div>
      <div class="notes-area">${esc(item.notes || 'No custom notes added.')}</div>
    </div>
  `;
}

async function main() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');
  const { vault = [] } = await chrome.storage.local.get('vault');
  const item = vault.find(v => v.id === id);

  if (!item) {
    content.textContent = 'Note not found. It may have been deleted.';
    return;
  }

  render(item);
  document.body.dataset.ready = 'true';
  // Give layout a moment to settle before opening the print dialog.
  setTimeout(() => window.print(), 300);
}

main().catch(err => {
  content.textContent = `Could not load note: ${err.message}`;
});

# Skimr

Skimr is a Chrome side-panel extension that turns an article or YouTube lecture into cliff notes, flashcards and a quiz. A free Google Gemini API key gives the best results; without one it uses a free public AI service when available, then an offline summarizer.

## Features

- **Summarize this page**: reads the current tab (article text, or the transcript of a YouTube video) and produces cliff notes plus flashcards.
- **Ask a question**: add your own question to the flashcards and get an answer based on the page.
- **Quiz mode**: turns the flashcards into a multiple-choice quiz with a scorecard.
- **Explain this**: select text on any page, right-click, choose **Skimr: Explain this**.
- **Vault**: save notes, add your own notes (autosaved), open the source page, delete entries.
- **Export**: print or save any vault note as a PDF with a ruled-paper layout.
- **Citation**: every saved page keeps a ready-made citation line in its notes.

## First-run setup

New users get a short animated guide that walks them through creating their own free Google Gemini key at aistudio.google.com/apikey, then tests the key and saves it. It can be reopened any time from Settings. Each user's key has its own free daily allowance from Google (limits are set by Google and can change).

## How the AI works

Skimr tries these in order and always returns something:

1. **Your Gemini API key** (recommended, Settings tab; free from aistudio.google.com/apikey). Sent only to Google, in a request header.
2. **Free public models** via [Pollinations](https://pollinations.ai). Its anonymous tier now often requires a key, so do not rely on it.
3. **Offline summarizer** built into the extension. A notice is shown when this is used.

Privacy: the text of the page you scan (or the selection you explain) is sent to the AI provider in use (Pollinations or Google). Nothing is sent anywhere when the offline summarizer is used. Vault notes and your key stay in `chrome.storage.local` on your computer.

## Known limits

- Chrome's built-in PDF viewer cannot be read by extensions. Copy a passage and use **Explain this** instead.
- Only the first ~12,000 characters of a page are summarized.
- YouTube videos need captions (including auto-generated ones).
- Chrome system pages and the Chrome Web Store cannot be scanned.

## Install (developer mode)

1. `git clone https://github.com/anubhavtewari7/Skimr-extension.git`
2. Open `chrome://extensions`, turn on **Developer mode**.
3. Click **Load unpacked** and select the cloned folder (the one containing `manifest.json`).
4. Click the Skimr icon to open the side panel. Requires Chrome 116 or newer.

## Development

```bash
npm install
npm run lint        # ESLint
npm run test:unit   # fast unit tests (Node)
npm run test:e2e    # loads the real extension in Chrome with mocked AI/network
npm test            # all of the above
npm run build       # dist/skimr-<version>.zip
```

The end-to-end tests use `playwright-core` with an installed Chrome (set `CHROME_PATH` if it is not at `/usr/bin/google-chrome`). On a machine without a display, run them with `xvfb-run -a npm run test:e2e`.

## Project layout

| File | Purpose |
| --- | --- |
| `manifest.json` | Extension manifest (MV3) |
| `background.js` | Opens the side panel, handles the right-click menu |
| `sidepanel.html/.css/.js` | The UI |
| `ai_service.js` | AI providers, JSON parsing, offline summarizer |
| `quiz.js`, `util.js` | Quiz generation and shared helpers |
| `print.html/.js` | Printable export page |
| `tests/` | Unit and end-to-end tests |

## License

MIT, see `LICENSE`.

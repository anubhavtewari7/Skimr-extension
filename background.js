// Skimr service worker: opens the side panel and handles the right-click "Explain this" action.

const MENU_ID = 'skimr-explain';

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(err => console.error('Skimr: side panel behaviour error:', err));

chrome.runtime.onInstalled.addListener(() => {
  // removeAll first so reloading/updating the extension never hits a duplicate-id error.
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'Skimr: Explain this',
      contexts: ['selection']
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !info.selectionText) return;

  // sidePanel.open() must run synchronously inside the user gesture, so call it before any await.
  if (tab && tab.windowId !== undefined) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(err => {
      console.warn('Skimr: could not open the side panel:', err);
    });
  }

  // The side panel consumes this key whether it was already open (storage.onChanged) or opens afterwards.
  chrome.storage.local.set({ pendingExplanation: info.selectionText.slice(0, 15000) });
});

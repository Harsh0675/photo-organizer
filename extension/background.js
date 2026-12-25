// Clicking the toolbar icon opens the organizer in its own tab.
// The extension needs no special permissions: it only opens its own page.
chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL("app.html") });
});

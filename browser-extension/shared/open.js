if (globalThis.browser?.sidebarAction) {
  browser.action.onClicked.addListener(() => browser.sidebarAction.open());
} else {
  // The panel is opened from the click itself: Chrome grants activeTab for the tab on this path, and not when it opens the panel on
  // its own. Chrome keeps the old setting across reloads, so it is switched off here.
  chrome.action.onClicked.addListener((tab) => chrome.sidePanel.open({ windowId: tab.windowId }));
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
}

// Background service worker — opens Side Panel on extension icon click

export {};

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

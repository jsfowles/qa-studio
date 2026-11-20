chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id === undefined) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });
    await chrome.action.setTitle({ tabId: tab.id, title: "QA Studio" });
  } catch (error) {
    await chrome.action.setTitle({
      tabId: tab.id,
      title: "QA Studio is unavailable on this page",
    });
    console.warn("QA Studio could not open:", error);
  }
});

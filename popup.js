document.getElementById("openOptions").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

(async () => {
  const { claudeApiKey } = await chrome.storage.local.get("claudeApiKey");
  const keyDot = document.getElementById("keyDot");
  const keyText = document.getElementById("keyText");
  if (claudeApiKey) {
    keyDot.className = "dot ok";
    keyText.textContent = "Claude API key set";
  } else {
    keyDot.className = "dot warn";
    keyText.textContent = "No Claude API key — open settings";
  }
})();

chrome.identity.getAuthToken({ interactive: false }, (token) => {
  const gmailDot = document.getElementById("gmailDot");
  const gmailText = document.getElementById("gmailText");
  if (token) {
    gmailDot.className = "dot ok";
    gmailText.textContent = "Gmail connected";
  } else {
    gmailDot.className = "dot warn";
    gmailText.textContent = "Gmail not connected (using preview text)";
  }
});

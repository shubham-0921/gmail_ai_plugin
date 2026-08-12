const apiKeyInput = document.getElementById("apiKey");
const saveKeyBtn = document.getElementById("saveKey");
const keyStatus = document.getElementById("keyStatus");
const connectBtn = document.getElementById("connectGmail");
const disconnectBtn = document.getElementById("disconnectGmail");
const gmailStatus = document.getElementById("gmailStatus");
const extIdEl = document.getElementById("extId");

extIdEl.textContent = chrome.runtime.id;

async function loadState() {
  const { claudeApiKey } = await chrome.storage.local.get("claudeApiKey");
  if (claudeApiKey) {
    apiKeyInput.value = claudeApiKey;
    keyStatus.textContent = "Key saved.";
    keyStatus.className = "status ok";
  }
}
loadState();

saveKeyBtn.addEventListener("click", async () => {
  const key = apiKeyInput.value.trim();
  if (!key.startsWith("sk-ant-")) {
    keyStatus.textContent = 'That doesn\'t look like a Claude API key (should start with "sk-ant-"). Saved anyway.';
    keyStatus.className = "status err";
  } else {
    keyStatus.textContent = "Saved.";
    keyStatus.className = "status ok";
  }
  await chrome.storage.local.set({ claudeApiKey: key });
});

connectBtn.addEventListener("click", () => {
  gmailStatus.textContent = "Connecting…";
  gmailStatus.className = "status";
  chrome.runtime.sendMessage({ type: "CONNECT_GMAIL" }, (res) => {
    if (res?.ok) {
      gmailStatus.textContent = "Connected!";
      gmailStatus.className = "status ok";
    } else {
      gmailStatus.textContent =
        "Failed to connect: " +
        (res?.error || "unknown error") +
        ". Make sure you've set up the OAuth client ID below first.";
      gmailStatus.className = "status err";
    }
  });
});

disconnectBtn.addEventListener("click", () => {
  chrome.identity.getAuthToken({ interactive: false }, (token) => {
    if (!token) {
      gmailStatus.textContent = "Not connected.";
      gmailStatus.className = "status";
      return;
    }
    chrome.identity.removeCachedAuthToken({ token }, () => {
      fetch(`https://accounts.google.com/o/oauth2/revoke?token=${token}`).finally(() => {
        gmailStatus.textContent = "Disconnected.";
        gmailStatus.className = "status";
      });
    });
  });
});

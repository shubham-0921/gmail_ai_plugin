// background.js — service worker
// Handles: Google OAuth token retrieval, Gmail API fetches, and Claude API calls.
// The extension keeps a small in-memory + storage cache so repeated hovers over
// the same email don't re-fetch or re-summarize.

const CACHE_KEY = "gh_summary_cache_v1";
const CACHE_TTL_MS = 1000 * 60 * 60 * 12; // 12h
const MAX_CACHE_ENTRIES = 300;

async function getCache() {
  const { [CACHE_KEY]: cache } = await chrome.storage.local.get(CACHE_KEY);
  return cache || {};
}

async function setCacheEntry(key, value) {
  const cache = await getCache();
  cache[key] = { value, ts: Date.now() };
  const entries = Object.entries(cache);
  if (entries.length > MAX_CACHE_ENTRIES) {
    entries
      .sort((a, b) => a[1].ts - b[1].ts)
      .slice(0, entries.length - MAX_CACHE_ENTRIES)
      .forEach(([k]) => delete cache[k]);
  }
  await chrome.storage.local.set({ [CACHE_KEY]: cache });
}

async function getCacheEntry(key) {
  const cache = await getCache();
  const entry = cache[key];
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) return null;
  return entry.value;
}

// ---------- Google OAuth ----------

function getAuthToken(interactive) {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      if (chrome.runtime.lastError || !token) {
        reject(new Error(chrome.runtime.lastError?.message || "No auth token"));
        return;
      }
      resolve(token);
    });
  });
}

async function fetchGmailThread(threadId) {
  let token;
  try {
    token = await getAuthToken(false);
  } catch (e) {
    token = await getAuthToken(true); // prompt sign-in the first time
  }

  const url = `https://www.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(
    threadId
  )}?format=full`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (res.status === 401) {
    // token expired/invalid — remove from cache and retry once interactively
    await new Promise((resolve) => chrome.identity.removeCachedAuthToken({ token }, resolve));
    const freshToken = await getAuthToken(true);
    const retry = await fetch(url, {
      headers: { Authorization: `Bearer ${freshToken}` },
    });
    if (!retry.ok) throw new Error(`Gmail API error ${retry.status}`);
    return retry.json();
  }

  if (!res.ok) throw new Error(`Gmail API error ${res.status}`);
  return res.json();
}

function decodeBase64Url(data) {
  try {
    const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = atob(normalized);
    // handle UTF-8
    const bytes = Uint8Array.from(decoded, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8").decode(bytes);
  } catch (e) {
    return "";
  }
}

function extractPlainText(payload) {
  if (!payload) return "";

  // Prefer text/plain, fall back to stripped text/html
  let plain = "";
  let html = "";

  function walk(part) {
    if (!part) return;
    const mimeType = part.mimeType || "";
    if (mimeType === "text/plain" && part.body?.data) {
      plain += decodeBase64Url(part.body.data) + "\n";
    } else if (mimeType === "text/html" && part.body?.data) {
      html += decodeBase64Url(part.body.data) + "\n";
    }
    if (part.parts) part.parts.forEach(walk);
  }
  walk(payload);

  if (plain.trim()) return plain.trim();
  if (html.trim()) {
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/\s+/g, " ")
      .trim();
  }
  return "";
}

function headerValue(headers, name) {
  const h = (headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase());
  return h ? h.value : "";
}

function threadToText(thread) {
  const messages = thread.messages || [];
  // Use the latest message(s) — most recent first, cap total length
  const parts = [];
  messages
    .slice(-3) // last 3 messages in the thread is plenty of context
    .forEach((msg) => {
      const headers = msg.payload?.headers || [];
      const from = headerValue(headers, "From");
      const subject = headerValue(headers, "Subject");
      const date = headerValue(headers, "Date");
      const body = extractPlainText(msg.payload) || msg.snippet || "";
      parts.push(`From: ${from}\nSubject: ${subject}\nDate: ${date}\n\n${body}`);
    });
  let text = parts.join("\n\n---\n\n");
  if (text.length > 12000) text = text.slice(0, 12000) + "\n...[truncated]";
  return text;
}

// ---------- Claude API ----------

async function getApiKey() {
  const { claudeApiKey } = await chrome.storage.local.get("claudeApiKey");
  return claudeApiKey || "";
}

async function summarizeWithClaude(emailText, meta) {
  const apiKey = await getApiKey();
  if (!apiKey) {
    throw new Error("NO_API_KEY");
  }

  const prompt = `Summarize this email in 2-3 short bullet points capturing the key information and any action needed. Be concise and skip pleasantries/signatures.

Sender: ${meta.sender || "unknown"}
Subject: ${meta.subject || "unknown"}

Email content:
${emailText}`;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 300,
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(`Claude API error ${res.status}: ${errBody.slice(0, 300)}`);
  }

  const data = await res.json();
  const text = data.content?.map((c) => c.text || "").join("") || "";
  return text.trim();
}

// ---------- Message router ----------

chrome.runtime.onMessage.addListener((msg, sender, sendReply) => {
  (async () => {
    try {
      if (msg.type === "PING") {
        sendReply({ ok: true });
        return;
      }

      if (msg.type === "GET_SUMMARY") {
        const { threadId, subject, sender: fromAddr, fallbackText } = msg;
        const cacheKey = threadId || `fallback:${subject}:${fromAddr}`;

        const cached = await getCacheEntry(cacheKey);
        if (cached) {
          sendReply({ ok: true, summary: cached, cached: true });
          return;
        }

        let emailText = fallbackText || "";
        let usedGmailApi = false;

        if (threadId) {
          try {
            const thread = await fetchGmailThread(threadId);
            const fullText = threadToText(thread);
            if (fullText) {
              emailText = fullText;
              usedGmailApi = true;
            }
          } catch (e) {
            // fall back to DOM snippet text below; surface auth errors distinctly
            if (String(e.message).includes("OAuth") || String(e.message).includes("auth")) {
              sendReply({ ok: false, error: "AUTH_REQUIRED", detail: e.message });
              return;
            }
            console.warn("[gmail-hover-summary] Gmail API fetch failed, using DOM fallback:", e);
          }
        }

        if (!emailText) {
          sendReply({ ok: false, error: "NO_CONTENT" });
          return;
        }

        try {
          const summary = await summarizeWithClaude(emailText, {
            subject,
            sender: fromAddr,
          });
          await setCacheEntry(cacheKey, summary);
          sendReply({ ok: true, summary, usedGmailApi });
        } catch (e) {
          if (String(e.message) === "NO_API_KEY") {
            sendReply({ ok: false, error: "NO_API_KEY" });
          } else {
            sendReply({ ok: false, error: "CLAUDE_ERROR", detail: e.message });
          }
        }
        return;
      }

      if (msg.type === "OPEN_OPTIONS_PAGE") {
        chrome.runtime.openOptionsPage();
        sendReply({ ok: true });
        return;
      }

      if (msg.type === "CONNECT_GMAIL") {
        try {
          await getAuthToken(true);
          sendReply({ ok: true });
        } catch (e) {
          sendReply({ ok: false, error: e.message });
        }
        return;
      }

      sendReply({ ok: false, error: "UNKNOWN_MESSAGE_TYPE" });
    } catch (e) {
      sendReply({ ok: false, error: "INTERNAL_ERROR", detail: String(e) });
    }
  })();
  return true; // keep the message channel open for the async response
});

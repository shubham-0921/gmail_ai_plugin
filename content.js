// content.js — runs on mail.google.com
// Watches the inbox list for hover on an email row, extracts what it can about
// that email (thread id if possible, else subject/snippet/sender), asks the
// background worker for a Claude summary, and renders a floating tooltip.

const HOVER_DELAY_MS = 500;
const HIDE_DELAY_MS = 200;

let hoverTimer = null;
let hideTimer = null;
let currentRow = null;
let tooltipEl = null;
let requestSeq = 0;

function createTooltip() {
  if (tooltipEl) return tooltipEl;
  tooltipEl = document.createElement("div");
  tooltipEl.className = "ghs-tooltip";
  tooltipEl.style.display = "none";
  document.body.appendChild(tooltipEl);

  tooltipEl.addEventListener("mouseenter", () => {
    clearTimeout(hideTimer);
  });
  tooltipEl.addEventListener("mouseleave", () => {
    scheduleHide();
  });
  return tooltipEl;
}

function positionTooltip(row) {
  const rect = row.getBoundingClientRect();
  const el = createTooltip();
  const top = rect.bottom + window.scrollY + 6;
  let left = rect.left + window.scrollX;
  const maxLeft = window.scrollX + document.documentElement.clientWidth - 340;
  if (left > maxLeft) left = Math.max(8, maxLeft);
  el.style.top = `${top}px`;
  el.style.left = `${left}px`;
}

function showTooltip(html) {
  const el = createTooltip();
  el.innerHTML = html;
  el.style.display = "block";
}

function hideTooltip() {
  if (tooltipEl) tooltipEl.style.display = "none";
}

function scheduleHide() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    hideTooltip();
  }, HIDE_DELAY_MS);
}

// ---------- Extracting email info from a Gmail row ----------

function findRowFromEventTarget(target) {
  // Gmail inbox rows are <tr class="zA ...">. This class name has been stable
  // across Gmail's redesigns for a long time, but we fall back gracefully.
  return target.closest("tr.zA");
}

function extractThreadId(row) {
  // Try a few known attribute strategies; Gmail doesn't officially expose
  // this, so we're defensive here.
  const directAttrs = ["data-legacy-thread-id", "data-thread-id", "data-thread-perm-id"];
  for (const attr of directAttrs) {
    const val = row.getAttribute(attr);
    if (val) return val;
  }

  // Look for a nested element carrying a thread-ish data attribute.
  const nested = row.querySelector("[data-legacy-thread-id],[data-thread-id]");
  if (nested) {
    return (
      nested.getAttribute("data-legacy-thread-id") || nested.getAttribute("data-thread-id")
    );
  }

  // Fall back to parsing an anchor href like #inbox/FMfcgz... — the fragment
  // after the last slash is usable as a Gmail API thread id.
  const link = row.querySelector("a[href*='#']");
  if (link) {
    const href = link.getAttribute("href") || "";
    const match = href.match(/#[^/]+\/([A-Za-z0-9_-]{10,})/);
    if (match) return match[1];
  }

  return null;
}

function extractFallbackInfo(row) {
  const sender =
    row.querySelector("[email]")?.getAttribute("email") ||
    row.querySelector(".yW span[name]")?.getAttribute("name") ||
    row.querySelector(".yX.xY, .yW")?.textContent?.trim() ||
    "";
  const subject = row.querySelector(".y6 span[id], .bog")?.textContent?.trim() || "";
  const snippet = row.querySelector(".y2")?.textContent?.replace(/^-\s*/, "").trim() || "";

  return { sender, subject, snippet };
}

// ---------- Core hover handling ----------

function handleMouseOver(e) {
  const row = findRowFromEventTarget(e.target);
  if (!row) return;
  if (row === currentRow) {
    clearTimeout(hideTimer);
    return;
  }

  clearTimeout(hoverTimer);
  clearTimeout(hideTimer);
  currentRow = row;

  hoverTimer = setTimeout(() => requestSummaryForRow(row), HOVER_DELAY_MS);
}

function handleMouseOut(e) {
  const row = findRowFromEventTarget(e.target);
  if (!row) return;
  const related = e.relatedTarget;
  if (related && row.contains(related)) return;

  clearTimeout(hoverTimer);
  if (row === currentRow) {
    scheduleHide();
  }
}

async function requestSummaryForRow(row) {
  const mySeq = ++requestSeq;
  const threadId = extractThreadId(row);
  const { sender, subject, snippet } = extractFallbackInfo(row);

  positionTooltip(row);
  showTooltip(renderLoading(subject));

  chrome.runtime.sendMessage(
    {
      type: "GET_SUMMARY",
      threadId,
      subject,
      sender,
      fallbackText: snippet ? `Subject: ${subject}\n\n${snippet}` : "",
    },
    (response) => {
      if (mySeq !== requestSeq) return; // a newer hover superseded this one
      if (chrome.runtime.lastError) {
        showTooltip(renderError("Extension error. Try reloading Gmail.", subject));
        return;
      }
      if (!response) {
        showTooltip(renderError("No response from extension.", subject));
        return;
      }
      if (!response.ok) {
        showTooltip(renderErrorForCode(response.error, subject));
        return;
      }
      showTooltip(renderSummary(response.summary, subject, response.usedGmailApi));
    }
  );
}

// ---------- Rendering ----------

function escapeHtml(s) {
  const div = document.createElement("div");
  div.textContent = s || "";
  return div.innerHTML;
}

function renderLoading(subject) {
  return `
    <div class="ghs-header">${escapeHtml(subject || "Email")}</div>
    <div class="ghs-body ghs-loading">
      <span class="ghs-spinner"></span> Summarizing...
    </div>
  `;
}

function renderSummary(summary, subject, usedGmailApi) {
  const bullets = escapeHtml(summary).replace(/\n/g, "<br>");
  return `
    <div class="ghs-header">${escapeHtml(subject || "Email")}</div>
    <div class="ghs-body">${bullets}</div>
    <div class="ghs-footer">${usedGmailApi ? "Full email" : "Preview only"} · Claude</div>
  `;
}

function renderErrorForCode(code, subject) {
  if (code === "NO_API_KEY") {
    return `
      <div class="ghs-header">${escapeHtml(subject || "Email")}</div>
      <div class="ghs-body ghs-error">No Claude API key set.</div>
      <div class="ghs-footer"><a href="#" class="ghs-open-options">Open extension settings</a></div>
    `;
  }
  if (code === "AUTH_REQUIRED") {
    return `
      <div class="ghs-header">${escapeHtml(subject || "Email")}</div>
      <div class="ghs-body ghs-error">Gmail access needed for full summaries.</div>
      <div class="ghs-footer"><a href="#" class="ghs-connect-gmail">Connect Gmail</a></div>
    `;
  }
  if (code === "NO_CONTENT") {
    return renderError("Couldn't read this email's content.", subject);
  }
  return renderError("Couldn't summarize this email.", subject);
}

function renderError(message, subject) {
  return `
    <div class="ghs-header">${escapeHtml(subject || "Email")}</div>
    <div class="ghs-body ghs-error">${escapeHtml(message)}</div>
  `;
}

// ---------- Event delegation on the tooltip for links ----------

document.addEventListener("click", (e) => {
  const optionsLink = e.target.closest?.(".ghs-open-options");
  if (optionsLink) {
    e.preventDefault();
    // Content scripts can't open extension pages directly; ask the background
    // worker to do it.
    chrome.runtime.sendMessage({ type: "OPEN_OPTIONS_PAGE" });
    return;
  }
  const connectLink = e.target.closest?.(".ghs-connect-gmail");
  if (connectLink) {
    e.preventDefault();
    connectLink.textContent = "Connecting...";
    chrome.runtime.sendMessage({ type: "CONNECT_GMAIL" }, (res) => {
      if (res?.ok) {
        connectLink.textContent = "Connected! Hover again to summarize.";
      } else {
        connectLink.textContent = "Failed to connect. Try again.";
      }
    });
  }
});

// ---------- Wire up listeners ----------

document.addEventListener("mouseover", handleMouseOver, true);
document.addEventListener("mouseout", handleMouseOut, true);

// Hide tooltip on scroll (position would go stale) and on navigation within Gmail's SPA.
window.addEventListener("scroll", () => {
  hideTooltip();
}, true);

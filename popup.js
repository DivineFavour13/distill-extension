// popup.js — Distill Extension Popup Controller

"use strict";

// ─── State ────────────────────────────────────────────────────────
let currentTab = null;
let currentSummary = null;
let currentPageContent = null;
let isHighlighted = false;
let selectedStyle = "standard";
let chatHistory = [];
let isChatLoading = false;

// ─── DOM Refs ─────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);

const states = {
  idle:    $("stateIdle"),
  loading: $("stateLoading"),
  error:   $("stateError"),
  nokey:   $("stateNoKey"),
  result:  $("stateResult"),
};

// ─── Init ─────────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", async () => {
  await initTab();
  await loadDefaultStyle();
  bindEvents();
  await restoreState();
});

async function initTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tab;

    // Set page title
    const titleEl = $("pageTitle");
    titleEl.textContent = tab.title || tab.url || "Unknown page";
    titleEl.title = tab.title || "";

    // Set favicon
    const faviconEl = $("pageFavicon");
    if (tab.favIconUrl) {
      const img = document.createElement("img");
      img.src = tab.favIconUrl;
      img.alt = "";
      img.onerror = () => { faviconEl.innerHTML = ""; };
      faviconEl.appendChild(img);
    }
  } catch (err) {
    console.warn("[Distill] Could not get tab info:", err);
  }
}

async function loadDefaultStyle() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
    if (resp.success && resp.data.summaryStyle) {
      setStyle(resp.data.summaryStyle);
    }
  } catch (_) {}
}

async function restoreState() {
  if (!currentTab?.url) { showState("idle"); return; }
  try {
    const key = "popupState_" + currentTab.url;
    const result = await chrome.storage.local.get(key);
    const saved = result[key];
    if (saved && saved.summary) {
      currentSummary = saved.summary;
      isHighlighted = saved.isHighlighted || false;
      renderResult(saved.summary, saved.fromCache);
      updateHighlightBtn();
      await restoreChatHistory();
      // Silently extract page content in background so chat works immediately
      extractPageContentSilently();
    } else {
      showState("idle");
    }
  } catch (_) {
    showState("idle");
  }
}

async function extractPageContentSilently() {
  try {
    let result = await sendToContent({ type: "EXTRACT_CONTENT" }).catch(() => null);
    if (!result?.success) {
      // Try injecting content script first
      await chrome.scripting.executeScript({ target: { tabId: currentTab.id }, files: ["content.js"] });
      await new Promise(r => setTimeout(r, 300));
      result = await sendToContent({ type: "EXTRACT_CONTENT" }).catch(() => null);
    }
    if (result?.success) {
      currentPageContent = result.data.text;
    }
  } catch (_) {}
}

async function saveState(summary, fromCache) {
  if (!currentTab?.url) return;
  try {
    const key = "popupState_" + currentTab.url;
    await chrome.storage.local.set({
      [key]: { summary, fromCache, isHighlighted, timestamp: Date.now() }
    });
  } catch (_) {}
}

// ─── Event Binding ────────────────────────────────────────────────
function bindEvents() {
  // Settings button
  $("settingsBtn").addEventListener("click", () => {
    chrome.runtime.openOptionsPage();
  });

  // Style pills — auto re-summarize if result is already showing
  document.querySelectorAll(".pill").forEach(pill => {
    pill.addEventListener("click", () => {
      const newStyle = pill.dataset.style;
      if (newStyle === selectedStyle) return;
      setStyle(newStyle);
      // If we already have a summary, auto re-summarize with new style
      if (currentSummary) {
        runSummarize(true);
      }
    });
    pill.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const newStyle = pill.dataset.style;
        setStyle(newStyle);
        if (currentSummary) runSummarize(true);
      }
    });
  });

  // Summarize button
  $("summarizeBtn").addEventListener("click", () => runSummarize());

  // Retry
  $("retryBtn").addEventListener("click", () => runSummarize(true));

  // Error → settings
  $("errorSettingsBtn").addEventListener("click", () => chrome.runtime.openOptionsPage());

  // No key → settings
  $("goSettingsBtn").addEventListener("click", () => chrome.runtime.openOptionsPage());

  // Copy
  $("copyBtn").addEventListener("click", handleCopy);

  // Highlight
  $("highlightBtn").addEventListener("click", handleHighlight);

  // Re-run (clears cache)
  $("refreshBtn").addEventListener("click", () => runSummarize(true));

  // Chat
  $("chatSendBtn").addEventListener("click", handleChatSend);
  $("chatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleChatSend();
    }
  });
}

function setStyle(style) {
  selectedStyle = style;
  document.querySelectorAll(".pill").forEach(pill => {
    const isActive = pill.dataset.style === style;
    pill.classList.toggle("active", isActive);
    pill.setAttribute("aria-checked", isActive ? "true" : "false");
  });
}

// ─── Core: Summarize Flow ─────────────────────────────────────────
async function runSummarize(forceRefresh = false) {
  if (!currentTab) return;

  // Clear any existing highlights
  if (isHighlighted) {
    await sendToContent({ type: "CLEAR_HIGHLIGHTS" });
    isHighlighted = false;
    updateHighlightBtn();
  }

  showState("loading");
  setLoaderText("Extracting content…");

  try {
    // Step 1: Extract content from page
    // If content script isn't active (e.g. after extension reload), inject it first
    let extractResult;
    try {
      extractResult = await sendToContent({ type: "EXTRACT_CONTENT" });
    } catch (err) {
      // Content script not active — inject it programmatically and retry
      try {
        await chrome.scripting.executeScript({
          target: { tabId: currentTab.id },
          files: ["content.js"]
        });
        // Small delay for script to initialize
        await new Promise(r => setTimeout(r, 300));
        extractResult = await sendToContent({ type: "EXTRACT_CONTENT" });
      } catch (injectErr) {
        showError("Cannot summarize this page. Try on a regular article or webpage.");
        return;
      }
    }

    if (!extractResult?.success) {
      showError("Failed to extract page content. Try refreshing the page.");
      return;
    }

    const { title, url, text, wordCount } = extractResult.data;
    currentPageContent = text;

    if (!text || text.trim().length < 20) {
      showError("This page doesn't have enough readable content to summarize.");
      return;
    }

    setLoaderText("Sending to AI…");

    // Step 2: Clear cache if force refresh
    if (forceRefresh) {
      await chrome.runtime.sendMessage({ type: "CLEAR_CACHE", payload: { url } });
    }

    // Step 3: Request summary from background
    const summaryResp = await chrome.runtime.sendMessage({
      type: "SUMMARIZE",
      payload: {
        content: text,
        url,
        title,
        style: selectedStyle
      }
    });

    if (!summaryResp.success) {
      if (summaryResp.error === "NO_API_KEY" || summaryResp.error === "INVALID_KEY") {
        showState("nokey");
        return;
      }
      showError(summaryResp.message || "Summarization failed. Please try again.");
      return;
    }

    // Step 4: Render result
    currentSummary = summaryResp.data;
    // Reset chat history for new summarization
    chatHistory = [];
    await saveChatHistory();
    $("chatMessages").innerHTML = "";
    renderResult(summaryResp.data, summaryResp.fromCache);
    await saveState(summaryResp.data, summaryResp.fromCache);

  } catch (err) {
    console.error("[Distill] Popup error:", err);
    showError("An unexpected error occurred. Please try again.");
  }
}

// ─── Render Result ────────────────────────────────────────────────
function renderResult(data, fromCache = false) {
  // Meta chips
  $("metaTimeVal").textContent = `${data.readingTime} min read`;
  $("metaWordsVal").textContent = `${formatNumber(data.wordCount)} words`;

  const sentimentEl = $("metaSentimentVal");
  sentimentEl.textContent = capitalize(data.sentiment);
  const sentimentChip = $("metaSentiment");
  sentimentChip.dataset.sentiment = data.sentiment;

  const cacheChip = $("cacheChip");
  if (fromCache) {
    cacheChip.classList.remove("hidden");
  } else {
    cacheChip.classList.add("hidden");
  }

  // Summary
  $("summaryText").textContent = data.summary;

  // Bullets
  const bulletsList = $("bulletsList");
  bulletsList.innerHTML = "";
  if (data.bullets.length > 0) {
    data.bullets.forEach(b => {
      const li = document.createElement("li");
      li.textContent = b;
      bulletsList.appendChild(li);
    });
    $("bulletsSection").classList.remove("hidden");
  } else {
    $("bulletsSection").classList.add("hidden");
  }

  // Insights
  const insightsList = $("insightsList");
  insightsList.innerHTML = "";
  if (data.insights.length > 0) {
    data.insights.forEach(ins => {
      const li = document.createElement("li");
      li.textContent = ins;
      insightsList.appendChild(li);
    });
    $("insightsSection").classList.remove("hidden");
  } else {
    $("insightsSection").classList.add("hidden");
  }

  showState("result");
}

// ─── Copy Handler ─────────────────────────────────────────────────
async function handleCopy() {
  if (!currentSummary) return;

  const text = formatSummaryAsText(currentSummary);

  try {
    await navigator.clipboard.writeText(text);
    const btn = $("copyBtn");
    btn.classList.add("success");
    btn.querySelector("svg").style.display = "none";
    btn.childNodes[btn.childNodes.length - 1].textContent = " Copied!";
    setTimeout(() => {
      btn.classList.remove("success");
      btn.querySelector("svg").style.display = "";
      btn.childNodes[btn.childNodes.length - 1].textContent = " Copy";
    }, 2000);
  } catch (err) {
    console.warn("[Distill] Copy failed:", err);
  }
}

function formatSummaryAsText(data) {
  const lines = [];
  lines.push(`📄 ${currentTab?.title || "Page Summary"}`);
  lines.push(`🕐 ${data.readingTime} min read · ${formatNumber(data.wordCount)} words\n`);
  lines.push(`SUMMARY\n${data.summary}\n`);

  if (data.bullets.length > 0) {
    lines.push("KEY POINTS");
    data.bullets.forEach(b => lines.push(`• ${b}`));
    lines.push("");
  }

  if (data.insights.length > 0) {
    lines.push("INSIGHTS");
    data.insights.forEach(i => lines.push(`→ ${i}`));
    lines.push("");
  }

  lines.push("— Summarized by Distill");
  return lines.join("\n");
}

// ─── Highlight Handler ────────────────────────────────────────────
async function handleHighlight() {
  if (!currentSummary) return;

  if (isHighlighted) {
    await sendToContent({ type: "CLEAR_HIGHLIGHTS" });
    isHighlighted = false;
  } else {
    const keywords = extractKeywords(currentSummary);
    if (keywords.length > 0) {
      await sendToContent({ type: "HIGHLIGHT_KEYWORDS", payload: { keywords } });
      isHighlighted = true;
    }
  }

  updateHighlightBtn();
  await saveState(currentSummary, false);
}

function extractKeywords(data) {
  const unescape = str => str.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const allText = unescape([data.summary || "", ...(data.bullets || []), ...(data.insights || [])].join(" "));

  const stopWords = new Set(["the","a","an","and","or","but","in","on","at","to","for","of","with","by","from","is","are","was","were","be","been","has","have","had","this","that","these","those","it","its","as","also","more","about","than","their","they","into","over","after","across","through","which","there","where","when","who","what","how","not","all","will","can","one","two","three","per","least","during","including"]);

  const phrases = [];

  // Capitalized multi-word phrases (proper nouns)
  const capMatches = allText.match(/[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)+/g) || [];
  phrases.push(...capMatches.slice(0, 4));

  // Numbers with context
  const numMatches = allText.match(/\d+[\s,]+[a-zA-Z]+/g) || [];
  phrases.push(...numMatches.slice(0, 2));

  // High-frequency significant words
  const words = allText.match(/\b[a-zA-Z]{6,}\b/g) || [];
  const significant = words.filter(w => !stopWords.has(w.toLowerCase()));
  const freq = {};
  significant.forEach(w => { const k = w.toLowerCase(); freq[k] = (freq[k] || 0) + 1; });
  const topWords = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([w]) => w);
  phrases.push(...topWords);

  return [...new Set(phrases)].slice(0, 8).filter(p => p.length > 3);
}

function updateHighlightBtn() {
  const btn = $("highlightBtn");
  const label = $("highlightBtnLabel");
  btn.classList.toggle("active", isHighlighted);
  label.textContent = isHighlighted ? "Clear" : "Highlight";
}

// ─── Messaging ────────────────────────────────────────────────────
function sendToContent(message) {
  return new Promise((resolve, reject) => {
    if (!currentTab?.id) {
      reject(new Error("No active tab"));
      return;
    }
    chrome.tabs.sendMessage(currentTab.id, message, (resp) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(resp);
    });
  });
}

// ─── UI Helpers ───────────────────────────────────────────────────
function showState(name) {
  Object.entries(states).forEach(([key, el]) => {
    if (el) el.classList.toggle("hidden", key !== name);
  });
}

function showError(message) {
  $("errorMessage").textContent = message;
  showState("error");
}

function setLoaderText(text) {
  const el = $("loaderText");
  if (el) el.textContent = text;
}

// ─── Chat ─────────────────────────────────────────────────────────
async function handleChatSend() {
  const input = $("chatInput");
  const question = input.value.trim();
  if (!question || isChatLoading) return;
  if (!currentPageContent) {
    appendChatMsg("ai", "Please summarize the page first before asking questions.");
    return;
  }

  input.value = "";
  isChatLoading = true;
  $("chatSendBtn").disabled = true;

  appendChatMsg("user", question);
  const typingId = appendTyping();

  const resp = await chrome.runtime.sendMessage({
    type: "CHAT",
    payload: {
      question,
      pageContent: currentPageContent,
      pageTitle: currentTab?.title || "",
      chatHistory
    }
  });

  removeTyping(typingId);
  isChatLoading = false;
  $("chatSendBtn").disabled = false;

  if (resp.success) {
    appendChatMsg("ai", resp.answer);
    // Add to history for multi-turn context
    chatHistory.push({ role: "user", content: question });
    chatHistory.push({ role: "assistant", content: resp.answer });
    // Keep history manageable (last 6 exchanges)
    if (chatHistory.length > 12) chatHistory = chatHistory.slice(-12);
    // Save chat history to storage
    saveChatHistory();
  } else {
    appendChatMsg("ai", "Sorry, I couldn't answer that. " + (resp.message || "Please try again."));
  }

  input.focus();
}

function appendChatMsg(role, text) {
  const messages = $("chatMessages");
  const msg = document.createElement("div");
  msg.className = `chat-msg ${role}`;

  const label = document.createElement("div");
  label.className = "chat-msg-label";
  label.textContent = role === "user" ? "You" : "Distill AI";

  const bubble = document.createElement("div");
  bubble.className = "chat-msg-bubble";
  bubble.textContent = text;

  msg.appendChild(label);
  msg.appendChild(bubble);
  messages.appendChild(msg);
  messages.scrollTop = messages.scrollHeight;
  return msg;
}

function appendTyping() {
  const messages = $("chatMessages");
  const id = "typing-" + Date.now();
  const msg = document.createElement("div");
  msg.className = "chat-msg ai chat-typing";
  msg.id = id;

  const label = document.createElement("div");
  label.className = "chat-msg-label";
  label.textContent = "Distill AI";

  const bubble = document.createElement("div");
  bubble.className = "chat-msg-bubble";
  bubble.innerHTML = `<span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>`;

  msg.appendChild(label);
  msg.appendChild(bubble);
  messages.appendChild(msg);
  messages.scrollTop = messages.scrollHeight;
  return id;
}

function removeTyping(id) {
  const el = document.getElementById(id);
  if (el) el.remove();
}

async function saveChatHistory() {
  if (!currentTab?.url) return;
  try {
    const key = "chatHistory_" + currentTab.url;
    await chrome.storage.local.set({ [key]: chatHistory });
  } catch (_) {}
}

async function restoreChatHistory() {
  if (!currentTab?.url) return;
  try {
    const key = "chatHistory_" + currentTab.url;
    const result = await chrome.storage.local.get(key);
    const saved = result[key];
    if (saved && saved.length > 0) {
      chatHistory = saved;
      // Re-render chat messages
      const messages = $("chatMessages");
      messages.innerHTML = "";
      for (const msg of chatHistory) {
        appendChatMsg(msg.role === "user" ? "user" : "ai", msg.content);
      }
    }
  } catch (_) {}
}

function formatNumber(n) {
  if (!n) return "0";
  return n.toLocaleString();
}

function capitalize(str) {
  if (!str) return "";
  return str.charAt(0).toUpperCase() + str.slice(1);
}

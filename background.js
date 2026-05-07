// background.js — Service Worker (Groq API)

const CACHE_VERSION = 1;
const CACHE_TTL_MS = 1000 * 60 * 30;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "SUMMARIZE") { handleSummarize(message.payload, sendResponse); return true; }
  if (message.type === "CHAT") { handleChat(message.payload, sendResponse); return true; }
  if (message.type === "CLEAR_CACHE") { clearCache(message.payload?.url, sendResponse); return true; }
  if (message.type === "GET_SETTINGS") { getSettings(sendResponse); return true; }
  if (message.type === "SAVE_SETTINGS") { saveSettings(message.payload, sendResponse); return true; }
});

async function getSettings(sendResponse) {
  try {
    const result = await chrome.storage.sync.get(["apiKey", "model", "summaryStyle"]);
    sendResponse({ success: true, data: result });
  } catch (err) { sendResponse({ success: false, error: err.message }); }
}

async function saveSettings(settings, sendResponse) {
  try { await chrome.storage.sync.set(settings); sendResponse({ success: true }); }
  catch (err) { sendResponse({ success: false, error: err.message }); }
}

function getCacheKey(url) { return `cache_v${CACHE_VERSION}_${url}`; }

async function getCached(url) {
  const key = getCacheKey(url);
  const result = await chrome.storage.local.get(key);
  const entry = result[key];
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL_MS) { await chrome.storage.local.remove(key); return null; }
  return entry.data;
}

async function setCache(url, data) {
  const key = getCacheKey(url);
  await chrome.storage.local.set({ [key]: { data, timestamp: Date.now() } });
}

async function clearCache(url, sendResponse) {
  try {
    if (url) { await chrome.storage.local.remove(getCacheKey(url)); }
    else {
      const all = await chrome.storage.local.get(null);
      const keys = Object.keys(all).filter(k => k.startsWith(`cache_v${CACHE_VERSION}_`));
      await chrome.storage.local.remove(keys);
    }
    sendResponse({ success: true });
  } catch (err) { sendResponse({ success: false, error: err.message }); }
}

async function handleSummarize({ content, url, title, style }, sendResponse) {
  try {
    const cached = await getCached(url);
    if (cached) { sendResponse({ success: true, data: cached, fromCache: true }); return; }

    const settings = await chrome.storage.sync.get(["apiKey", "model"]);
    const apiKey = settings.apiKey;

    if (!apiKey) {
      sendResponse({ success: false, error: "NO_API_KEY", message: "Please add your Groq API key in the extension settings." });
      return;
    }

    const model = settings.model || "llama-3.3-70b-versatile";
    const prompt = buildPrompt(content, title, url, style || "standard");

    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.3,
        max_tokens: 1024
      })
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      const errMsg = errData?.error?.message || "";
      if (response.status === 401) {
        sendResponse({ success: false, error: "INVALID_KEY", message: "Invalid API key. Please check your settings." });
      } else if (response.status === 429) {
        sendResponse({ success: false, error: "RATE_LIMIT", message: "Rate limited. Please wait a moment and try again." });
      } else {
        sendResponse({ success: false, error: "API_ERROR", message: `Error ${response.status}: ${errMsg}` });
      }
      return;
    }

    const data = await response.json();
    const rawText = data?.choices?.[0]?.message?.content || "";

    if (!rawText) {
      sendResponse({ success: false, error: "EMPTY_RESPONSE", message: "AI returned an empty response. Try again." });
      return;
    }

    const parsed = parseAIResponse(rawText);
    await setCache(url, parsed);
    sendResponse({ success: true, data: parsed, fromCache: false });

  } catch (err) {
    console.error("[Distill] Background error:", err);
    sendResponse({ success: false, error: "NETWORK_ERROR", message: "Network error. Check your internet connection and try again." });
  }
}

function buildPrompt(content, title, url, style) {
  const styleInstructions = {
    standard: "Provide a thorough summary with key insights and bullet points.",
    brief: "Be very concise. Maximum 3 bullet points. One-line insights only.",
    detailed: "Provide a comprehensive analysis with extensive bullet points and deeper insights.",
    eli5: "Explain this like I am 5 years old. Use simple words and short sentences."
  };
  const instruction = styleInstructions[style] || styleInstructions.standard;
  return `You are Distill, a precise content summarizer. Analyze this webpage and respond with ONLY valid JSON (no markdown, no backticks, no extra text whatsoever).

Page Title: ${title}
URL: ${url}

Content:
${content.slice(0, 8000)}

${instruction}

Respond ONLY with this exact JSON structure:
{
  "summary": "2-3 sentence overview of what this page is about",
  "bullets": ["key point 1", "key point 2", "key point 3"],
  "insights": ["interesting insight 1", "insight 2"],
  "readingTime": 3,
  "wordCount": 800,
  "sentiment": "neutral",
  "category": "article"
}

Rules: bullets 3-6 items, insights 2-4 items, sentiment must be one of: positive, neutral, negative, mixed. NO text outside the JSON.`;
}

function parseAIResponse(raw) {
  try {
    const cleaned = raw.replace(/```json|```/g, "").trim();
    const parsed = JSON.parse(cleaned);
    return {
      summary: sanitize(parsed.summary || ""),
      bullets: (parsed.bullets || []).map(sanitize).filter(Boolean),
      insights: (parsed.insights || []).map(sanitize).filter(Boolean),
      readingTime: Math.max(1, parseInt(parsed.readingTime) || 1),
      wordCount: parseInt(parsed.wordCount) || 0,
      sentiment: ["positive", "neutral", "negative", "mixed"].includes(parsed.sentiment) ? parsed.sentiment : "neutral",
      category: parsed.category || "other"
    };
  } catch (err) {
    return { summary: sanitize(raw.slice(0, 500)), bullets: [], insights: [], readingTime: 1, wordCount: 0, sentiment: "neutral", category: "other" };
  }
}

async function handleChat({ question, pageContent, pageTitle, chatHistory }, sendResponse) {
  try {
    const settings = await chrome.storage.sync.get(["apiKey", "model"]);
    const apiKey = settings.apiKey;
    if (!apiKey) {
      sendResponse({ success: false, message: "No API key found. Please check settings." });
      return;
    }

    const model = settings.model || "llama-3.3-70b-versatile";

    // Build messages with history for multi-turn chat
    const messages = [
      {
        role: "user",
        content: `You are a helpful assistant answering questions about a specific webpage. 
Only answer based on the page content provided. If the answer is not in the page content, say so clearly.
Be concise and direct. Do not make up information.

Page Title: ${pageTitle}

Page Content:
${pageContent.slice(0, 6000)}`
      },
      {
        role: "assistant",
        content: "Understood. I will only answer questions based on the page content you provided. What would you like to know?"
      },
      // Add chat history
      ...(chatHistory || []),
      // Current question
      { role: "user", content: question }
    ];

    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.3,
        max_tokens: 512
      })
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      sendResponse({ success: false, message: errData?.error?.message || "Chat failed. Try again." });
      return;
    }

    const data = await response.json();
    const answer = data?.choices?.[0]?.message?.content || "";
    sendResponse({ success: true, answer: sanitize(answer) });

  } catch (err) {
    sendResponse({ success: false, message: "Network error. Try again." });
  }
}

function sanitize(str) {
  if (typeof str !== "string") return "";
  return str.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/&/g, "&amp;").slice(0, 1000);
}

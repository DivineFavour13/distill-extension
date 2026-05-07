// content.js — Content Script
"use strict";

(function () {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "EXTRACT_CONTENT") {
      try {
        const result = extractContent();
        sendResponse({ success: true, data: result });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
      return true;
    }
    if (message.type === "HIGHLIGHT_KEYWORDS") {
      try { highlightKeywords(message.payload.keywords); sendResponse({ success: true }); }
      catch (err) { sendResponse({ success: false, error: err.message }); }
      return true;
    }
    if (message.type === "CLEAR_HIGHLIGHTS") {
      clearHighlights();
      sendResponse({ success: true });
      return true;
    }
  });

  // ─── Content Extraction ──────────────────────────────────────────
  function extractContent() {
    const title = document.title || "";
    const url = window.location.href;
    const text = extractReadableText();
    const wordCount = text.split(/\s+/).filter(Boolean).length;
    return { title, url, text, wordCount };
  }

  function extractReadableText() {
    // Remove noisy elements from a clone first
    const bodyClone = document.body.cloneNode(true);
    const noisy = [
      "script", "style", "noscript", "iframe", "nav", "header", "footer",
      "aside", "form", "button", "input", "select", "textarea",
      ".ad", ".advertisement", ".sidebar", ".menu", ".navigation",
      ".cookie", ".popup", ".modal", ".banner", ".share", ".social",
      ".comments", "#comments", ".related", "[aria-hidden='true']",
      ".skip-link", ".breadcrumb", ".pagination"
    ];
    noisy.forEach(sel => {
      try { bodyClone.querySelectorAll(sel).forEach(n => n.remove()); } catch (_) {}
    });

    // Priority 1: Semantic / common article selectors
    const articleSelectors = [
      "article",
      "[role='main']",
      "main",
      ".article-body", ".article__body", ".article-content",
      ".post-content", ".post-body", ".post__content",
      ".entry-content", ".entry__content",
      ".content-body", ".story-body", ".story__body",
      ".blog-content", ".blog__content",
      ".page-content", ".page__content",
      "#article-body", "#post-body", "#content-body",
      ".single-content", ".main-content",
      "[itemprop='articleBody']",
      ".td-post-content", ".wpb_wrapper"
    ];

    for (const sel of articleSelectors) {
      const el = bodyClone.querySelector(sel);
      if (el) {
        const text = getCleanText(el);
        if (text.length > 200) return text;
      }
    }

    // Priority 2: Largest paragraph-density block
    const candidate = findDensestBlock(bodyClone);
    if (candidate) {
      const text = getCleanText(candidate);
      if (text.length > 200) return text;
    }

    // Priority 3: All paragraphs combined
    const paragraphs = Array.from(bodyClone.querySelectorAll("p"))
      .map(p => p.textContent.trim())
      .filter(t => t.length > 40);
    if (paragraphs.length > 0) {
      const text = paragraphs.join("\n\n");
      if (text.length > 100) return text;
    }

    // Last resort: full body text
    return getCleanText(bodyClone);
  }

  function findDensestBlock(root) {
    const candidates = Array.from(root.querySelectorAll("div, section, article, main, td"));
    let best = null;
    let bestScore = 0;

    for (const el of candidates) {
      const paragraphs = el.querySelectorAll("p");
      if (paragraphs.length < 1) continue;
      const textLen = Array.from(paragraphs).reduce((sum, p) => sum + p.textContent.trim().length, 0);
      const score = textLen + (paragraphs.length * 50);
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  function getCleanText(el) {
    let text = el.innerText || el.textContent || "";
    return text
      .replace(/\t/g, " ")
      .replace(/[ ]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // ─── Keyword Highlighting ────────────────────────────────────────
  const HIGHLIGHT_CLASS = "distill-highlight";
  const HIGHLIGHT_STYLE_ID = "distill-highlight-styles";

  function highlightKeywords(keywords) {
    clearHighlights();
    if (!document.getElementById(HIGHLIGHT_STYLE_ID)) {
      const style = document.createElement("style");
      style.id = HIGHLIGHT_STYLE_ID;
      style.textContent = `.${HIGHLIGHT_CLASS} { background: rgba(212,175,55,0.35); border-bottom: 2px solid rgba(212,175,55,0.8); border-radius: 2px; padding: 0 1px; }`;
      document.head.appendChild(style);
    }
    if (!keywords || keywords.length === 0) return;
    const safeKeywords = keywords.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const regex = new RegExp(`(${safeKeywords})`, "gi");
    walkTextNodes(document.body, (node) => {
      const text = node.textContent;
      if (!regex.test(text)) return;
      regex.lastIndex = 0;
      const fragment = document.createDocumentFragment();
      let lastIndex = 0, match;
      while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIndex) fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
        const mark = document.createElement("mark");
        mark.className = HIGHLIGHT_CLASS;
        mark.textContent = match[0];
        fragment.appendChild(mark);
        lastIndex = regex.lastIndex;
      }
      if (lastIndex < text.length) fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
      node.parentNode.replaceChild(fragment, node);
    });
  }

  function walkTextNodes(root, callback) {
    const skipTags = new Set(["SCRIPT", "STYLE", "TEXTAREA", "INPUT", "CODE", "PRE"]);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.textContent.trim()) return NodeFilter.FILTER_SKIP;
        if (node.parentElement && skipTags.has(node.parentElement.tagName)) return NodeFilter.FILTER_SKIP;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) nodes.push(node);
    nodes.forEach(callback);
  }

  function clearHighlights() {
    document.querySelectorAll(`.${HIGHLIGHT_CLASS}`).forEach(el => {
      const parent = el.parentNode;
      parent.replaceChild(document.createTextNode(el.textContent), el);
      parent.normalize();
    });
  }
})();

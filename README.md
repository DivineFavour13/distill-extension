# ◈ Distill — AI Page Summarizer

> Extract the essence of any webpage. AI-powered summaries in seconds.

A Chrome Extension (Manifest V3) that extracts meaningful content from any webpage, sends it to Anthropic's Claude API, and displays a structured summary with key points, insights, reading time, and optional keyword highlighting.

---

## ✨ Features

- **Smart content extraction** — Heuristic-based readability parsing avoids sidebars, navbars, and ads
- **Structured summaries** — Summary paragraph, bullet-point key points, and non-obvious insights
- **4 summary styles** — Standard, Brief (3 bullets), Detailed, or ELI5
- **Meta stats** — Estimated reading time, word count, and sentiment
- **Keyword highlighting** — Highlights key phrases from the summary directly on the page
- **Smart caching** — Summaries are cached per URL for 30 minutes to avoid duplicate API calls
- **Copy to clipboard** — Export the full summary as formatted text
- **Secure key storage** — API key is stored in `chrome.storage.sync`, never in source code

---

## 🚀 Installation (Local)

This extension is not on the Chrome Web Store. Follow these steps to install it locally:

### Prerequisites
- Google Chrome (or any Chromium-based browser)
- An [Anthropic API key](https://console.anthropic.com/settings/keys)

### Steps

1. **Clone or download this repository**
   ```bash
   git clone https://github.com/your-username/distill-extension.git
   cd distill-extension
   ```

2. **Open Chrome Extensions**
   - Navigate to `chrome://extensions/` in your browser
   - Or go to Menu → More Tools → Extensions

3. **Enable Developer Mode**
   - Toggle the **Developer mode** switch in the top-right corner

4. **Load the extension**
   - Click **Load unpacked**
   - Select the `distill-extension` folder (the one containing `manifest.json`)

5. **Pin the extension** *(optional but recommended)*
   - Click the puzzle-piece icon in Chrome's toolbar
   - Click the pin icon next to "Distill"

6. **Add your API key**
   - Click the Distill icon in the toolbar
   - Click the ⚙ settings button
   - Enter your Anthropic API key (starts with `sk-ant-...`)
   - Click **Save Settings**

You're ready! Navigate to any article or webpage and click the Distill icon.

---

## 🏗 Architecture

```
distill-extension/
├── manifest.json          # Extension config (Manifest V3)
├── background.js          # Service worker — AI API calls & caching
├── content.js             # Content script — page extraction & highlighting
├── popup.html             # Extension popup UI
├── popup.css              # Popup styles
├── popup.js               # Popup controller
├── settings.html          # Options page
├── settings.css           # Options page styles
├── settings.js            # Settings load/save logic
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

### Component responsibilities

| File | Role |
|---|---|
| `manifest.json` | Declares permissions, scripts, popup, and options page |
| `background.js` | Service worker that owns ALL API communication and caching |
| `content.js` | Injected into every page; extracts text and manages highlights |
| `popup.js` | Orchestrates the UI state machine and coordinates messages |
| `settings.js` | Reads and writes user settings via `chrome.runtime.sendMessage` |

### Message passing flow

```
popup.js
  │
  ├─► [EXTRACT_CONTENT] ──────────► content.js (extracts readable text)
  │                                       │
  │◄──────────────────────────────── {text, wordCount, url}
  │
  ├─► [SUMMARIZE] ────────────────► background.js
  │                                       │
  │                                    Checks chrome.storage.local (cache)
  │                                       │
  │                                    Fetches chrome.storage.sync (API key)
  │                                       │
  │                                    POST https://api.anthropic.com/v1/messages
  │                                       │
  │◄──────────────────────────────── {summary, bullets, insights, ...}
  │
  └─► [HIGHLIGHT_KEYWORDS] ───────► content.js (wraps keywords in <mark>)
```

---

## 🤖 AI Integration

Distill uses the **Anthropic Claude API** (`claude-sonnet-4-20250514` by default).

### How it works

1. The content script extracts the main article text using semantic selectors and a text-density heuristic
2. The popup sends the extracted text to the **background service worker** via `chrome.runtime.sendMessage`
3. The background worker fetches the user's API key from `chrome.storage.sync` and makes a `POST` to `https://api.anthropic.com/v1/messages`
4. Claude returns a structured JSON object with `summary`, `bullets`, `insights`, `readingTime`, `wordCount`, `sentiment`, and `category`
5. The response is cached in `chrome.storage.local` (keyed by URL, TTL 30 minutes) and rendered in the popup

### Prompt design

The prompt instructs Claude to respond **only with valid JSON** (no markdown fences), which is then parsed with `JSON.parse()` after stripping any accidental backticks. A fallback renderer handles malformed responses gracefully.

### Model selection

Users can switch between:
- **Claude Sonnet 4** — Default; best quality/speed balance
- **Claude Haiku 4.5** — Faster and cheaper for simple pages

---

## 🔒 Security Decisions

| Decision | Rationale |
|---|---|
| API key in `chrome.storage.sync` | Never in source code; synced across the user's Chrome profile securely |
| All API calls in `background.js` | The service worker is isolated from page context; content scripts cannot intercept it |
| Content sanitization | All strings from the AI response are HTML-escaped before DOM insertion to prevent XSS |
| No `eval()` or `innerHTML` with user data | All dynamic content uses `.textContent` or safe DOM construction |
| Minimal permissions | Only `activeTab`, `storage`, and `scripting` — no broad host permissions needed |
| `host_permissions` scoped to Anthropic | Only `https://api.anthropic.com/*` is declared; no blanket `<all_urls>` fetch access |

---

## ⚖️ Trade-offs

### Content extraction
The readability heuristic (text-density scoring across `<p>` tags) works well on article pages but may miss content on single-page apps that render text outside `<p>` tags. A full Readability.js integration would improve accuracy but adds ~40KB to the bundle.

### API calls
Calls are made from the background service worker (not a proxy server), which means the API key travels over HTTPS but is stored on the client. For a production extension, a backend proxy would add an extra layer of security.

### Caching
Summaries are cached by exact URL. Query parameters and hash fragments are part of the key, which may cause cache misses on paginated articles. The 30-minute TTL is a balance between freshness and cost.

### Summary style switching
Changing the style pill after a result is loaded requires a re-summarize (re-run), since cached results are style-agnostic. A future improvement would cache one result per style per URL.

---

## 🎥 Demo

> Record a 2–5 minute walkthrough showing:
> 1. Loading the extension from `chrome://extensions`
> 2. Adding an API key in settings
> 3. Summarizing an article page
> 4. Switching summary styles
> 5. Using the highlight feature
> 6. Copying the summary

---

## 📝 License

MIT

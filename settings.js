async function loadSettings() {
  const resp = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
  if (!resp.success) return;
  const { apiKey, model, summaryStyle } = resp.data;
  if (apiKey) document.getElementById("apiKey").value = apiKey;
  if (model) document.getElementById("model").value = model;
  if (summaryStyle) {
    const radio = document.querySelector(`input[name="summaryStyle"][value="${summaryStyle}"]`);
    if (radio) radio.checked = true;
  }
}

document.getElementById("toggleKey").addEventListener("click", () => {
  const input = document.getElementById("apiKey");
  input.type = input.type === "password" ? "text" : "password";
});

document.getElementById("saveBtn").addEventListener("click", async () => {
  const apiKey = document.getElementById("apiKey").value.trim();
  const model = document.getElementById("model").value;
  const summaryStyle = document.querySelector('input[name="summaryStyle"]:checked')?.value || "standard";
  const statusEl = document.getElementById("saveStatus");

  if (apiKey && !apiKey.startsWith("gsk_")) {
    statusEl.textContent = "⚠ Key format looks wrong. Should start with gsk_";
    statusEl.className = "save-status error";
    return;
  }

  const resp = await chrome.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    payload: { apiKey, model, summaryStyle }
  });

  if (resp.success) {
    statusEl.textContent = "✓ Saved";
    statusEl.className = "save-status success";
    setTimeout(() => { statusEl.textContent = ""; statusEl.className = "save-status"; }, 2500);
  } else {
    statusEl.textContent = "✗ Save failed";
    statusEl.className = "save-status error";
  }
});

loadSettings();

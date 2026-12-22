const API_BASE = window.__TRINETRA_API__ || window.location.origin;

async function requestJSON(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    throw new Error(`Backend unreachable: ${error.message || 'check your connection.'}`);
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`);
  return body;
}

function setFormLoading(form, loading, loadingText) {
  const button = form.querySelector('button[type="submit"]');
  if (!button) return;
  button.dataset.idleText ||= button.textContent;
  button.disabled = loading;
  button.textContent = loading ? loadingText : button.dataset.idleText;
  form.setAttribute('aria-busy', String(loading));
}

function showInlineError(element, error) {
  const message = document.createElement('p');
  message.className = 'error-message';
  message.textContent = error.message || 'The request could not be completed.';
  element.replaceChildren(message);
  element.setAttribute('role', 'alert');
}

function renderDetectionResult(element, result, filename = '') {
  const risk = ['low', 'medium', 'high'].includes(result.risk) ? result.risk : 'unknown';
  const signals = (result.signals || []).map(signal => {
    const weight = Number(signal.weight);
    const formattedWeight = Number.isFinite(weight) ? `${weight >= 0 ? '+' : ''}${weight}` : '';
    return `<li><strong>${escapeHTML(signal.label)}:</strong> ${formattedWeight}</li>`;
  }).join('');
  const recommendations = (result.recommendations || [])
    .map(item => `<li>${escapeHTML(item)}</li>`).join('');

  element.removeAttribute('role');
  element.innerHTML = `
    ${filename ? `<p><strong>File:</strong> ${escapeHTML(filename)}</p>` : ''}
    <p class="result-summary"><strong>Risk score</strong> ${Number(result.score).toFixed(2)}
      <span class="risk-badge risk-${risk}">${escapeHTML(risk.toUpperCase())} RISK</span></p>
    <h4>Signals</h4>
    <ul>${signals || '<li>No risk signals identified.</li>'}</ul>
    <h4>Recommended next steps</h4>
    <ul>${recommendations || '<li>Cross-check the claim with reliable sources.</li>'}</ul>
  `;
}

function renderForensicResult(element, result) {
  const score = Math.max(0, Math.min(100, Number(result.riskScore) || 0));
  const verdictLabels = {
    likely_authentic: 'Likely authentic',
    needs_review: 'Needs review',
    likely_manipulated_or_ai: 'Likely manipulated or AI-generated'
  };
  const verdictLabel = verdictLabels[result.verdict] || 'Needs review';
  const scoreText = document.createElement('div');
  scoreText.className = 'forensic-summary';
  scoreText.innerHTML = `
    <div class="risk-gauge" role="progressbar" aria-label="Image risk score" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${score}">
      <span class="risk-gauge-fill" style="width: ${score}%"></span>
    </div>
    <div class="risk-score-line"><strong>${score}/100</strong>
      <span class="risk-badge verdict-${escapeHTML(result.verdict)}">${escapeHTML(verdictLabel)}</span></div>
    <p>Confidence: ${Math.round((Number(result.confidence) || 0) * 100)}% · Mode: ${escapeHTML(result.mode || 'local_forensics')}</p>
    <p>SHA-256: <code>${escapeHTML(result.sha256 || '')}</code>${result.duplicate ? ' · Seen before' : ''}</p>
  `;

  const table = document.createElement('table');
  table.className = 'signal-table';
  table.innerHTML = '<caption>Forensic signal breakdown</caption><thead><tr><th scope="col">Signal</th><th scope="col">Measured value</th><th scope="col">Impact</th><th scope="col">Explanation</th></tr></thead>';
  const body = document.createElement('tbody');
  for (const signal of result.signals || []) {
    const row = document.createElement('tr');
    const cells = [signal.name, signal.value, `${signal.weight > 0 ? '+' : ''}${signal.weight}`, signal.detail];
    for (const value of cells) {
      const cell = document.createElement('td');
      cell.textContent = value ?? '';
      row.append(cell);
    }
    body.append(row);
  }
  table.append(body);
  element.removeAttribute('role');
  element.replaceChildren(scoreText, table);
}

function updateAnalysisProgress(stage) {
  const item = document.querySelector(`#analysis-progress [data-stage="${stage.id}"]`);
  if (!item) return;
  item.classList.add(stage.status === 'skipped' ? 'stage-skipped' : 'stage-complete');
  item.querySelector('output').textContent = stage.status === 'skipped' ? 'Skipped' : `${stage.latencyMs} ms`;
}

async function submitStreamingAnalysis(formData) {
  const response = await fetch(`${API_BASE}/api/detect/media/stream`, { method: 'POST', body: formData });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Request failed (${response.status}).`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let completed;
  while (true) {
    const { value, done } = await reader.read();
    pending += decoder.decode(value || new Uint8Array(), { stream: !done });
    const messages = pending.split('\n\n');
    pending = messages.pop();
    for (const message of messages) {
      const event = message.match(/^event:\s*(.+)$/m)?.[1];
      const data = message.match(/^data:\s*(.+)$/m)?.[1];
      if (!event || !data) continue;
      const payload = JSON.parse(data);
      if (event === 'progress') updateAnalysisProgress(payload);
      if (event === 'complete') completed = payload;
      if (event === 'error') throw new Error(payload.error || 'Analysis failed.');
    }
    if (done) break;
  }
  if (!completed) throw new Error('Analysis stream ended before a result was received.');
  return completed;
}

// If site is served from GitHub Pages and API isn't configured, show a helpful notice
function showBackendNotice() {
  const noticeId = 'backend-notice';
  if (document.getElementById(noticeId)) return;
  const n = document.createElement('div');
  n.id = noticeId;
  n.style.background = '#ffefc2';n.style.color = '#2b2b2b';n.style.padding = '8px 12px';n.style.textAlign = 'center';n.style.fontSize = '13px';
  n.innerHTML = 'Backend API not configured — detection and reporting features require the server.\n' +
    'Run the backend locally or deploy it and set <code>window.__TRINETRA_API__</code> in index.html.';
  document.body.insertBefore(n, document.body.firstChild);
}

if (location.hostname.endsWith('.github.io') && !window.__TRINETRA_API__) {
  // show notice on static site to avoid confusing "Network error" messages
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showBackendNotice);
  else showBackendNotice();
}

// Health banner for runtime diagnostics
function setBackendBanner(text, ok = true) {
  const id = 'backend-status';
  let b = document.getElementById(id);
  if (!b) {
    b = document.createElement('div');
    b.id = id;
    b.style.position = 'fixed';
    b.style.right = '12px';
    b.style.bottom = '12px';
    b.style.padding = '8px 10px';
    b.style.borderRadius = '6px';
    b.style.fontSize = '12px';
    b.style.boxShadow = '0 2px 8px rgba(0,0,0,0.12)';
    document.body.appendChild(b);
  }
  b.textContent = text;
  b.style.background = ok ? '#e6ffed' : '#ffecec';
  b.style.color = ok ? '#0b6623' : '#8a1f11';
}

async function checkBackend() {
  try {
    const j = await requestJSON(`${API_BASE}/api/health`, { cache: 'no-store' });
    setBackendBanner('Backend OK: ' + (j.status || 'unknown'), true);
    return true;
  } catch (err) {
    setBackendBanner(err.message, false);
    return false;
  }
}

const statCheckedEl = document.getElementById('stat-checked');
const statReportsEl = document.getElementById('stat-reports');

let assessedCount = 0;

async function updateStats() {
  statCheckedEl.textContent = assessedCount;
  const r = await requestJSON(`${API_BASE}/api/report`).catch(() => ({ count: 0 }));
  statReportsEl.textContent = r.count || 0;
}
updateStats();

// Run a backend health check on load to surface connectivity issues
checkBackend();

// Detect text/link
const detectForm = document.getElementById('detect-form');
const detectResult = document.getElementById('detect-result');
detectForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(detectForm).entries());
  detectResult.replaceChildren();
  setFormLoading(detectForm, true, 'Assessing...');
  try {
    const result = await requestJSON(`${API_BASE}/api/detect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: data.text, url: data.url })
    });
    assessedCount++;
    updateStats();
    renderDetectionResult(detectResult, result);
  } catch (error) {
    showInlineError(detectResult, error);
  } finally {
    setFormLoading(detectForm, false);
  }
});

// Detect media upload
const mediaForm = document.getElementById('media-form');
const mediaResult = document.getElementById('media-result');
const mediaInput = document.getElementById('media-file');
const dropZone = document.getElementById('media-drop-zone');
const preview = document.getElementById('media-preview');
const previewImage = document.getElementById('media-preview-image');
const fileDetails = document.getElementById('media-file-details');
const progressItems = [...document.querySelectorAll('#analysis-progress [data-stage]')];
let previewURL;

function showSelectedImage(file) {
  if (previewURL) URL.revokeObjectURL(previewURL);
  mediaResult.replaceChildren();
  progressItems.forEach(item => {
    item.classList.remove('stage-complete', 'stage-skipped');
    item.querySelector('output').textContent = '';
  });
  if (!file) {
    preview.hidden = true;
    return;
  }
  previewURL = URL.createObjectURL(file);
  previewImage.src = previewURL;
  fileDetails.textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MB · ${file.type || 'unknown type'}`;
  preview.hidden = false;
}

mediaInput.addEventListener('change', () => showSelectedImage(mediaInput.files[0]));
dropZone.addEventListener('dragover', event => {
  event.preventDefault();
  dropZone.classList.add('drop-active');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drop-active'));
dropZone.addEventListener('drop', event => {
  event.preventDefault();
  dropZone.classList.remove('drop-active');
  const file = event.dataTransfer.files[0];
  if (file) {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    mediaInput.files = transfer.files;
    showSelectedImage(file);
  }
});

mediaForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(mediaForm);
  mediaResult.replaceChildren();
  progressItems.forEach(item => {
    item.classList.remove('stage-complete', 'stage-skipped');
    item.querySelector('output').textContent = 'Waiting';
  });
  setFormLoading(mediaForm, true, 'Analyzing...');
  try {
    const result = await submitStreamingAnalysis(fd);
    assessedCount++;
    updateStats();
    renderForensicResult(mediaResult, result);
  } catch (error) {
    showInlineError(mediaResult, error);
  } finally {
    setFormLoading(mediaForm, false);
  }
});

// Report form
const reportForm = document.getElementById('report-form');
const reportResult = document.getElementById('report-result');
reportForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(reportForm).entries());
  reportResult.replaceChildren();
  setFormLoading(reportForm, true, 'Submitting...');
  try {
    const result = await requestJSON(`${API_BASE}/api/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    reportResult.textContent = `Report submitted. ID: ${result.id}`;
    reportForm.reset();
    renderReports();
  } catch (error) {
    showInlineError(reportResult, error);
  } finally {
    setFormLoading(reportForm, false);
  }
});

// Render reports
async function renderReports() {
  const list = document.getElementById('reports-list');
  list.innerHTML = 'Loading...';
  const res = await requestJSON(`${API_BASE}/api/report`).catch(() => ({ count: 0, reports: [] }));
  if (!res.reports?.length) {
    list.innerHTML = '<div class="item">No reports yet.</div>';
    return;
  }
  list.innerHTML = res.reports.slice(-10).reverse().map(r => `
    <div class="item">
      <div><strong>ID:</strong> ${escapeHTML(r.id)} — <strong>Status:</strong> ${escapeHTML(r.status)}</div>
      ${safeHttpURL(r.url) ? `<div><strong>URL:</strong> <a href="${escapeHTML(safeHttpURL(r.url))}" target="_blank" rel="noopener noreferrer">${escapeHTML(r.url)}</a></div>` : ''}
      ${r.text ? `<div><strong>Text:</strong> ${escapeHTML(r.text).slice(0, 240)}${r.text.length > 240 ? '…' : ''}</div>` : ''}
      ${r.notes ? `<div><strong>Notes:</strong> ${escapeHTML(r.notes).slice(0, 240)}${r.notes.length > 240 ? '…' : ''}</div>` : ''}
      <div style="color: var(--muted); font-size: 12px">Submitted: ${new Date(r.createdAt).toLocaleString()}</div>
    </div>
  `).join('');
}

// Resources
async function renderResources() {
  const grid = document.getElementById('resources-grid');
  grid.innerHTML = 'Loading...';
  const res = await requestJSON(`${API_BASE}/api/resources`).catch(() => ({ resources: { guides: [], tools: [] } }));
  const { guides = [], tools = [] } = res.resources || {};

  const guideCards = guides.map(g => `
    <div class="resource-card">
      <h4>${escapeHTML(g.title)}</h4>
      <p>${escapeHTML(g.summary)}</p>
      ${g.link && g.link !== '#' ? `<a href="${g.link}" target="_blank" rel="noopener">Read more</a>` : ''}
    </div>
  `).join('');

  const toolCards = tools.map(t => `
    <div class="resource-card">
      <h4>${escapeHTML(t.name)}</h4>
      <a href="${t.link}" target="_blank" rel="noopener">${t.link}</a>
    </div>
  `).join('');

  grid.innerHTML = `
    <div class="resource-card" style="grid-column: 1 / -1">
      <h4>How to use Trinetra effectively</h4>
      <p>Assess claims, check sources, and report suspicious items. Use the tools below to verify before you share.</p>
    </div>
    ${guideCards}
    ${toolCards}
  `;
}

function escapeHTML(s = '') {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

function safeHttpURL(value = '') {
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

renderReports();
renderResources();
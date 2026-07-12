const DEFAULT_TOPICS = [
  { name: '對台軍演', query: '台灣 軍演' },
  { name: '東部戰區', query: '東部戰區 台灣' },
  { name: '台獨論述', query: '台獨' },
  { name: '國台辦發言', query: '國台辦 台灣' },
  { name: '兩岸統一', query: '兩岸 統一' },
  { name: '經貿與制裁', query: '台灣 經貿 制裁' },
];

const DEFAULT_WEIBO_SOURCES = [
  {
    name: '東部戰區微博',
    category: '官方社群',
    status: 'manual',
    count: 0,
    provider: '微博官方帳號',
    officialUrl: 'https://weibo.com/u/7483054836',
    verifiedIdentity: '中國人民解放軍東部戰區官方微博',
    message: '官方帳號已納入；免費版提供原站直達，自動匯入需微博官方 API 的非本人資料權限',
  },
  {
    name: '中國軍號微博',
    category: '官方社群',
    status: 'manual',
    count: 0,
    provider: '微博官方帳號',
    officialUrl: 'https://weibo.com/u/7739029497',
    verifiedIdentity: '中國人民解放軍新聞傳播中心官方微博',
    message: '官方帳號已納入；免費版提供原站直達，自動匯入需微博官方 API 的非本人資料權限',
  },
];

const STORAGE = {
  settings: 'straitRadarSettingsV1',
  topics: 'straitRadarTopicsV1',
  saved: 'straitRadarSavedV1',
};

const TOPIC_RULES = [
  { name: '軍演與戰備', pattern: /军演|演习|战备|战训|联合利剑|围台|封控|巡航/i },
  { name: '東部戰區與解放軍', pattern: /东部战区|解放军|中国军号|海军|空军|火箭军/i },
  { name: '台獨與統一論述', pattern: /台独|统一|一国两制|反分裂|一个中国/i },
  { name: '外交與外部勢力', pattern: /美国|日本|外交部|外部势力|国际社会|军售/i },
  { name: '兩岸交流與經貿', pattern: /两岸|交流|经贸|台商|融合发展|惠台/i },
  { name: '海警與執法', pattern: /海警|执法|金门|巡查|海峡/i },
];

const parseStored = (key, fallback) => {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value ?? fallback;
  } catch {
    return fallback;
  }
};

const settings = parseStored(STORAGE.settings, {});
let pageSize = [5, 10, 20].includes(Number(settings.pageSize)) ? Number(settings.pageSize) : 10;
let articles = [];
let coverage = DEFAULT_WEIBO_SOURCES.map(source => ({ ...source }));
let visible = pageSize;
let sourceFilter = '';
let typeFilter = '';
let topicRanking = [];
let isSearching = false;
let lastQuery = '';
let lastFocused = null;
let dateTimer = null;

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const list = $('#articleList');
const statusBox = $('#status');
const isFileMode = location.protocol === 'file:';
const esc = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[character]));
const localISO = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const ymd = value => {
  const raw = String(value || '').replace(/[^0-9]/g, '');
  return raw.length >= 8 ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : '';
};
const safeUrl = value => {
  try {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const url = new URL(raw, location.origin);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
};

function fmtDate(value) {
  if (!value) return '時間未註明';
  const raw = String(value).replace(/[^0-9]/g, '');
  if (raw.length < 8) return value;
  const date = new Date(`${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T${raw.slice(8, 10) || '00'}:${raw.slice(10, 12) || '00'}:00Z`);
  const hours = Math.floor(Math.max(0, Date.now() - date.getTime()) / 36e5);
  if (hours < 1) return '剛剛';
  if (hours < 24) return `${hours} 小時前`;
  if (hours < 24 * 14) return `${Math.floor(hours / 24)} 天前`;
  return `${raw.slice(0, 4)}/${raw.slice(4, 6)}/${raw.slice(6, 8)}`;
}

const today = new Date();
const defaultDays = [7, 30, 90].includes(Number(settings.days)) ? Number(settings.days) : 30;
const firstDay = new Date(today);
firstDay.setDate(today.getDate() - (defaultDays - 1));
$('#dateTo').value = localISO(today);
$('#dateFrom').value = localISO(firstDay);

function filteredArticles() {
  return articles
    .filter(article => !sourceFilter || article.domain === sourceFilter)
    .filter(article => !typeFilter || article.sourceType === typeFilter)
    .sort((a, b) => String(b.seen).localeCompare(String(a.seen)) || a.title.localeCompare(b.title, 'zh-Hant'));
}

function renderVolume(data) {
  const from = $('#dateFrom').value;
  const to = $('#dateTo').value;
  const days = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  const last = new Date(`${to}T00:00:00Z`);
  while (cursor <= last && days.length < 93) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  const counts = Object.fromEntries(days.map(day => [day, 0]));
  data.forEach(article => {
    const day = article.publicationDay || ymd(article.seen);
    if (day in counts) counts[day] += 1;
  });
  const values = days.map(day => counts[day]);
  const peak = Math.max(0, ...values);
  $('#peakValue').textContent = peak;
  $('#volumeChart').innerHTML = days.map((day, index) => {
    const height = peak ? Math.max(4, values[index] / peak * 76) : 4;
    return `<div class="bar-day"><i class="${values[index] ? '' : 'zero-bar'}" style="--h:${height}%"><b>${values[index]}</b></i><span>${day.slice(5).replace('-', '/')}</span></div>`;
  }).join('');
  $('#rangeCaption').textContent = `${days.length} 天搜尋區間`;

  const middle = Math.ceil(values.length / 2);
  const oldValues = values.slice(0, middle);
  const recentValues = values.slice(middle);
  const oldAverage = oldValues.length ? oldValues.reduce((sum, value) => sum + value, 0) / oldValues.length : 0;
  const recentAverage = recentValues.length ? recentValues.reduce((sum, value) => sum + value, 0) / recentValues.length : 0;
  const trend = $('#volumeTrend');
  if (!peak) {
    trend.textContent = '—';
    trend.className = 'trend';
  } else if (!oldAverage) {
    trend.textContent = `近期 ${recentValues.reduce((sum, value) => sum + value, 0)} 筆`;
    trend.className = 'trend up';
  } else {
    const delta = Math.round((recentAverage - oldAverage) / oldAverage * 100);
    trend.textContent = `${delta >= 0 ? '↗' : '↘'} ${Math.abs(delta)}%`;
    trend.className = `trend ${delta >= 0 ? 'up' : 'warn'}`;
  }
}

function renderTopicInsights(data) {
  topicRanking = TOPIC_RULES
    .map(rule => ({ name: rule.name, matches: data.filter(article => rule.pattern.test(`${article.title} ${article.excerpt}`)) }))
    .filter(item => item.matches.length)
    .sort((a, b) => b.matches.length - a.matches.length || a.name.localeCompare(b.name, 'zh-Hant'))
    .slice(0, 5);
  const max = topicRanking[0]?.matches.length || 1;
  $('#topicInsights').innerHTML = topicRanking.length
    ? topicRanking.map((item, index) => `<button class="topic topic-button" data-topic-index="${index}" type="button"><div><b>${String(index + 1).padStart(2, '0')}</b><span><strong>${esc(item.name)}</strong><small>${item.matches.length} 筆相關內容 · 點擊查看</small></span></div><em style="--w:${item.matches.length / max * 100}%"></em></button>`).join('')
    : '<p class="modal-note">目前結果尚無可歸類議題。</p>';
  $$('[data-topic-index]').forEach(button => button.addEventListener('click', () => openTopicArticles(Number(button.dataset.topicIndex))));
}

function sourceCounts(data = filteredArticles()) {
  const counts = {};
  data.forEach(article => {
    counts[article.domain] = (counts[article.domain] || 0) + 1;
  });
  return Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hant'));
}

function renderCoverage() {
  const rows = sourceCounts();
  const max = rows[0]?.[1] || 1;
  $('#sourceList').innerHTML = rows.length
    ? rows.slice(0, 5).map(([name, count]) => `<button class="source-row source-row-button" data-quick-source="${esc(name)}" type="button"><span>${esc(name)}</span><div><i style="--w:${count / max * 100}%"></i></div><b>${count}</b></button>`).join('')
    : '<p class="modal-note">本次搜尋沒有命中來源。</p>';
  $$('[data-quick-source]').forEach(button => button.addEventListener('click', () => applySourceFilter(button.dataset.quickSource)));
}

function renderCoverageStatus() {
  const unavailable = coverage.filter(row => row.status === 'unavailable').length;
  const stale = coverage.filter(row => row.status === 'stale').length;
  const manual = coverage.filter(row => row.status === 'manual').length;
  const attention = unavailable + stale;
  $('#healthBadge').textContent = coverage.length
    ? (attention ? `${attention} 項需注意` : (manual ? `${manual} 個微博直達` : '全部正常'))
    : '無狀態';
  $('#healthBadge').className = attention ? 'health-warn' : (manual ? 'health-info' : 'health-ok');
  $('#coverageStatus').innerHTML = coverage.length
    ? coverage.map(row => {
        const url = safeUrl(row.officialUrl);
        const statusText = coverageStatusText(row);
        const dot = row.status === 'ok' ? 'ok' : (row.status === 'manual' ? 'manual' : 'warn');
        return `<div class="health-row"><span class="health-dot ${dot}"></span><div><strong>${esc(row.name)}</strong><small>${esc(statusText)}</small></div>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="開啟${esc(row.name)}官方入口">↗</a>` : ''}</div>`;
      }).join('')
    : '<p class="modal-note">本次沒有資料源狀態。</p>';
}

function coverageStatusText(row) {
  if (row.status === 'ok') return `索引正常，本次 ${Number(row.count) || 0} 筆`;
  if (row.status === 'manual') return '已納入來源 · 官方帳號直達';
  if (row.status === 'stale') return `使用最近快取，本次 ${Number(row.count) || 0} 筆`;
  return row.message || '目前無法索引';
}

function weiboSourceCardsHTML() {
  const rows = coverage.filter(row => row.category === '官方社群');
  return `<div class="weibo-entry-state"><strong>微博已納入來源</strong><span>目前免費版使用官方帳號直達，確保不把論壇、轉載或帳號首頁冒充原貼。請開啟帳號後，以目前關鍵字在微博內查找。</span><div class="weibo-entry-grid">${rows.map(row => {
    const url = safeUrl(row.officialUrl);
    return `<section class="weibo-entry-card"><div><small>✓ 官方微博</small><h3>${esc(row.name.replace(/微博$/, ''))}</h3><p>${esc(row.verifiedIdentity || '')}</p></div><div class="weibo-entry-actions">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">開啟官方微博 ↗</a>` : ''}<button type="button" data-copy-current-query>複製目前關鍵字</button></div></section>`;
  }).join('')}</div></div>`;
}

function updateStats() {
  const data = filteredArticles();
  $('#articleCount').textContent = data.length;
  $('#activeDayCount').textContent = new Set(data.map(article => article.publicationDay || ymd(article.seen)).filter(Boolean)).size;
  $('#sourceCount').textContent = new Set(data.map(article => article.domain).filter(Boolean)).size;
  renderVolume(data);
  renderTopicInsights(data);
  renderCoverage();
  renderCoverageStatus();
}

function render() {
  const data = filteredArticles();
  const savedUrls = new Set(getSaved().map(article => article.url));
  list.innerHTML = data.length
    ? data.slice(0, visible).map(article => {
        const initial = esc((article.domain || '官')[0]);
        const url = safeUrl(article.url);
        const publisherUrl = safeUrl(article.publisherUrl);
        const marked = savedUrls.has(article.url);
        const excerpt = article.excerpt
          ? `<p class="article-excerpt">${esc(article.excerpt)}</p>`
          : `<p class="article-excerpt muted-excerpt">此筆由「${esc(article.domain)}」發布；請開啟來源頁面確認完整內容與上下文。</p>`;
        return `<article class="news-card">
          <div>
            <div class="news-meta"><span class="source-logo">${initial}</span><strong>${esc(article.domain)}</strong><span class="verified-source">✓ 官方來源</span><span>•</span><span>${esc(fmtDate(article.seen))}</span><span class="lang">${esc(article.sourceType)}</span></div>
            <h3>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(article.title)}</a>` : esc(article.title)}</h3>
            ${excerpt}
            <div class="news-foot"><span class="tag">${esc(article.sourceType)}</span><span class="tag">簡體中文</span>${url ? `<a class="original-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">閱讀原始內容 ↗</a>` : ''}${publisherUrl ? `<a class="publisher-link" href="${esc(publisherUrl)}" target="_blank" rel="noopener noreferrer">官方首頁 ↗</a>` : ''}<button class="save ${marked ? 'active' : ''}" data-save-url="${esc(article.url)}" type="button" aria-label="${marked ? '移除' : '加入'}重要標記">${marked ? '★' : '☆'}</button></div>
          </div>
          <div class="thumb fallback-thumb source-${esc(article.sourceType)}">${initial}</div>
        </article>`;
      }).join('')
    : (typeFilter === '官方社群'
      ? weiboSourceCardsHTML()
      : '<div class="empty-state"><strong>目前沒有符合篩選條件的內容</strong><span>可切回「全部」來源，或放寬關鍵字與日期範圍。</span></div>');
  $('#loadMore').hidden = visible >= data.length;
  $$('[data-save-url]').forEach(button => button.addEventListener('click', () => toggleSaved(button.dataset.saveUrl)));
  $$('[data-copy-current-query]').forEach(button => button.addEventListener('click', copyCurrentQuery));
  updateSavedCount();
}

function validateRange(showMessage = true) {
  const from = $('#dateFrom').value;
  const to = $('#dateTo').value;
  if (!from || !to || from > to) {
    if (showMessage) toast('日期範圍不正確：開始日期不可晚於結束日期');
    return false;
  }
  const days = (new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 864e5;
  if (days > 92) {
    if (showMessage) toast('單次搜尋最多支援 93 天');
    return false;
  }
  return true;
}

function setSearchBusy(busy, query = '') {
  isSearching = busy;
  $('#loadingOverlay').hidden = !busy;
  $('#loadingQuery').textContent = query ? `正在搜尋「${query}」…` : '正在比對部會、軍方、官媒與社群索引…';
  $('#searchBtn').disabled = busy;
  $('#dateFrom').disabled = busy;
  $('#dateTo').disabled = busy;
  $$('.topic-chip').forEach(button => { button.disabled = busy; });
}

function resetFilters() {
  sourceFilter = '';
  typeFilter = '';
  $$('.type-chip').forEach(button => button.classList.toggle('active', !button.dataset.type));
}

async function search(query) {
  const normalizedQuery = String(query || '').trim();
  if (!normalizedQuery) {
    toast('請先輸入搜尋關鍵字');
    $('#searchInput').focus();
    return;
  }
  if (isSearching) {
    toast('上一個搜尋仍在進行中，請稍候');
    return;
  }
  if (!validateRange()) return;
  if (isFileMode) {
    toast('離線檔案無法搜尋，請使用部署完成的公開網址');
    return;
  }
  resetFilters();
  visible = pageSize;
  lastQuery = normalizedQuery;
  const from = $('#dateFrom').value;
  const to = $('#dateTo').value;
  $('#resultLabel').textContent = `「${normalizedQuery}」· ${from} 至 ${to} · 全部官方來源`;
  setSearchBusy(true, normalizedQuery);
  try {
    const response = await fetch('/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: normalizedQuery, from, to }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    coverage = Array.isArray(result.coverage) ? result.coverage : [];
    articles = (Array.isArray(result.articles) ? result.articles : []).map(item => ({
      title: String(item.title || '未命名內容'),
      domain: String(item.domain || '官方來源'),
      sourceType: String(item.sourceType || '官方來源'),
      seen: String(item.seendate || ''),
      publicationDay: String(item.publicationDay || ''),
      url: safeUrl(item.url),
      publisherUrl: safeUrl(item.publisherUrl),
      excerpt: String(item.excerpt || ''),
      sourceDomain: String(item.sourceDomain || ''),
    }));
    const updated = result.fetchedAt ? new Date(result.fetchedAt).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }) : '剛剛';
    const unavailable = coverage.filter(row => row.status === 'unavailable').length;
    const stale = coverage.filter(row => row.status === 'stale').length;
    const manual = coverage.filter(row => row.status === 'manual').length;
    const attention = unavailable + stale;
    const cacheNote = result.cache === 'stale' ? '｜使用最近一次可用快取' : '';
    const weiboNote = manual ? `｜${manual} 個微博來源已納入（官方直達）` : '';
    if (articles.length) {
      statusBox.textContent = `搜尋完成：${articles.length} 筆公開內容｜更新：${updated}${attention ? `｜${attention} 個自動索引需注意` : ''}${weiboNote}${cacheNote}`;
    } else {
      statusBox.textContent = `搜尋完成：0 筆公開內容｜更新：${updated}。這是有效的零筆結果；可放寬關鍵字或日期範圍。${attention ? `另有 ${attention} 個自動索引需注意。` : ''}${weiboNote}`;
    }
    statusBox.classList.toggle('status-warning', attention > 0);
  } catch (error) {
    articles = [];
    coverage = DEFAULT_WEIBO_SOURCES.map(source => ({ ...source }));
    statusBox.textContent = `搜尋未完成：${error.message}。請稍後再試。`;
    statusBox.classList.add('status-warning');
  } finally {
    $('#initialState').hidden = true;
    $('#resultsArea').hidden = false;
    statusBox.hidden = false;
    updateStats();
    render();
    setSearchBusy(false);
  }
}

function applyTopic(button) {
  if (isSearching) return;
  $$('.topic-chip').forEach(chip => chip.classList.remove('active'));
  button.classList.add('active');
  $('#searchInput').value = button.dataset.query;
  search(button.dataset.query);
}

function applySourceFilter(name) {
  sourceFilter = name;
  typeFilter = '';
  $$('.type-chip').forEach(button => button.classList.toggle('active', !button.dataset.type));
  visible = pageSize;
  $('#resultLabel').textContent = `目前只看：${name}｜統計已同步套用篩選`;
  closeModal('sourcesModal');
  updateStats();
  render();
}

function getTopics() {
  const value = parseStored(STORAGE.topics, null);
  return Array.isArray(value) ? value.filter(topic => topic && typeof topic.name === 'string' && typeof topic.query === 'string') : DEFAULT_TOPICS.map(topic => ({ ...topic }));
}

function saveTopics(value) {
  localStorage.setItem(STORAGE.topics, JSON.stringify(value));
}

function renderTopics() {
  const topics = getTopics();
  const host = $('#savedTopics');
  const chips = $('#watchlists');
  const manage = $('#manageTopicsBtn');
  $$('.topic-chip').forEach(chip => chip.remove());
  topics.forEach(topic => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip topic-chip';
    chip.dataset.query = topic.query;
    chip.textContent = topic.name;
    chip.addEventListener('click', () => applyTopic(chip));
    chips.insertBefore(chip, manage);
  });
  host.innerHTML = topics.length
    ? topics.map((topic, index) => `<div class="saved-topic"><strong>${esc(topic.name)}</strong><code>${esc(topic.query)}</code><button data-use-topic="${index}" type="button">搜尋</button><button class="edit-topic" data-edit-topic="${index}" type="button">編輯</button><button class="delete-topic" data-delete-topic="${index}" type="button">刪除</button></div>`).join('')
    : '<p class="modal-note">目前沒有監測主題，可新增或還原預設。</p>';
  $$('[data-use-topic]').forEach(button => button.addEventListener('click', () => {
    const topic = getTopics()[Number(button.dataset.useTopic)];
    if (!topic) return;
    $('#searchInput').value = topic.query;
    closeModal('topicsModal');
    search(topic.query);
  }));
  $$('[data-edit-topic]').forEach(button => button.addEventListener('click', () => {
    const index = Number(button.dataset.editTopic);
    const topic = getTopics()[index];
    if (!topic) return;
    $('#topicEditIndex').value = String(index);
    $('#topicName').value = topic.name;
    $('#topicQuery').value = topic.query;
    $('#topicSubmitBtn').textContent = '儲存修改';
    $('#topicName').focus();
  }));
  $$('[data-delete-topic]').forEach(button => button.addEventListener('click', () => {
    const value = getTopics();
    value.splice(Number(button.dataset.deleteTopic), 1);
    saveTopics(value);
    renderTopics();
    toast('已刪除監測主題');
  }));
  $('#topicCount').textContent = topics.length;
}

function getSaved() {
  const value = parseStored(STORAGE.saved, []);
  return Array.isArray(value) ? value.filter(article => article && typeof article.url === 'string') : [];
}

function saveSaved(value) {
  localStorage.setItem(STORAGE.saved, JSON.stringify(value));
}

function updateSavedCount() {
  $('#savedCount').textContent = getSaved().length;
}

function toggleSaved(url) {
  const saved = getSaved();
  const index = saved.findIndex(article => article.url === url);
  if (index >= 0) {
    saved.splice(index, 1);
    toast('已移除重要標記');
  } else {
    const article = articles.find(item => item.url === url);
    if (article) {
      saved.push(article);
      toast('已加入重要標記');
    }
  }
  saveSaved(saved);
  render();
  if (!$('#savedModal').hidden) renderSaved();
}

function renderSaved() {
  const saved = getSaved();
  $('#savedContent').innerHTML = saved.length
    ? saved.map((article, index) => {
        const url = safeUrl(article.url);
        return `<div class="saved-article"><div>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(article.title)}</a>` : `<strong>${esc(article.title)}</strong>`}<small>${esc(article.domain)} · ${esc(fmtDate(article.seen))}</small></div><button data-remove-saved="${index}" type="button">移除</button></div>`;
      }).join('')
    : '<div class="empty-state">尚未標記內容。請點訊息卡片右下角的 ☆。</div>';
  $$('[data-remove-saved]').forEach(button => button.addEventListener('click', () => {
    const value = getSaved();
    value.splice(Number(button.dataset.removeSaved), 1);
    saveSaved(value);
    renderSaved();
    render();
  }));
  updateSavedCount();
}

function openSources(event) {
  if (event) event.preventDefault();
  const counts = Object.fromEntries(sourceCounts(articles));
  const resultSources = [...new Set(articles.map(article => article.domain))];
  const statusRows = coverage.map(row => {
    const url = safeUrl(row.officialUrl);
    const status = coverageStatusText(row);
    const identity = row.verifiedIdentity ? ` · ${row.verifiedIdentity}` : '';
    return `<div class="coverage-detail"><div><strong>${esc(row.name)}</strong><small>${esc(row.category)} · ${esc(status + identity)}</small></div>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${row.status === 'manual' ? '官方微博' : '官方入口'} ↗</a>` : ''}</div>`;
  }).join('');
  const filterRows = resultSources.length
    ? resultSources.sort((a, b) => (counts[b] || 0) - (counts[a] || 0)).map(name => `<div class="coverage-detail"><div><strong>${esc(name)}</strong><small>本次命中 ${counts[name] || 0} 筆</small></div><button data-filter-source="${esc(name)}" type="button">只看此來源</button></div>`).join('')
    : '<div class="empty-state">本次沒有可篩選的命中來源。</div>';
  $('#sourcesContent').innerHTML = `<h3>本次命中來源</h3>${filterRows}<h3>資料源與官方入口</h3>${statusRows || '<p class="modal-note">搜尋後顯示資料源狀態。</p>'}`;
  $$('[data-filter-source]').forEach(button => button.addEventListener('click', () => applySourceFilter(button.dataset.filterSource)));
  openModal('sourcesModal');
}

function openTopicArticles(index) {
  const topic = topicRanking[index];
  if (!topic) return;
  $('#topicArticlesTitle').textContent = `${topic.name}（${topic.matches.length}）`;
  $('#topicArticlesContent').innerHTML = topic.matches.map(article => {
    const url = safeUrl(article.url);
    return `<div class="saved-article"><div>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(article.title)}</a>` : `<strong>${esc(article.title)}</strong>`}<small>${esc(article.domain)} · ${esc(fmtDate(article.seen))}</small></div>${url ? `<a class="original-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">來源 ↗</a>` : ''}</div>`;
  }).join('');
  openModal('topicArticlesModal');
}

function briefHTML() {
  const data = filteredArticles();
  const sourceCount = new Set(data.map(article => article.domain)).size;
  const dayCount = new Set(data.map(article => article.publicationDay || ymd(article.seen)).filter(Boolean)).size;
  const top = data.slice(0, 12);
  return `<p><strong>監測條件：</strong>${esc(lastQuery || $('#searchInput').value)}<br><strong>期間：</strong>${esc($('#dateFrom').value)} 至 ${esc($('#dateTo').value)}${sourceFilter ? `<br><strong>來源篩選：</strong>${esc(sourceFilter)}` : ''}${typeFilter ? `<br><strong>類型篩選：</strong>${esc(typeFilter)}` : ''}</p><div class="brief-summary"><div><strong>${data.length}</strong><span>公開內容</span></div><div><strong>${sourceCount}</strong><span>命中來源</span></div><div><strong>${dayCount}</strong><span>有資料日期</span></div><div><strong>${data.filter(article => safeUrl(article.url)).length}</strong><span>可點來源</span></div></div><p class="brief-disclaimer">本簡報整理來源方公開內容，不代表本站立場；篇數不等同討論度。</p><h3>最新內容</h3>${top.length ? `<ol class="brief-list">${top.map(article => `<li><a href="${esc(safeUrl(article.url))}" target="_blank" rel="noopener noreferrer">${esc(article.title)}</a><br><small>${esc(article.domain)} · ${esc(fmtDate(article.seen))}</small></li>`).join('')}</ol>` : '<div class="empty-state">目前沒有可製作簡報的搜尋結果。</div>'}`;
}

function openBrief(event) {
  if (event) event.preventDefault();
  $('#briefContent').innerHTML = briefHTML();
  openModal('briefModal');
}

function openGuide() {
  const query = $('#searchInput').value;
  $('#workspaceContent').innerHTML = `<div class="workspace-query"><small>目前查詢</small><code>${esc(query)}</code></div><h3>怎麼搜尋</h3><ul><li>可輸入繁體或簡體；系統會把常見繁體詞轉為簡體再查詢。</li><li>空格可組合多個概念，例如 <code>台灣 軍演 海警</code>。</li><li>可使用 <code>AND</code>、<code>OR</code> 與引號，但建議先用簡短關鍵字取得較完整結果。</li><li>不論輸入何種主題，系統都會加上涉台條件，避免混入無關內容。</li></ul><h3>來源規則</h3><p>自動搜尋只接受國台辦、外交部、國防部、中國軍網、新華社、人民網、央視等白名單官方網域。微博已納入東部戰區與中國軍號兩個官方帳號，免費版採官方原站直達；同源內容由國防部、中國軍網與中國軍號官網補足。</p><p>微博官方 API 的免費層只提供本人資料，監測其他帳號需另行授權或付費，因此本站不使用違反平台規則的自動爬蟲。可查看 <a href="https://open.weibo.com/cli/index" target="_blank" rel="noopener noreferrer">微博官方 API 方案 ↗</a>。</p><h3>數字怎麼看</h3><p>「篇數趨勢」是實際搜尋到的每日發布筆數，不包含按讚、留言、轉發，也不代表輿論支持度。</p>`;
  openModal('workspaceModal');
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  lastFocused = document.activeElement;
  modal.hidden = false;
  requestAnimationFrame(() => modal.querySelector('button, input, select, a')?.focus());
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = true;
  if (lastFocused instanceof HTMLElement) lastFocused.focus();
}

function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(node._timer);
  node._timer = setTimeout(() => node.classList.remove('show'), 3200);
}

async function copyCurrentQuery() {
  try {
    await navigator.clipboard.writeText($('#searchInput').value.trim());
    toast('目前關鍵字已複製，可貼到微博帳號內查找');
  } catch {
    toast('瀏覽器未允許複製');
  }
}

$('#searchForm').addEventListener('submit', event => {
  event.preventDefault();
  search($('#searchInput').value);
});
$('#loadMore').addEventListener('click', () => {
  visible += pageSize;
  render();
});

$('#topicForm').addEventListener('submit', event => {
  event.preventDefault();
  const name = $('#topicName').value.trim();
  const query = $('#topicQuery').value.trim();
  const editIndex = $('#topicEditIndex').value;
  if (!name || !query) return;
  const topics = getTopics();
  if (editIndex === '') topics.push({ name, query });
  else topics[Number(editIndex)] = { name, query };
  saveTopics(topics);
  event.currentTarget.reset();
  $('#topicEditIndex').value = '';
  $('#topicSubmitBtn').textContent = '新增主題';
  renderTopics();
  toast(editIndex === '' ? '已新增監測主題' : '已更新監測主題');
});

$('#resetTopicsBtn').addEventListener('click', () => {
  saveTopics(DEFAULT_TOPICS.map(topic => ({ ...topic })));
  $('#topicForm').reset();
  $('#topicEditIndex').value = '';
  $('#topicSubmitBtn').textContent = '新增主題';
  renderTopics();
  toast('已還原預設監測主題');
});

$('#settingsForm').addEventListener('submit', event => {
  event.preventDefault();
  const nextSettings = { days: Number($('#settingDays').value), pageSize: Number($('#settingPageSize').value) };
  localStorage.setItem(STORAGE.settings, JSON.stringify(nextSettings));
  pageSize = nextSettings.pageSize;
  visible = pageSize;
  const from = new Date();
  from.setDate(from.getDate() - (nextSettings.days - 1));
  $('#dateFrom').value = localISO(from);
  $('#dateTo').value = localISO(new Date());
  closeModal('settingsModal');
  toast('設定已儲存並套用');
  if (!$('#resultsArea').hidden && lastQuery) search(lastQuery);
});

$$('.type-chip').forEach(button => button.addEventListener('click', () => {
  if (button.dataset.type === '官方社群' && $('#resultsArea').hidden) {
    openSources();
    return;
  }
  typeFilter = button.dataset.type;
  sourceFilter = '';
  visible = pageSize;
  $$('.type-chip').forEach(chip => chip.classList.toggle('active', chip === button));
  $('#resultLabel').textContent = typeFilter ? `目前只看：${typeFilter}｜統計已同步套用篩選` : `「${lastQuery}」· 全部官方來源`;
  updateStats();
  render();
}));

['dateFrom', 'dateTo'].forEach(id => document.getElementById(id).addEventListener('change', () => {
  if ($('#resultsArea').hidden || !lastQuery || !validateRange(false)) return;
  clearTimeout(dateTimer);
  dateTimer = setTimeout(() => search(lastQuery), 350);
}));

$('#manageTopicsBtn').addEventListener('click', () => { renderTopics(); openModal('topicsModal'); });
$('#topicsNav').addEventListener('click', event => { event.preventDefault(); renderTopics(); openModal('topicsModal'); });
$('#sourceNav').addEventListener('click', openSources);
$('#sourceViewAll').addEventListener('click', openSources);
$('#mobileSourcesBtn').addEventListener('click', openSources);
$('#clearSourceFilter').addEventListener('click', () => {
  resetFilters();
  visible = pageSize;
  closeModal('sourcesModal');
  $('#resultLabel').textContent = `「${lastQuery}」· 全部官方來源`;
  updateStats();
  render();
});
$('#savedNav').addEventListener('click', event => { event.preventDefault(); renderSaved(); openModal('savedModal'); });
$('#mobileSavedBtn').addEventListener('click', () => { renderSaved(); openModal('savedModal'); });
$('#settingsNav').addEventListener('click', event => { event.preventDefault(); openModal('settingsModal'); });
$('#mobileSettingsBtn').addEventListener('click', () => openModal('settingsModal'));
$('#briefBtn').addEventListener('click', openBrief);
$('#dailyBriefNav').addEventListener('click', openBrief);
$('#mobileBriefBtn').addEventListener('click', openBrief);
$('#guideBtn').addEventListener('click', openGuide);
$('#notificationBtn').addEventListener('click', openSources);

$('#copyQueryBtn').addEventListener('click', async () => {
  await copyCurrentQuery();
});
$('#applyDefenseQueryBtn').addEventListener('click', () => {
  const query = '台灣 軍演 東部戰區';
  $('#searchInput').value = query;
  closeModal('workspaceModal');
  search(query);
});
$('#copyBriefBtn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#briefContent').innerText);
    toast('簡報文字已複製');
  } catch {
    toast('瀏覽器未允許複製，請手動選取文字');
  }
});
$('#printBriefBtn').addEventListener('click', () => {
  const popup = window.open('', '_blank');
  if (!popup) {
    toast('瀏覽器阻擋彈出視窗');
    return;
  }
  popup.opener = null;
  popup.document.write(`<html><head><meta charset="utf-8"><title>對台訊息簡報</title><style>body{font-family:Arial,'Noto Sans TC',sans-serif;max-width:860px;margin:40px;line-height:1.65;color:#222}a{color:#71323b}.brief-summary{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.brief-summary div{padding:12px;background:#f5eeee}.brief-summary strong,.brief-summary span{display:block}.brief-disclaimer{padding:10px;background:#fff5dc}</style></head><body><h1>中共對台公開訊息簡報</h1>${briefHTML()}</body></html>`);
  popup.document.close();
  popup.print();
});

$('#homeNav').addEventListener('click', event => {
  event.preventDefault();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  toast('已回到情報總覽');
});
$('#userMenuBtn').addEventListener('click', () => toast('此版本為共用分析介面，不儲存個人帳號資料'));

$$('[data-close]').forEach(button => button.addEventListener('click', () => closeModal(button.dataset.close)));
$$('.modal-backdrop').forEach(backdrop => backdrop.addEventListener('click', event => {
  if (event.target === backdrop) closeModal(backdrop.id);
}));
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const open = $$('.modal-backdrop').find(modal => !modal.hidden);
  if (open) closeModal(open.id);
});

window.addEventListener('storage', event => {
  if (event.key === STORAGE.saved) {
    updateSavedCount();
    render();
    if (!$('#savedModal').hidden) renderSaved();
  }
  if (event.key === STORAGE.topics) renderTopics();
});

$('#settingDays').value = String(defaultDays);
$('#settingPageSize').value = String(pageSize);
renderTopics();
updateSavedCount();
if (isFileMode) toast('離線檔案只能預覽介面；搜尋請使用公開網站');

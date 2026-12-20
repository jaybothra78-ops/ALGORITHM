/**
 * STRATLAB Institutional Trading Platform - Modular Frontend Architecture
 * Namespaces: App.State, App.Utils, App.Screener, App.News, App.Paper, App.Backtester, App.Init
 */

'use strict';

const App = window.App = window.App || {};

// Global Authenticated Fetch Interceptor (Multi-User Data Isolation)
const _originalFetch = window.fetch;
window.fetch = function(url, options) {
  options = options || {};
  const token = localStorage.getItem('stratlab_auth_token');
  if (token) {
    if (options.headers instanceof Headers) {
      if (!options.headers.has('Authorization')) {
        options.headers.set('Authorization', `Bearer ${token}`);
      }
    } else {
      options.headers = options.headers || {};
      if (!options.headers['Authorization'] && !options.headers['authorization']) {
        options.headers['Authorization'] = `Bearer ${token}`;
      }
    }
  }
  return _originalFetch.call(this, url, options);
};

// Global Article Action Handlers
window.selectArticle = function(idx) {
  if (window.App && window.App.News) {
    window.App.News.selectArticle(idx);
  }
};
window.switchTerminalTab = function(tab) {
  if (window.App && window.App.News) {
    window.App.News.switchTerminalTab(tab);
  }
};
window.askTerminalQuestion = function(q) {
  if (window.App && window.App.News) {
    window.App.News.askTerminalQuestion(q);
  }
};
window.submitTerminalChat = function() {
  if (window.App && window.App.News) {
    window.App.News.submitTerminalChat();
  }
};




// =====================================================================
// 1. Central Reactive State Store
// =====================================================================
App.State = {
  activeTab: 'lookback',
  lookbackDays: 1,
  strategyFilter: '',
  indexFilter: '',
  selectedUniverse: '',
  
  // User Authentication State
  currentUser: null, // { id, username, display_name }
  
  // Paper Trading State
  paperInstrument: 'EQUITY', // 'EQUITY' | 'OPTION'
  paperSide: 'BUY',          // 'BUY' | 'SELL'
  paperOptionType: 'CE',     // 'CE' | 'PE'
  paperLotSize: 100,
  paperLots: 1,
  paperExpiry: null,
  paperStrike: null,
  activeNewsTicker: null,
};

// =====================================================================
// 2. Utility Helpers & Formatters
// =====================================================================
App.Utils = {
  money(val) {
    if (val === null || val === undefined || isNaN(val)) return '—';
    const num = Number(val);
    const absFormatted = Math.abs(num).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return num < 0 ? `-₹${absFormatted}` : `₹${absFormatted}`;
  },

  formatPct(val) {
    if (val === null || val === undefined || isNaN(val)) return '0.00%';
    const sign = Number(val) >= 0 ? '+' : '';
    return `${sign}${Number(val).toFixed(2)}%`;
  },

  _MCX_SYMBOLS: new Set([
    'CRUDEOIL', 'CRUDEOILM', 'GOLD', 'GOLDM', 'GOLDTEN',
    'SILVER', 'SILVERM', 'SILVERMIC', 'NATURALGAS', 'NATGASMINI',
    'COPPER', 'ZINC', 'ZINCMINI', 'ALUMINIUM', 'ALUMINI',
    'LEAD', 'LEADMINI', 'NICKEL',
  ]),

  isMcxSymbol(symbol) {
    const raw = String(symbol || '').trim().toUpperCase();
    if (!raw) return false;
    if (raw.startsWith('MCX:')) return true;
    const clean = raw.replace(/1!$/, '').replace(/\s+FUT.*$/, '').trim();
    return this._MCX_SYMBOLS.has(clean);
  },

  tvSymbol(symbol) {
    const raw = String(symbol || '').trim().toUpperCase();
    if (!raw) return '';
    if (this.isMcxSymbol(raw)) {
      const clean = raw.replace(/^MCX:/, '').replace(/1!$/, '').replace(/\s+FUT.*$/, '').trim();
      return `MCX:${clean}1!`;
    }
    return raw.startsWith('BSE:') || raw.startsWith('NSE:') ? raw : `NSE:${raw}`;
  },

  screenerSymbol(symbol) {
    return String(symbol || '').trim().toUpperCase().replace(/^(?:NSE:|BSE:|MCX:)/, '');
  },

  cleanMarketSymbol(symbol) {
    let s = String(symbol || '').trim().toUpperCase();
    if (!s) return '';
    let isBse = s.startsWith('BSE:');
    s = s.replace(/^(?:NSE:|BSE:|MCX:)/, '').trim();
    if (s.endsWith('.BO')) {
      isBse = true;
      s = s.slice(0, -3).trim();
    } else if (s.endsWith('.NS')) {
      s = s.slice(0, -3).trim();
    }
    s = s.replace(/1!$/, '').replace(/\s+FUT.*$/, '').replace(/(?:-EQ|-BE)$/, '').trim();
    return (isBse && s) ? `BSE:${s}` : s;
  },

  escapeHtml(text) {
    if (!text) return '';
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  },

  showStatus(elementId, msg, type = 'success', timeoutMs = 4500) {
    const el = document.querySelector(elementId);
    if (!el) return;
    el.className = `wm-status-box ${type}`;
    el.textContent = msg;
    el.style.display = 'block';
    setTimeout(() => {
      el.style.display = 'none';
    }, timeoutMs);
  },

  debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
      const later = () => {
        clearTimeout(timeout);
        func(...args);
      };
      clearTimeout(timeout);
      timeout = setTimeout(later, wait);
    };
  },

  _lwcLoadPromise: null,
  ensureLightweightCharts() {
    if (typeof window.LightweightCharts !== 'undefined') {
      return Promise.resolve(window.LightweightCharts);
    }
    if (this._lwcLoadPromise) {
      return this._lwcLoadPromise;
    }

    const urls = [
      '/static/vendor/lightweight-charts.standalone.production.js?v=4.1.3',
      'https://cdn.jsdelivr.net/npm/lightweight-charts@4.1.3/dist/lightweight-charts.standalone.production.js',
      'https://cdnjs.cloudflare.com/ajax/libs/lightweight-charts/4.1.3/lightweight-charts.standalone.production.js',
      'https://unpkg.com/lightweight-charts@4.1.3/dist/lightweight-charts.standalone.production.js',
    ];

    const loadScript = (src) => new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      const timer = setTimeout(() => {
        s.remove();
        reject(new Error(`Timed out loading ${src}`));
      }, 6000);
      s.onload = () => {
        clearTimeout(timer);
        if (typeof window.LightweightCharts !== 'undefined') {
          resolve(window.LightweightCharts);
        } else {
          reject(new Error(`LightweightCharts global missing after ${src}`));
        }
      };
      s.onerror = () => {
        clearTimeout(timer);
        s.remove();
        reject(new Error(`Failed to load ${src}`));
      };
      document.head.appendChild(s);
    });

    this._lwcLoadPromise = (async () => {
      for (const url of urls) {
        try {
          return await loadScript(url);
        } catch (err) {
          console.warn('LightweightCharts CDN fallback attempt failed:', err.message);
        }
      }
      this._lwcLoadPromise = null;
      throw new Error('Chart library could not be loaded. Check your internet connection or ad-blocker.');
    })();

    return this._lwcLoadPromise;
  },
};

// =====================================================================
// 3. Tab Navigation & View Router
// =====================================================================
App.Router = {
  _bound: false,
  init() {
    const tabs = {
      'tab-lookback': 'section-lookback',
      'tab-news': 'section-news',
      'tab-paper': 'section-paper',
      'tab-backtest': 'section-backtest',
      'tab-mcx': 'section-mcx',
    };

    Object.entries(tabs).forEach(([tabId, sectionId]) => {
      const btn = document.querySelector(`#${tabId}`);
      if (!btn) return;
      btn.addEventListener('click', () => {
        this.switchTab(tabId.replace('tab-', ''));
      });
    });
    document.querySelectorAll('#mobile-bottom-nav .mobile-nav-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetTab = btn.dataset.tab;
        if (targetTab) this.switchTab(targetTab);
      });
    });
    this._bound = true;

    // Listen for browser forward / back button events
    const normalizeTab = (t) => (t === 'fno' || t === 'fo') ? 'mcx' : t;
    window.addEventListener('hashchange', () => {
      const hash = normalizeTab(window.location.hash.replace('#', '').toLowerCase());
      if (['lookback', 'news', 'paper', 'backtest', 'mcx'].includes(hash)) {
        this.switchTab(hash, false);
      }
    });

    // Restore active tab on page reload from URL hash or localStorage
    const validTabs = ['lookback', 'news', 'paper', 'backtest', 'mcx'];
    const urlHash = normalizeTab(window.location.hash.replace('#', '').toLowerCase());
    let savedTab = null;
    try {
      savedTab = normalizeTab((localStorage.getItem('stratlab_active_tab') || '').toLowerCase());
    } catch (e) {}

    let initialTab = 'lookback';
    if (validTabs.includes(urlHash)) {
      initialTab = urlHash;
    } else if (validTabs.includes(savedTab)) {
      initialTab = savedTab;
    }

    this.switchTab(initialTab, true);
  },

  switchTab(tabName, updateHash = true) {
    if (tabName === 'fno' || tabName === 'fo') tabName = 'mcx';
    if (!['lookback', 'news', 'paper', 'backtest', 'mcx'].includes(tabName)) {
      tabName = 'lookback';
    }
    App.State.activeTab = tabName;
    if (document.body) {
      document.body.setAttribute('data-tab', tabName);
    }
    try {
      localStorage.setItem('stratlab_active_tab', tabName);
    } catch (e) {}

    if (updateHash) {
      if (window.location.hash !== `#${tabName}`) {
        window.history.replaceState(null, '', `#${tabName}`);
      }
    }

    document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('#mobile-bottom-nav .mobile-nav-btn').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.view-section').forEach(s => (s.style.display = 'none'));

    const activeBtn = document.querySelector(`#tab-${tabName}`);
    const activeMobileBtn = document.querySelector(`#mobile-bottom-nav .mobile-nav-btn[data-tab="${tabName}"]`);
    const activeSec = document.querySelector(`#section-${tabName}`);
    if (activeBtn) activeBtn.classList.add('active');
    if (activeMobileBtn) activeMobileBtn.classList.add('active');
    if (activeSec) activeSec.style.display = 'block';
    if (window.innerWidth <= 768) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }

    if (tabName !== 'mcx' && App.MCX && App.MCX.stopPolling) {
      App.MCX.stopPolling();
    }

    if (tabName === 'paper') {
      App.Paper.loadData();
      if (App.Paper._startMtmPolling) App.Paper._startMtmPolling();
    } else {
      if (App.Paper && App.Paper._stopMtmPolling) App.Paper._stopMtmPolling();
      if (tabName === 'backtest') {
        if (App.Backtester) App.Backtester.initOnce();
      } else if (tabName === 'mcx') {
        if (App.MCX) App.MCX.init();
      }
    }
  },
};



// =====================================================================
// 4. Lookback Screener & TradingView Module
// =====================================================================
App.Screener = {
  _currentSort: 'recency',
  _currentQuery: '',

  init() {
    // Lookback Range Pills
    document.querySelectorAll('#lookback-group .pill').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#lookback-group .pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        App.State.lookbackDays = parseInt(btn.dataset.days, 10);
        this.fetchSignals();
      });
    });

    // Strategy Filter Pills
    document.querySelectorAll('#strategy-filter-group .pill').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#strategy-filter-group .pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        App.State.strategyFilter = btn.dataset.filter || '';
        this.updateFilterBadge();
        this.fetchSignals();
      });
    });

    // Universe Dropdown
    const idxSelect = document.querySelector('#lookback-index');
    if (idxSelect) {
      idxSelect.addEventListener('change', () => {
        App.State.indexFilter = idxSelect.value;
        this.updateFilterBadge();
        this.fetchSignals();
      });
    }

    // Sort Dropdown
    const sortSelect = document.querySelector('#lookback-sort');
    if (sortSelect) {
      sortSelect.addEventListener('change', () => {
        this._currentSort = sortSelect.value;
        this.updateFilterBadge();
        this.applySortAndFilter();
      });
    }

    // Collapsible Screener Filter Drawer
    const btnFilters = document.querySelector('#btn-screener-filters');
    if (btnFilters) {
      btnFilters.addEventListener('click', () => this.toggleFilters());
    }
    this.updateFilterBadge();

    // Clickable Interactive Table Headers
    document.querySelectorAll('#section-lookback th.th-sortable').forEach(th => {
      th.addEventListener('click', () => {
        const sortKey = th.dataset.sort;
        if (sortKey === 'symbol') {
          this._currentSort = this._currentSort === 'symbol' ? 'symbol_desc' : 'symbol';
        } else if (sortKey === 'price') {
          this._currentSort = this._currentSort === 'price_desc' ? 'price_asc' : 'price_desc';
        } else if (sortKey === 'rsi') {
          this._currentSort = this._currentSort === 'rsi_asc' ? 'rsi_desc' : 'rsi_asc';
        } else if (sortKey === 'date') {
          this._currentSort = this._currentSort === 'recency' ? 'date_asc' : 'recency';
        }
        if (sortSelect) sortSelect.value = this._currentSort;
        this.applySortAndFilter();
      });
    });

    // Refresh & Rescan Buttons
    const btnRefresh = document.querySelector('#lookback-refresh');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', async () => {
        btnRefresh.disabled = true;
        try {
          await this.fetchSignals(true);
        } finally {
          btnRefresh.disabled = false;
        }
      });
    }

    const btnRescan = document.querySelector('#lookback-rescan');
    if (btnRescan) {
      btnRescan.addEventListener('click', async () => {
        btnRescan.disabled = true;
        btnRescan.innerHTML = '<span>⏳ Scanning…</span>';
        try {
          await fetch('/signals/scan?strategy=ALL&refresh=true', { method: 'POST' });
          await this.fetchSignals(false);
        } finally {
          btnRescan.disabled = false;
          btnRescan.innerHTML = '<span>⚡ Force Scan</span>';
        }
      });
    }

    this.initWatchlistImporter();
  },

  toggleFilters() {
    const drawer = document.querySelector('#screener-filter-drawer');
    const btn = document.querySelector('#btn-screener-filters');
    if (!drawer) return;
    const isHidden = drawer.style.display === 'none' || !drawer.style.display;
    drawer.style.display = isHidden ? 'flex' : 'none';
    if (btn) btn.classList.toggle('active', isHidden);
  },

  updateFilterBadge() {
    const badge = document.querySelector('#screener-filter-badge');
    const btn = document.querySelector('#btn-screener-filters');
    let count = 0;
    if (App.State.strategyFilter) count += 1;
    if (App.State.indexFilter) count += 1;
    if (this._currentSort && this._currentSort !== 'recency') count += 1;
    if (badge) {
      badge.textContent = count > 0 ? String(count) : '';
      badge.style.display = count > 0 ? 'inline-flex' : 'none';
    }
    if (btn) btn.classList.toggle('has-active-filters', count > 0);
  },

  async fetchSignals(forceRefresh = false) {
    const statusEl = document.querySelector('#header-status-badge');
    const ribbonStatusEl = document.querySelector('#status');
    if (statusEl) statusEl.textContent = forceRefresh ? 'Fetching live market data…' : 'Refreshing market signals…';
    if (ribbonStatusEl) ribbonStatusEl.innerHTML = `<span class="live-pulse"></span> ${forceRefresh ? 'Fetching fresh data…' : 'Scanning…'}`;

    const params = new URLSearchParams({
      days: App.State.lookbackDays,
      filter: App.State.strategyFilter,
      index_name: App.State.indexFilter,
    });
    if (forceRefresh) {
      params.set('refresh', 'true');
    }

    try {
      const res = await fetch(`/signals/lookback?${params}&_t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      this._allSignals = data.signals || [];
      this.applySortAndFilter();
      this.updateMetricsRibbon(data);
      const count = data.total_signals ?? this._allSignals.length ?? 0;
      const dateNote = data.latest_market_date ? ` · Data: ${data.latest_market_date}` : '';
      if (statusEl) statusEl.textContent = `Market Ready · ${count} Signals Found${dateNote}`;
      if (ribbonStatusEl) {
        const scanned = data.universe_count || data.total_scanned || data.scanned || '';
        const suffix = scanned ? ` (${scanned} scanned)` : '';
        ribbonStatusEl.innerHTML = `<span class="live-pulse"></span> ${count} signals${suffix}${dateNote}`;
      }
    } catch (err) {
      console.error('Signals fetch error:', err);
      if (statusEl) statusEl.textContent = 'Failed to load signals';
      if (ribbonStatusEl) ribbonStatusEl.innerHTML = '<span class="live-pulse"></span> Error';
    }
  },

  filterTableByQuery(query) {
    this._currentQuery = (query || '').trim().toUpperCase();
    this.applySortAndFilter();
  },

  applySortAndFilter() {
    if (!this._allSignals) return;
    let list = this._allSignals;
    if (this._currentQuery) {
      const q = this._currentQuery;
      list = list.filter(s => {
        const sym = (s.symbol || '').toUpperCase();
        const uni = (s.universe || s.index_membership || '').toUpperCase();
        const strat = (s.strategy || '').toUpperCase();
        return sym.includes(q) || uni.includes(q) || strat.includes(q);
      });
    }
    const sorted = this.sortSignals(list, this._currentSort);
    this.renderTable(sorted);
  },

  sortSignals(signals, sortKey) {
    if (!signals || !signals.length) return [];
    const copy = [...signals];
    switch (sortKey) {
      case 'rsi_asc':
        return copy.sort((a, b) => (a.rsi == null ? 999 : Number(a.rsi)) - (b.rsi == null ? 999 : Number(b.rsi)));
      case 'rsi_desc':
        return copy.sort((a, b) => (b.rsi == null ? -999 : Number(b.rsi)) - (a.rsi == null ? -999 : Number(a.rsi)));
      case 'symbol':
        return copy.sort((a, b) => (a.symbol || '').localeCompare(b.symbol || ''));
      case 'symbol_desc':
        return copy.sort((a, b) => (b.symbol || '').localeCompare(a.symbol || ''));
      case 'price_desc':
        return copy.sort((a, b) => (Number(b.close_price) || 0) - (Number(a.close_price) || 0));
      case 'price_asc':
        return copy.sort((a, b) => (Number(a.close_price) || 0) - (Number(b.close_price) || 0));
      case 'date_asc':
        return copy.sort((a, b) => (a.scan_date || '').localeCompare(b.scan_date || ''));
      case 'recency':
      default:
        return copy.sort((a, b) => (b.scan_date || '').localeCompare(a.scan_date || ''));
    }
  },

  renderTable(signals) {
    const tbody = document.querySelector('#lookback-rows');
    if (!tbody) return;

    // Update table header sorting visual carets
    document.querySelectorAll('#section-lookback th.th-sortable').forEach(th => {
      const key = th.dataset.sort;
      th.classList.remove('sorted-asc', 'sorted-desc');
      const caret = th.querySelector('.sort-caret');
      if (caret) caret.textContent = '↕';

      if ((key === 'symbol' && this._currentSort === 'symbol') ||
          (key === 'price' && this._currentSort === 'price_asc') ||
          (key === 'rsi' && this._currentSort === 'rsi_asc') ||
          (key === 'date' && this._currentSort === 'date_asc')) {
        th.classList.add('sorted-asc');
        if (caret) caret.textContent = '▲';
      } else if ((key === 'symbol' && this._currentSort === 'symbol_desc') ||
                 (key === 'price' && this._currentSort === 'price_desc') ||
                 (key === 'rsi' && this._currentSort === 'rsi_desc') ||
                 (key === 'date' && this._currentSort === 'recency')) {
        th.classList.add('sorted-desc');
        if (caret) caret.textContent = '▼';
      }
    });

    if (!signals.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">No matching signals found for selected filters.</td></tr>`;
      return;
    }

    tbody.innerHTML = signals.map(s => {
      const price = s.close_price != null ? s.close_price : (s.current_price != null ? s.current_price : 0);
      const sigType = (s.signal_type || s.primary_type || 'neutral').toLowerCase();
      const strat = s.strategy || (s.is_knox_divergence ? 'Knoxville' : 'RSI');
      const dateVal = s.scan_date || s.signal_date || 'Today';

      const rsiVal = s.rsi != null ? Number(s.rsi).toFixed(1) : '—';
      const rsiCls = s.rsi != null && s.rsi <= 30 ? 'oversold' : (s.rsi != null && s.rsi >= 70 ? 'overbought' : '');
      const setups = [];
      if (s.is_knox_divergence) setups.push('<span class="badge-knox">⚡ Knoxville</span>');
      if (s.is_touching_200sma) setups.push('<span class="badge-ma200">📈 200 SMA</span>');
      const setupHtml = setups.length ? setups.join(' ') : '<span class="badge-dual-rsi">Dual RSI</span>';

      return `<tr class="screener-row">
        <td class="sc-cell-ticker">
          <div class="ticker-cell-wrapper">
            <a class="ticker-link" target="_blank" rel="noopener noreferrer" href="https://in.tradingview.com/chart/?symbol=${encodeURIComponent(App.Utils.tvSymbol(s.symbol))}">
              ${s.symbol} ↗
            </a>
            <div class="ticker-sub-links">
              <a class="sub-link-screener" target="_blank" rel="noopener noreferrer" href="https://www.screener.in/company/${encodeURIComponent(App.Utils.screenerSymbol(s.symbol))}/consolidated/">
                📊 Screener
              </a>
            </div>
          </div>
        </td>
        <td class="sc-cell-signal"><span class="badge badge-${sigType}">${sigType.toUpperCase()}</span></td>
        <td class="sc-cell-setup"><div class="sc-setup-tags">${setupHtml}</div></td>
        <td class="sc-cell-rsi"><span class="rsi-cell ${rsiCls}"><span class="sc-rsi-prefix">RSI </span>${rsiVal}</span></td>
        <td class="sc-cell-date date-cell">${dateVal}</td>
        <td class="sc-cell-actions">
          <div class="row-action-btns">
            <button type="button" class="btn-table-action btn-table-trade" onclick="App.Paper.prefillOrder('${s.symbol}', ${price}, '${strat}')" title="Place Paper Trade for ${s.symbol}">
              <span class="action-btn-icon">⚡</span> Paper
            </button>
            <button type="button" class="btn-table-action btn-table-news" onclick="App.News.analyzeTicker('${s.symbol}')" title="AI News Breakdown for ${s.symbol}">
              <span class="action-btn-icon">📰</span> News
            </button>
          </div>
        </td>
      </tr>`;
    }).join('');
  },


  updateMetricsRibbon(data) {
    const totalEl = document.querySelector('#metric-total-signals') || document.querySelector('#metric-scanned');
    const flaggedEl = document.querySelector('#metric-flagged');
    const oversoldEl = document.querySelector('#metric-oversold');
    const overboughtEl = document.querySelector('#metric-overbought');
    const knoxEl = document.querySelector('#metric-signals') || document.querySelector('#metric-knoxville');
    const ma200El = document.querySelector('#metric-ma200');

    if (totalEl) totalEl.textContent = data.total_signals != null ? data.total_signals : (data.total_scanned || 0);
    if (flaggedEl) flaggedEl.textContent = data.total_flagged != null ? data.total_flagged : (data.signals ? data.signals.length : 0);
    if (oversoldEl) oversoldEl.textContent = data.oversold_count || 0;
    if (overboughtEl) overboughtEl.textContent = data.overbought_count || 0;
    if (knoxEl) knoxEl.textContent = data.knoxville_count || 0;
    if (ma200El) {
      ma200El.textContent = data.ma200_count != null
        ? data.ma200_count
        : (this._allSignals || []).filter(s => s.is_touching_200sma).length;
    }
  },

  _draftWatchlistSymbols: [],

  switchWatchlistMode(mode) {
    const isCreate = mode !== 'tv';
    const pCreate = document.querySelector('#wl-panel-create');
    const pTv = document.querySelector('#wl-panel-tv');
    const tCreate = document.querySelector('#btn-wl-tab-create');
    const tTv = document.querySelector('#btn-wl-tab-tv');
    if (pCreate) pCreate.style.display = isCreate ? 'flex' : 'none';
    if (pTv) pTv.style.display = isCreate ? 'none' : 'flex';
    if (tCreate) tCreate.classList.toggle('active', isCreate);
    if (tTv) tTv.classList.toggle('active', !isCreate);
  },

  addWatchlistTickersFromInput() {
    const input = document.querySelector('#input-custom-wl-tickers');
    if (!input) return;
    const tokens = input.value
      .split(/[\s,;]+/)
      .map(s => s.trim().toUpperCase().replace(/^(?:NSE:|BSE:)/, ''))
      .filter(Boolean);
    if (!tokens.length) return;
    tokens.forEach(sym => {
      if (!this._draftWatchlistSymbols.includes(sym)) {
        this._draftWatchlistSymbols.push(sym);
      }
    });
    input.value = '';
    this.renderDraftWatchlistChips();
  },

  addWatchlistPreset(symbols) {
    (symbols || []).forEach(sym => {
      const clean = String(sym).trim().toUpperCase();
      if (clean && !this._draftWatchlistSymbols.includes(clean)) {
        this._draftWatchlistSymbols.push(clean);
      }
    });
    this.renderDraftWatchlistChips();
  },

  removeDraftWatchlistSymbol(sym) {
    this._draftWatchlistSymbols = this._draftWatchlistSymbols.filter(s => s !== sym);
    this.renderDraftWatchlistChips();
  },

  renderDraftWatchlistChips() {
    const box = document.querySelector('#custom-wl-chips');
    if (!box) return;
    if (!this._draftWatchlistSymbols.length) {
      box.innerHTML = '<span class="wl-chips-empty">No tickers added yet</span>';
      return;
    }
    box.innerHTML = this._draftWatchlistSymbols.map(sym => `
      <span class="wl-ticker-chip">${sym}<button type="button" onclick="App.Screener.removeDraftWatchlistSymbol('${sym}')" aria-label="Remove ${sym}">&times;</button></span>
    `).join('');
  },

  async saveCustomWatchlist() {
    this.addWatchlistTickersFromInput();
    const nameInput = document.querySelector('#input-custom-wl-name');
    const name = (nameInput ? nameInput.value : '').trim();
    if (!name) {
      App.Utils.showStatus('#modal-status', 'Please enter a watchlist name', 'error');
      return;
    }
    if (!this._draftWatchlistSymbols.length) {
      App.Utils.showStatus('#modal-status', 'Add at least 1 stock ticker', 'error');
      return;
    }

    const btn = document.querySelector('#btn-wl-save-custom');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Saving…';
    }
    try {
      const res = await fetch('/watchlist/custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, symbols: this._draftWatchlistSymbols }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${res.status}`);
      }
      const data = await res.json();
      App.Utils.showStatus('#modal-status', `Saved "${data.name}" (${data.count} stocks)!`, 'success');
      this._draftWatchlistSymbols = [];
      if (nameInput) nameInput.value = '';
      this.renderDraftWatchlistChips();
      this.loadCustomWatchlists();
    } catch (err) {
      App.Utils.showStatus('#modal-status', 'Save failed: ' + err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Save Watchlist';
      }
    }
  },

  initWatchlistImporter() {
    const card = document.querySelector('#card-watchlist-manager');
    const btnOpen = document.querySelector('#btn-import-modal');
    const btnClose = document.querySelector('#btn-close-wm');
    const btnSubmit = document.querySelector('#btn-modal-submit');
    const tickerInput = document.querySelector('#input-custom-wl-tickers');

    if (btnOpen && card) {
      btnOpen.addEventListener('click', () => {
        const isHidden = card.style.display === 'none' || !card.style.display;
        if (isHidden) {
          if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
          const drawer = document.querySelector('#screener-filters-drawer');
          if (drawer) drawer.style.display = 'none';
          const toolbar = document.querySelector('#section-lookback .toolbar-clean');
          if (toolbar) toolbar.classList.remove('filters-open');
        }
        card.style.display = isHidden ? 'flex' : 'none';
      });
    }

    if (card) {
      card.addEventListener('click', (e) => {
        if (e.target === card) card.style.display = 'none';
      });
    }

    if (tickerInput) {
      tickerInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.addWatchlistTickersFromInput();
        }
      });
    }

    if (btnClose && card) {
      btnClose.addEventListener('click', () => { card.style.display = 'none'; });
    }

    if (btnSubmit) {
      btnSubmit.addEventListener('click', async () => {
        const urlInput = document.querySelector('#input-tv-url');
        const nameInput = document.querySelector('#input-tv-name');
        const url = (urlInput ? urlInput.value : '').trim();
        const name = (nameInput ? nameInput.value : '').trim();

        if (!url) {
          App.Utils.showStatus('#modal-status', 'Please enter a valid TradingView watchlist URL', 'error');
          return;
        }

        btnSubmit.disabled = true;
        btnSubmit.innerHTML = '<span>⏳ Importing…</span>';

        try {
          const res = await fetch('/watchlist/import-tradingview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: url, name: name || undefined }),
          });

          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.detail || `HTTP ${res.status}`);
          }

          const resData = await res.json();
          App.Utils.showStatus('#modal-status', `✅ Successfully imported "${resData.watchlist_name}" with ${resData.symbols_count} tickers!`, 'success');
          this.loadCustomWatchlists();
        } catch (err) {
          App.Utils.showStatus('#modal-status', 'Import failed: ' + err.message, 'error');
        } finally {
          btnSubmit.disabled = false;
          btnSubmit.innerHTML = '<span>📥 Import &amp; Sync</span>';
        }
      });
    }

    this.loadCustomWatchlists();
  },

  async loadCustomWatchlists() {
    try {
      const res = await fetch(`/watchlist/custom?_t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      App.State.customWatchlists = data.watchlists || [];
      const tagsContainer = document.querySelector('#custom-lists-tags');
      const lookbackSelect = document.querySelector('#lookback-index');
      const newsUniverseSelect = document.querySelector('#news-universe-filter');

      if (tagsContainer && data.watchlists) {
        if (!data.watchlists.length) {
          tagsContainer.innerHTML = '<span class="empty-custom">None imported yet</span>';
        } else {
          tagsContainer.innerHTML = data.watchlists.map(w => `
            <span class="custom-tag-chip">
              ⭐ ${w.name} (${w.count})
              <button onclick="App.Screener.deleteWatchlist('${w.name}')" title="Remove">&times;</button>
            </span>
          `).join('');
        }
      }

      // Populate both Screener dropdown and News Analyzer universe dropdown
      [lookbackSelect, newsUniverseSelect].forEach(select => {
        if (!select) return;
        // Aggressively remove any old custom options (including any legacy Watchlist or ⭐ options)
        Array.from(select.options).forEach(opt => {
          if (
            opt.dataset.custom === 'true' ||
            (opt.value && opt.value.startsWith('custom:')) ||
            opt.value === 'Watchlist' ||
            opt.value === 'FNO' ||
            (opt.textContent && (opt.textContent.includes('⭐') || opt.textContent.includes('F&O')))
          ) {
            opt.remove();
          }

        });

        (data.watchlists || []).forEach(w => {
          const opt = document.createElement('option');
          opt.value = `custom:${w.name}`;
          opt.textContent = `⭐ ${w.name} (${w.count})`;
          opt.dataset.custom = 'true';
          select.appendChild(opt);
        });
      });

      // If currently selected universe option no longer exists in lookbackSelect, reset to All Universes
      if (lookbackSelect) {
        const hasCurrent = Array.from(lookbackSelect.options).some(o => o.value === lookbackSelect.value);
        if (!hasCurrent || !lookbackSelect.value) {
          lookbackSelect.value = '';
          App.State.indexFilter = '';
        }
      }

      // Also refresh backtester universe select
      if (App.Backtester && typeof App.Backtester.populateUniverseSelect === 'function') {
        App.Backtester.populateUniverseSelect();
      }
    } catch (err) {
      console.debug('Custom watchlists load error:', err);
    }
  },



  async deleteWatchlist(name) {
    if (!confirm(`Delete custom watchlist "${name}"?`)) return;
    try {
      await fetch(`/watchlist/custom/${encodeURIComponent(name)}`, { method: 'DELETE' });
      this.loadCustomWatchlists();
      this.fetchSignals();
    } catch (err) {
      alert('Delete failed: ' + err.message);
    }
  },
};

// =====================================================================
// 5. Institutional Financial AI News & Catalyst Analysis Module
// =====================================================================
App.News = {
  _stepTimers: [],

  init() {
    const btnRun = document.querySelector('#btn-run-news');
    const btnSample = document.querySelector('#btn-trigger-sample-news');
    const stockSelect = document.querySelector('#news-stock-select');
    const customInput = document.querySelector('#news-custom-input');
    const universeFilter = document.querySelector('#news-universe-filter');

    // Stock dropdown sync with input
    if (stockSelect && customInput) {
      stockSelect.addEventListener('change', () => {
        customInput.value = stockSelect.value;
      });
    }

    // Analyze button click
    if (btnRun) {
      btnRun.addEventListener('click', () => {
        const sym = this.getSelectedSymbol();
        if (sym) this.analyzeTicker(sym);
      });
    }

    // Sample button click
    if (btnSample) {
      btnSample.addEventListener('click', () => {
        this.analyzeTicker('TVSMOTOR');
      });
    }

    // Custom input enter key
    if (customInput) {
      customInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
          const sym = customInput.value.trim().toUpperCase();
          if (sym) this.analyzeTicker(sym);
        }
      });
    }

    // Quick Chips click
    document.querySelectorAll('#news-quick-chips .pill').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#news-quick-chips .pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const sym = btn.dataset.sym;
        if (stockSelect) stockSelect.value = sym;
        if (customInput) customInput.value = sym;
        this.analyzeTicker(sym);
      });
    });

    // Universe filter to update stock dropdown
    if (universeFilter) {
      universeFilter.addEventListener('change', () => {
        this.populateStockSelect(universeFilter.value);
      });
    }

    // Enter key support for Terminal Chat
    const chatInput = document.querySelector('#terminal-chat-input');
    if (chatInput) {
      chatInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.submitTerminalChat();
        }
      });
    }
  },




  getSelectedSymbol() {
    const customInput = document.querySelector('#news-custom-input');
    const stockSelect = document.querySelector('#news-stock-select');
    const customVal = customInput ? customInput.value.trim().toUpperCase() : '';
    if (customVal) return customVal;
    return stockSelect ? stockSelect.value : 'TVSMOTOR';
  },

  async populateStockSelect(universe) {
    try {
      const stockSelect = document.querySelector('#news-stock-select');
      const customInput = document.querySelector('#news-custom-input');
      if (!stockSelect) return;

      let symbols = [];

      // 1. Check if custom watchlist selected
      if (universe && universe.startsWith('custom:')) {
        const customName = universe.replace('custom:', '').trim();
        const found = (App.State.customWatchlists || []).find(w => w.name === customName);
        if (found && found.symbols && found.symbols.length) {
          symbols = found.symbols;
        }
      }

      // 2. Otherwise use universe symbols list or fetch from API
      if (!symbols.length) {
        if (App.State.universeSymbols && App.State.universeSymbols.length) {
          if (!universe) {
            symbols = App.State.universeSymbols.map(u => u.symbol);
          } else {
            symbols = App.State.universeSymbols
              .filter(u => (u.membership || []).includes(universe))
              .map(u => u.symbol);
          }
        } else {
          const res = await fetch('/universe/symbols');
          if (res.ok) {
            const allSymbols = await res.json();
            App.State.universeSymbols = allSymbols;
            if (!universe) {
              symbols = allSymbols.map(u => u.symbol);
            } else {
              symbols = allSymbols
                .filter(u => (u.membership || []).includes(universe))
                .map(u => u.symbol);
            }
          }
        }
      }

      // 3. Fallback to common F&O if still empty
      if (!symbols.length) {
        symbols = ['TVSMOTOR', 'RELIANCE', 'TRENT', 'TATAMOTORS', 'HDFCBANK', 'INFY', 'IDFCFIRSTB'];
      }

      stockSelect.innerHTML = symbols.map(s => `<option value="${s}">${s}</option>`).join('');
      if (customInput) customInput.value = symbols[0];
    } catch (err) {
      console.debug('Failed to populate news stocks:', err);
    }
  },


  clearLoadingSteps() {
    this._stepTimers.forEach(t => clearTimeout(t));
    this._stepTimers = [];
    ['#step-1', '#step-2', '#step-3', '#step-4'].forEach(id => {
      const el = document.querySelector(id);
      if (el) el.classList.remove('active', 'completed');
    });
  },

  animateLoadingSteps() {
    this.clearLoadingSteps();
    const steps = ['#step-1', '#step-2', '#step-3', '#step-4'];
    steps.forEach((id, idx) => {
      const timer = setTimeout(() => {
        const el = document.querySelector(id);
        if (el) {
          if (idx > 0) {
            const prev = document.querySelector(steps[idx - 1]);
            if (prev) {
              prev.classList.remove('active');
              prev.classList.add('completed');
            }
          }
          el.classList.add('active');
        }
      }, idx * 600);
      this._stepTimers.push(timer);
    });
  },

  async analyzeTicker(symbol) {
    App.Router.switchTab('news');
    App.State.activeNewsTicker = symbol;

    const customInput = document.querySelector('#news-custom-input');
    const stockSelect = document.querySelector('#news-stock-select');
    if (customInput) customInput.value = symbol;
    if (stockSelect) {
      const exists = Array.from(stockSelect.options).some(opt => opt.value === symbol);
      if (exists) stockSelect.value = symbol;
    }

    // Sync quick chip pills
    document.querySelectorAll('#news-quick-chips .pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.sym === symbol);
    });

    const placeholder = document.querySelector('#news-placeholder');
    const loadingCard = document.querySelector('#news-loading-card');
    const contentCard = document.querySelector('#news-content-card');

    if (placeholder) placeholder.style.display = 'none';
    if (contentCard) contentCard.style.display = 'none';
    if (loadingCard) loadingCard.style.display = 'flex';

    // Start progress animation
    this.animateLoadingSteps();

    try {
      const res = await fetch(`/news/analyze?symbol=${encodeURIComponent(symbol)}`);
      if (!res.ok) throw new Error(`HTTP Error ${res.status}`);
      const data = await res.json();

      this.clearLoadingSteps();
      this.renderReport(data);

      if (loadingCard) loadingCard.style.display = 'none';
      if (contentCard) {
        contentCard.style.display = 'block';
        contentCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    } catch (err) {
      this.clearLoadingSteps();
      if (loadingCard) loadingCard.style.display = 'none';
      if (placeholder) {
        placeholder.style.display = 'block';
        placeholder.innerHTML = `
          <div class="placeholder-icon">⚠️</div>
          <h3>Analysis Failed for ${symbol}</h3>
          <p style="color: #f43f5e;">${err.message || 'Unable to fetch news sentiment.'}</p>
          <button onclick="App.News.analyzeTicker('${symbol}')" class="btn-secondary">Retry Analysis</button>
        `;
      }
    }
  },

  renderReport(data) {
    // Hero Elements
    const tickerEl = document.querySelector('#ai-stock-ticker');
    const companyEl = document.querySelector('#ai-company-name');
    const screenerLink = document.querySelector('#btn-open-screener');
    const tvLink = document.querySelector('#btn-open-tv');
    const execSummary = document.querySelector('#ai-exec-summary');
    const sentimentBadge = document.querySelector('#ai-sentiment-badge');
    const sentimentText = document.querySelector('#ai-sentiment-text');
    const scoreNum = document.querySelector('#ai-score-number');
    const scoreFill = document.querySelector('#ai-score-fill');

    if (tickerEl) tickerEl.textContent = data.symbol;
    if (companyEl) {
      let comp = (data.company_name || '').replace(/\s*\(NSE\)\s*/gi, '').trim();
      if (!comp || comp.toUpperCase() === data.symbol.toUpperCase()) {
        companyEl.textContent = 'NSE';
      } else {
        companyEl.textContent = comp;
      }
    }
    if (screenerLink) screenerLink.href = `https://www.screener.in/company/${encodeURIComponent(App.Utils.screenerSymbol(data.symbol))}/consolidated/`;
    if (tvLink) tvLink.href = `https://in.tradingview.com/chart/?symbol=${encodeURIComponent(App.Utils.tvSymbol(data.symbol))}`;
    if (execSummary) execSummary.textContent = data.executive_summary;

    const sent = (data.sentiment || 'Neutral').toLowerCase();
    if (sentimentBadge) {
      sentimentBadge.className = `sentiment-badge-pill ${sent}`;
      const iconEl = sentimentBadge.querySelector('.sentiment-icon');
      if (iconEl) {
        iconEl.textContent = sent === 'bullish' ? '🟢' : (sent === 'bearish' ? '🔴' : '🟡');
      }
    }
    if (sentimentText) sentimentText.textContent = data.sentiment || 'Neutral';
    if (scoreNum) scoreNum.textContent = `${data.sentiment_score || 50}%`;
    if (scoreFill) scoreFill.style.width = `${data.sentiment_score || 50}%`;

    // Catalysts List
    const catList = document.querySelector('#ai-catalysts-list');
    if (catList) {
      if (data.catalysts && data.catalysts.length) {
        catList.innerHTML = data.catalysts.map(c => `<li>${c}</li>`).join('');
      } else {
        catList.innerHTML = '<li>No prominent positive catalysts identified in current news cycle.</li>';
      }
    }

    // Risks List
    const riskList = document.querySelector('#ai-risks-list');
    if (riskList) {
      if (data.risks && data.risks.length) {
        riskList.innerHTML = data.risks.map(r => `<li>${r}</li>`).join('');
      } else {
        riskList.innerHTML = '<li>No acute headwinds or high-risk regulatory warnings reported.</li>';
      }
    }

    // Technical Correlation
    const tcEl = document.querySelector('#ai-technical-correlation');
    if (tcEl) {
      tcEl.textContent = data.technical_correlation || 'Technical and fundamental signals remain aligned with prevailing market direction.';
    }

    // Headlines Master List & Dedicated AI Terminal
    const articlesList = document.querySelector('#news-articles-list');
    const articlesCount = document.querySelector('#ai-articles-count');
    if (articlesCount) articlesCount.textContent = `${(data.articles || []).length} articles`;

    if (articlesList) {
      App.State.currentArticles = data.articles || [];
      App.News._articleCache = {}; // reset cache for new stock

      if (!data.articles || !data.articles.length) {
        articlesList.innerHTML = '<div class="empty-cell" style="padding: 30px 15px; text-align: center; color: #64748b;">No recent news articles found for this ticker.</div>';
        const emptyState = document.querySelector('#terminal-empty-state');
        const termContent = document.querySelector('#terminal-content');
        if (emptyState) emptyState.style.display = 'flex';
        if (termContent) termContent.style.display = 'none';
      } else {
        articlesList.innerHTML = data.articles.map((a, idx) => `
          <div class="article-list-item" id="art-item-${idx}" onclick="App.News.selectArticle(${idx})">
            <div class="item-meta">
              <span class="item-publisher">${a.publisher || 'Financial Media'}</span>
              <span class="item-date">${a.published_at || 'Recent'}</span>
            </div>
            <h5 class="item-title">${a.title}</h5>
            <div class="item-click-hint">
              <span class="item-ai-tag">⚡ Inspect AI Analysis</span>
              <span>→</span>
            </div>
          </div>
        `).join('');

        // Auto-select the first article without scrolling away from the top summary
        this.selectArticle(0, false);
      }
    }
  },

  _articleCache: {},

  async selectArticle(idx, shouldScroll = true) {
    const articles = App.State.currentArticles || [];
    const article = articles[idx];
    if (!article) return;

    App.State.selectedArticleIndex = idx;

    // Highlight selected item in list
    document.querySelectorAll('.article-list-item').forEach(el => el.classList.remove('selected'));
    const selectedEl = document.querySelector(`#art-item-${idx}`);
    if (selectedEl) selectedEl.classList.add('selected');

    // Show terminal content
    const emptyState = document.querySelector('#terminal-empty-state');
    const termContent = document.querySelector('#terminal-content');
    if (emptyState) emptyState.style.display = 'none';
    if (termContent) termContent.style.display = 'flex';

    if (shouldScroll && window.innerWidth <= 900) {
      const termHost = document.querySelector('#article-ai-terminal');
      if (termHost) termHost.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // Populate header info
    const titleEl = document.querySelector('#terminal-title');
    const pubEl = document.querySelector('#terminal-publisher');
    const dateEl = document.querySelector('#terminal-date');
    const linkEl = document.querySelector('#terminal-source-link');
    const sentEl = document.querySelector('#terminal-sentiment');

    if (titleEl) titleEl.textContent = article.title;
    if (pubEl) pubEl.textContent = article.publisher || 'Financial Media';
    if (dateEl) dateEl.textContent = article.published_at || 'Recent';
    if (linkEl) linkEl.href = article.link || '#';

    // Reset Chat messages thread with welcome msg
    const chatMessages = document.querySelector('#terminal-chat-messages');
    if (chatMessages) {
      chatMessages.innerHTML = `
        <div class="chat-msg ai-msg">
          <div class="msg-avatar">🤖</div>
          <div class="msg-bubble">Ask me anything about <strong>${article.title}</strong>, financial growth impacts, or immediate trading setups!</div>
        </div>
      `;
    }

    // Check cache or fetch
    let data = this._articleCache[article.title];
    if (!data) {
      const summaryText = document.querySelector('#terminal-summary-text');
      const bulletsList = document.querySelector('#terminal-bullets-list');
      if (summaryText) summaryText.innerHTML = `<em>⚡ Synthesizing 100-150 word institutional breakdown...</em>`;
      if (bulletsList) bulletsList.innerHTML = `<li>Loading key catalysts and impact metrics...</li>`;

      try {
        const symbol = App.State.activeNewsTicker || 'TVSMOTOR';
        const res = await fetch('/news/article-chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol: symbol,
            article_title: article.title,
            article_summary: article.summary,
            article_link: article.link,
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.json();
        this._articleCache[article.title] = data;
      } catch (err) {
        if (summaryText) summaryText.innerHTML = `<span style="color: #f43f5e;">⚠️ Failed to load analysis: ${err.message}</span>`;
        return;
      }
    }

    // Populate loaded data
    if (sentEl) {
      const s = (data.sentiment || 'Bullish').toLowerCase();
      sentEl.className = `sentiment-badge-pill ${s}`;
      sentEl.textContent = `${data.sentiment || 'Bullish'} (${data.confidence_score || 80}%)`;
    }

    const summaryText = document.querySelector('#terminal-summary-text');
    if (summaryText) summaryText.textContent = data.short_analysis;

    const bulletsList = document.querySelector('#terminal-bullets-list');
    if (bulletsList) {
      bulletsList.innerHTML = (data.bullet_points || []).map(b => `<li>${b}</li>`).join('');
    }

    // Ensure currently selected tab view is displayed
    const currentTab = App.State.terminalActiveTab || 'summary';
    this.switchTerminalTab(currentTab);
  },

  switchTerminalTab(tabName) {
    App.State.terminalActiveTab = tabName;

    // Update nav pills
    ['summary', 'bullets', 'chat'].forEach(tab => {
      const pill = document.querySelector(`#term-pill-${tab}`);
      const view = document.querySelector(`#term-view-${tab}`);
      if (pill) pill.classList.toggle('active', tab === tabName);
      if (view) view.style.display = tab === tabName ? 'block' : 'none';
    });
  },

  askTerminalQuestion(question) {
    const input = document.querySelector('#terminal-chat-input');
    if (input) input.value = question;
    this.submitTerminalChat();
  },

  async submitTerminalChat() {
    const symbol = App.State.activeNewsTicker || 'TVSMOTOR';
    const idx = App.State.selectedArticleIndex || 0;
    const articles = App.State.currentArticles || [];
    const article = articles[idx] || {
      title: `${symbol} Corporate News & Momentum`,
      summary: `Recent market filings and sentiment developments for ${symbol}.`,
      link: ''
    };

    const input = document.querySelector('#terminal-chat-input');
    const thread = document.querySelector('#terminal-chat-messages');
    const q = input ? input.value.trim() : '';
    if (!q || !thread) return;

    input.value = '';

    thread.innerHTML += `
      <div class="chat-msg user-msg">
        <div class="msg-bubble">${this.escapeHtml(q)}</div>
      </div>
      <div class="chat-msg ai-msg term-typing">
        <div class="msg-avatar">🤖</div>
        <div class="msg-bubble thinking-bubble">
          <div class="thinking-header">
            <span class="pulse-dot"></span>
            <strong>Analyzing &amp; thinking...</strong>
          </div>
          <div class="thinking-subtext">Evaluating news facts, valuation multiples, and risk-reward profile for ${symbol}</div>
        </div>
      </div>
    `;
    thread.scrollTop = thread.scrollHeight;

    try {
      const res = await fetch('/news/article-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: symbol,
          article_title: article.title,
          article_summary: article.summary,
          article_link: article.link,
          user_question: q,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      const typing = thread.querySelector('.term-typing');
      if (typing) typing.remove();

      // Render Thought Process if available
      let thoughtHtml = '';
      const thoughts = Array.isArray(data.thinking) ? data.thinking : [];
      if (thoughts.length) {
        thoughtHtml = `
          <details class="thought-box" open>
            <summary class="thought-summary">
              <span class="thought-icon">💭</span>
              <span>Thought Process (${thoughts.length} steps)</span>
            </summary>
            <ul class="thought-list">
              ${thoughts.map(t => `<li>${this.escapeHtml(t)}</li>`).join('')}
            </ul>
          </details>
        `;
      }

      const answerText = data.answer || data.short_analysis || 'Analysis complete.';
      const formattedAnswer = this.formatMarkdown(answerText);

      thread.innerHTML += `
        <div class="chat-msg ai-msg">
          <div class="msg-avatar">🤖</div>
          <div class="msg-bubble">
            ${thoughtHtml}
            <div class="ai-answer-body">${formattedAnswer}</div>
          </div>
        </div>
      `;
      thread.scrollTop = thread.scrollHeight;
    } catch (err) {
      const typing = thread.querySelector('.term-typing');
      if (typing) typing.remove();
      thread.innerHTML += `
        <div class="chat-msg ai-msg">
          <div class="msg-avatar">⚠️</div>
          <div class="msg-bubble" style="color: #f43f5e;">Error: ${this.escapeHtml(err.message)}</div>
        </div>
      `;
      thread.scrollTop = thread.scrollHeight;
    }
  },

  escapeHtml(text) {
    if (!text) return '';
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  },

  formatMarkdown(md) {
    if (!md) return '';
    let html = md
      .replace(/^### (.*$)/gim, '<h5 class="ai-ans-h5">$1</h5>')
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>')
      .replace(/^[•\-] (.*$)/gim, '<div class="ai-ans-bullet"><span class="bullet-dot">•</span><span>$1</span></div>')
      .replace(/\n\n/g, '<div class="ai-ans-gap"></div>');
    return html;
  },


  copyTerminalSummary() {
    const textEl = document.querySelector('#terminal-summary-text');
    const btn = document.querySelector('#btn-copy-terminal');
    if (!textEl) return;
    const text = textEl.textContent || '';
    navigator.clipboard.writeText(text).then(() => {
      if (btn) {
        const orig = btn.innerHTML;
        btn.innerHTML = '<span>✅ Copied!</span>';
        setTimeout(() => { btn.innerHTML = orig; }, 2000);
      }
    }).catch(err => {
      console.warn('Copy failed:', err);
    });
  },
};



// =====================================================================
// 6. Paper Trading & Institutional Options Derivatives Module
// =====================================================================
App.Paper = {
  _mtmPollInterval: null,
  _isMtmPollingPaused: false,
  _lastPositionsMap: {},

  init() {
    // Live MTM Auto-Refresh Controls
    const btnToggleMtm = document.querySelector('#btn-toggle-mtm-poll');
    if (btnToggleMtm) {
      btnToggleMtm.addEventListener('click', () => this._toggleMtmPolling());
    }

    const btnRefreshPos = document.querySelector('#btn-refresh-positions');
    if (btnRefreshPos) {
      btnRefreshPos.addEventListener('click', () => {
        btnRefreshPos.disabled = true;
        btnRefreshPos.textContent = '⏳';
        this.pollMtmPositions().finally(() => {
          setTimeout(() => {
            btnRefreshPos.disabled = false;
            btnRefreshPos.textContent = '↻';
          }, 400);
        });
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && App.State.activeTab === 'paper' && !this._isMtmPollingPaused) {
        this.pollMtmPositions();
      }
    });

    // Instrument Switches (Equity Cash vs MCX Futures vs Options F&O)
    const btnEq = document.querySelector('#btn-inst-equity');
    const btnFut = document.querySelector('#btn-inst-future');
    const btnOpt = document.querySelector('#btn-inst-option');

    if (btnEq) btnEq.addEventListener('click', () => this.switchInstrument('EQUITY'));
    if (btnFut) btnFut.addEventListener('click', () => this.switchInstrument('FUTURE'));
    if (btnOpt) btnOpt.addEventListener('click', () => this.switchInstrument('OPTION'));

    document.querySelectorAll('#mcx-paper-quick-bar .mcx-quick-sym-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const sym = chip.dataset.sym;
        if (!sym) return;
        if (App.State.paperInstrument === 'EQUITY') {
          App.State.paperInstrument = 'FUTURE';
        }
        this.selectStockSymbol(sym, { forceSame: true });
      });
    });

    // Option Type Switches (CE vs PE)
    const btnCe = document.querySelector('#btn-opt-type-ce');
    const btnPe = document.querySelector('#btn-opt-type-pe');

    if (btnCe) btnCe.addEventListener('click', () => this.switchOptionType('CE'));
    if (btnPe) btnPe.addEventListener('click', () => this.switchOptionType('PE'));

    // Side Switches (BUY vs SELL)
    const btnBuy = document.querySelector('#btn-order-side-buy');
    const btnSell = document.querySelector('#btn-order-side-sell');
    const syncSideUI = (side) => {
      const execBtn = document.querySelector('#btn-paper-execute');
      if (execBtn) {
        execBtn.classList.toggle('is-buy', side === 'BUY');
        execBtn.classList.toggle('is-sell', side === 'SELL');
        const lbl = execBtn.querySelector('.kite-swipe-label');
        if (lbl) {
          const isMobile = window.matchMedia('(max-width: 960px)').matches;
          lbl.textContent = isMobile
            ? (side === 'SELL' ? 'SWIPE TO SELL' : 'SWIPE TO BUY')
            : (side === 'SELL' ? 'SELL' : 'BUY');
        }
      }
    };

    if (btnBuy) {
      btnBuy.addEventListener('click', () => {
        App.State.paperSide = 'BUY';
        btnBuy.classList.add('active');
        if (btnSell) btnSell.classList.remove('active');
        syncSideUI('BUY');
        this.updateEstimatedCapital();
      });
    }

    if (btnSell) {
      btnSell.addEventListener('click', () => {
        App.State.paperSide = 'SELL';
        btnSell.classList.add('active');
        if (btnBuy) btnBuy.classList.remove('active');
        syncSideUI('SELL');
        this.updateEstimatedCapital();
      });
    }

    // Quick Search bar in Portfolio opens Kite Order Sheet on Enter
    const quickSearch = document.querySelector('#kite-quick-search');
    if (quickSearch) {
      quickSearch.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.openOrderFromSearch();
        }
      });
    }

    // Ticker Input Auto-Detect (Debounced input + Enter + change for ANY market symbol)
    const stockInput = document.querySelector('#paper-stock-input');
    if (stockInput) {
      let stockInputTimeout = null;
      const onInputCommit = (forceSame = false) => {
        const sym = App.Utils.cleanMarketSymbol(stockInput.value);
        if (sym && sym.length >= 2) {
          this.selectStockSymbol(sym, { forceSame });
        }
      };

      stockInput.addEventListener('input', () => {
        clearTimeout(stockInputTimeout);
        stockInputTimeout = setTimeout(() => onInputCommit(false), 600);
      });
      stockInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          clearTimeout(stockInputTimeout);
          const sym = App.Utils.cleanMarketSymbol(stockInput.value);
          if (sym) this.selectStockSymbol(sym, { forceSame: true });
        }
      });
      stockInput.addEventListener('change', () => {
        clearTimeout(stockInputTimeout);
        onInputCommit(false);
      });
    }

    // Expiry Dropdown & Strike Ladder
    const expSelect = document.querySelector('#paper-expiry-select');
    if (expSelect) {
      expSelect.addEventListener('change', () => {
        const sym = (document.querySelector('#paper-stock-input').value || '').trim().toUpperCase();
        if (sym) this.fetchOptionStrikes(sym, expSelect.value);
      });
    }

    const strikeInput = document.querySelector('#paper-strike-input');
    if (strikeInput) {
      let strikeInputTimeout = null;
      strikeInput.addEventListener('input', () => {
        clearTimeout(strikeInputTimeout);
        strikeInputTimeout = setTimeout(() => this.fetchLivePriceOrPremium(), 600);
      });
      strikeInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          clearTimeout(strikeInputTimeout);
          this.fetchLivePriceOrPremium();
        }
      });
      strikeInput.addEventListener('change', () => {
        clearTimeout(strikeInputTimeout);
        this.fetchLivePriceOrPremium();
      });
    }

    const btnAutoAtm = document.querySelector('#btn-auto-atm-strike');
    if (btnAutoAtm) {
      btnAutoAtm.addEventListener('click', () => {
        const sym = (document.querySelector('#paper-stock-input').value || '').trim().toUpperCase();
        if (sym) {
          const sIn = document.querySelector('#paper-strike-input');
          if (sIn) sIn.value = '';
          this.fetchOptionStrikes(sym);
        }
      });
    }

    // Quantity / Contract Inputs
    const qtyInput = document.querySelector('#paper-qty-input');
    const lotsInput = document.querySelector('#paper-contracts-input');
    const futLotsInput = document.querySelector('#paper-fut-contracts-input');
    const futExpSelect = document.querySelector('#paper-fut-expiry-select');
    const priceInput = document.querySelector('#paper-price-input');

    if (qtyInput) qtyInput.addEventListener('input', () => this.updateEstimatedCapital());
    if (lotsInput) lotsInput.addEventListener('input', () => this.updateEstimatedCapital());
    if (futLotsInput) futLotsInput.addEventListener('input', () => this.updateEstimatedCapital());
    document.querySelectorAll('#fut-lots-quick-btns .btn-qty-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        if (futLotsInput) futLotsInput.value = btn.dataset.lots;
        this.updateEstimatedCapital();
      });
    });
    if (futExpSelect) {
      futExpSelect.addEventListener('change', () => {
        const sym = (document.querySelector('#paper-stock-input')?.value || '').trim().toUpperCase();
        if (sym && App.State.paperInstrument === 'FUTURE') {
          this.fetchFuturesSpec(sym, futExpSelect.value);
        }
      });
    }
    if (priceInput) priceInput.addEventListener('input', () => this.updateEstimatedCapital());

    // Quick Chips Listeners
    this.initQuickChips();

    // Fetch LTP / Premium Button
    const btnFetch = document.querySelector('#btn-paper-fetch-ltp');
    if (btnFetch) btnFetch.addEventListener('click', () => this.fetchLivePriceOrPremium());

    // Execute Order Swipe Slider
    this.initSwipeToExecute();

    // Reset Portfolio Button
    const btnReset = document.querySelector('#btn-paper-reset');
    if (btnReset) btnReset.addEventListener('click', () => this.resetPortfolio());

    // Modal Modify Event Listeners
    const modQty = document.querySelector('#mod-input-qty');
    const modTarget = document.querySelector('#mod-input-target');
    const modSl = document.querySelector('#mod-input-sl');
    if (modQty) modQty.addEventListener('input', () => this.updateModCalculations());
    if (modTarget) modTarget.addEventListener('input', () => this.updateModCalculations());
    if (modSl) modSl.addEventListener('input', () => this.updateModCalculations());

    const modalMod = document.querySelector('#modal-modify-order');
    if (modalMod) {
      modalMod.addEventListener('click', (e) => {
        if (e.target === modalMod) this.closeModifyModal();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const m = document.querySelector('#modal-modify-order');
        if (m && m.style.display !== 'none') {
          this.closeModifyModal();
        }
      }
    });

    // Subtabs Navigation
    this.initSubtabs();

    // Default strictly to Equity Cash mode
    this.switchInstrument(App.State.paperInstrument || 'EQUITY');

  },

  _startMtmPolling() {
    if (this._mtmPollInterval) return;
    this._updateMtmStatusUI();
    this._mtmPollInterval = setInterval(() => {
      if (!this._isMtmPollingPaused && document.visibilityState === 'visible' && App.State.activeTab === 'paper') {
        this.pollMtmPositions();
      }
    }, 5000);
  },

  _stopMtmPolling() {
    if (this._mtmPollInterval) {
      clearInterval(this._mtmPollInterval);
      this._mtmPollInterval = null;
    }
  },

  initSwipeToExecute() {
    const track = document.querySelector('#btn-paper-execute');
    const thumb = track?.querySelector('.kite-swipe-thumb');
    const label = track?.querySelector('.kite-swipe-label');
    if (!track || !thumb || track.dataset.swipeBound === '1') return;
    track.dataset.swipeBound = '1';

    const isMobileViewport = () => window.matchMedia('(max-width: 960px)').matches;

    const syncLabelForViewport = () => {
      if (track.dataset.executing === '1') return;
      if (label) {
        const side = App.State.paperSide === 'SELL' ? 'SELL' : 'BUY';
        label.textContent = isMobileViewport() ? `SWIPE TO ${side}` : side;
      }
    };
    syncLabelForViewport();
    window.addEventListener('resize', syncLabelForViewport);

    let dragging = false;
    let startX = 0;
    let currentX = 0;
    let maxTravel = 0;

    const resetThumb = () => {
      track.classList.remove('is-dragging');
      thumb.style.transform = 'translateX(0px)';
      if (label) label.style.opacity = '1';
    };

    const onStart = (clientX, pointerId) => {
      if (!isMobileViewport() || track.dataset.executing === '1') return;
      dragging = true;
      startX = clientX;
      currentX = 0;
      maxTravel = Math.max(track.clientWidth - thumb.offsetWidth - 8, 40);
      track.classList.add('is-dragging');
      if (pointerId != null && track.setPointerCapture) {
        try { track.setPointerCapture(pointerId); } catch (_) {}
      }
    };

    const onMove = (clientX) => {
      if (!dragging) return;
      const dx = Math.max(0, Math.min(clientX - startX, maxTravel));
      currentX = dx;
      thumb.style.transform = `translateX(${dx}px)`;
      if (label) label.style.opacity = String(Math.max(0.15, 1 - (dx / maxTravel) * 0.85));
    };

    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      track.classList.remove('is-dragging');
      if (currentX >= maxTravel * 0.72) {
        thumb.style.transform = `translateX(${maxTravel}px)`;
        if (label) label.style.opacity = '0.2';
        this.executeOrder();
      } else {
        resetThumb();
      }
    };

    track.addEventListener('click', () => {
      if (!isMobileViewport() && track.dataset.executing !== '1') {
        this.executeOrder();
      }
    });
    track.addEventListener('pointerdown', (e) => {
      if (e.button && e.button !== 0) return;
      onStart(e.clientX, e.pointerId);
    });
    track.addEventListener('pointermove', (e) => onMove(e.clientX));
    track.addEventListener('pointerup', onEnd);
    track.addEventListener('pointercancel', resetThumb);
    track.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (track.dataset.executing !== '1') this.executeOrder();
      }
    });
  },

  selectStockSymbol(symbol, { preservePrice = false, triggerFetch = true, forceSame = false } = {}) {
    const sym = App.Utils.cleanMarketSymbol(symbol);
    const stockIn = document.querySelector('#paper-stock-input');
    if (stockIn && sym && stockIn.value.trim().toUpperCase() !== sym) {
      stockIn.value = sym;
    }

    const titleEl = document.querySelector('#kite-sheet-symbol-title');
    if (titleEl) titleEl.textContent = sym || 'New Order';
    const subEl = document.querySelector('#kite-sheet-ltp-sub');

    if (!sym) {
      this._activePaperSymbol = '';
      if (subEl) subEl.textContent = 'NSE / BSE / MCX / NFO';
      return;
    }

    const isMcx = App.Utils.isMcxSymbol(sym);
    if (isMcx && App.State.paperInstrument === 'EQUITY') {
      // MCX commodities do not trade in NSE Cash; route cleanly to MCX Futures
      App.State.paperInstrument = 'FUTURE';
    }

    document.querySelectorAll('#mcx-paper-quick-bar .mcx-quick-sym-chip').forEach(c => {
      c.classList.toggle('active', c.dataset.sym === sym);
    });

    const changed = sym !== this._activePaperSymbol;
    if (!changed && !forceSame && App.State.paperInstrument !== 'FUTURE') {
      return;
    }
    this._activePaperSymbol = sym;

    if (!preservePrice) {
      const sIn = document.querySelector('#paper-strike-input');
      if (sIn) sIn.value = '';
      const pIn = document.querySelector('#paper-price-input');
      if (pIn) pIn.value = '';
      this.updateEstimatedCapital();
    }

    const sbLink = document.querySelector('#link-sensibull-chain');
    if (sbLink) sbLink.href = `https://web.sensibull.com/option-chain?tradingsymbol=${encodeURIComponent(sym)}`;

    if (subEl && triggerFetch) {
      subEl.textContent = isMcx ? 'Fetching MCX live quote…' : 'Fetching quote…';
    }

    if (App.State.paperInstrument === 'FUTURE') {
      this._syncInstrumentTabsUI('FUTURE');
      if (triggerFetch) this.fetchFuturesSpec(sym);
      return;
    }

    this._syncInstrumentTabsUI(App.State.paperInstrument || 'EQUITY');
    if (!triggerFetch) return;
    if (App.State.paperInstrument === 'OPTION') {
      this.fetchOptionStrikes(sym);
    } else {
      this.fetchLivePriceOrPremium();
    }
  },

  openOrderSheet(symbol, options = {}) {
    const sheet = document.querySelector('#paper-order-sheet');
    if (sheet) sheet.classList.add('kite-sheet-open');
    if (symbol) {
      this.selectStockSymbol(symbol, {
        preservePrice: Boolean(options.preservePrice),
        triggerFetch: options.triggerFetch !== false,
        forceSame: Boolean(options.forceSame),
      });
    }
  },

  closeOrderSheet() {
    const sheet = document.querySelector('#paper-order-sheet');
    if (sheet) sheet.classList.remove('kite-sheet-open');
  },

  openOrderFromSearch() {
    const q = document.querySelector('#kite-quick-search');
    const sym = q ? q.value.trim().toUpperCase() : '';
    this.openOrderSheet(sym || undefined);
  },

  toggleRiskDrawer(forceOpen) {
    const drawer = document.querySelector('#paper-risk-drawer');
    const btn = document.querySelector('#btn-paper-risk-toggle');
    if (!drawer) return;
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : (drawer.style.display === 'none');
    drawer.style.display = shouldOpen ? 'grid' : 'none';
    if (btn) btn.classList.toggle('active', shouldOpen);
  },

  _toggleMtmPolling() {
    this._isMtmPollingPaused = !this._isMtmPollingPaused;
    this._updateMtmStatusUI();
    if (!this._isMtmPollingPaused) {
      this.pollMtmPositions();
    }
  },

  _updateMtmStatusUI() {
    const pill = document.querySelector('#mtm-live-pill');
    const text = document.querySelector('#mtm-status-text');
    const btn = document.querySelector('#btn-toggle-mtm-poll');

    if (this._isMtmPollingPaused) {
      if (pill) {
        pill.classList.remove('active');
        pill.classList.add('paused');
      }
      if (text) text.textContent = 'Paused';
      if (btn) {
        btn.textContent = '▶';
        btn.classList.add('paused');
      }
    } else {
      if (pill) {
        pill.classList.remove('paused');
        pill.classList.add('active');
      }
      if (text) text.textContent = '5s';
      if (btn) {
        btn.textContent = '⏸';
        btn.classList.remove('paused');
      }
    }
  },

  async pollMtmPositions() {
    try {
      await Promise.all([
        this.loadSummary(),
        this.loadPositions()
      ]);
    } catch (e) {
      console.debug('MTM polling error:', e);
    }
  },

  _syncInstrumentTabsUI(inst) {
    const isOpt = inst === 'OPTION';
    const isFut = inst === 'FUTURE';

    const btnEq = document.querySelector('#btn-inst-equity');
    const btnFut = document.querySelector('#btn-inst-future');
    const btnOpt = document.querySelector('#btn-inst-option');
    const optPanel = document.querySelector('#options-control-panel');
    const futPanel = document.querySelector('#futures-control-panel');
    const mcxQuick = document.querySelector('#mcx-paper-quick-bar');
    const greeksRibbon = document.querySelector('#options-greeks-ribbon');
    const eqQtyGroup = document.querySelector('#form-group-equity-qty');
    const fetchBtn = document.querySelector('#btn-paper-fetch-ltp');
    const labelPrice = document.querySelector('#label-entry-price');
    const titleEl = document.querySelector('#kite-sheet-symbol-title');
    const activeSym = App.Utils.cleanMarketSymbol(document.querySelector('#paper-stock-input')?.value || '');
    if (titleEl && activeSym) {
      titleEl.textContent = isFut ? `${activeSym} FUT` : activeSym;
    }

    if (btnEq) btnEq.classList.toggle('active', inst === 'EQUITY');
    if (btnFut) btnFut.classList.toggle('active', isFut);
    if (btnOpt) btnOpt.classList.toggle('active', isOpt);
    if (optPanel) optPanel.style.setProperty('display', isOpt ? 'flex' : 'none', 'important');
    if (futPanel) futPanel.style.setProperty('display', isFut ? 'flex' : 'none', 'important');
    if (mcxQuick) mcxQuick.style.display = (isFut || isOpt) ? 'flex' : 'none';
    if (greeksRibbon) greeksRibbon.style.setProperty('display', 'none', 'important');
    if (eqQtyGroup) eqQtyGroup.style.setProperty('display', (!isOpt && !isFut) ? 'flex' : 'none', 'important');
    if (fetchBtn) fetchBtn.textContent = 'Live';
    if (labelPrice) labelPrice.textContent = isOpt ? 'Premium (₹)' : (isFut ? 'Futures Price (₹)' : 'Price (₹)');
    this.updateQuickChips(inst);
  },

  switchInstrument(inst, options = {}) {
    App.State.paperInstrument = inst;
    const isOpt = inst === 'OPTION';
    const isFut = inst === 'FUTURE';
    this._syncInstrumentTabsUI(inst);

    const stockInput = document.querySelector('#paper-stock-input');
    let sym = App.Utils.cleanMarketSymbol(stockInput ? stockInput.value : '');

    if (isOpt) {
      if (!sym) {
        sym = 'NIFTY';
        if (stockInput) stockInput.value = 'NIFTY';
      }
      if (!options.skipFetch) {
        this.fetchOptionStrikes(sym);
      }
    } else if (isFut) {
      if (!sym || !App.Utils.isMcxSymbol(sym)) {
        sym = 'CRUDEOIL';
        if (stockInput) stockInput.value = 'CRUDEOIL';
      }
      this._activePaperSymbol = sym;
      document.querySelectorAll('#mcx-paper-quick-bar .mcx-quick-sym-chip').forEach(c => {
        c.classList.toggle('active', c.dataset.sym === sym);
      });
      if (!options.preservePrice) {
        const pIn = document.querySelector('#paper-price-input');
        if (pIn) pIn.value = '';
      }
      if (!options.skipFetch) {
        this.fetchFuturesSpec(sym);
      }
    } else {
      if (!options.preservePrice) {
        const pIn = document.querySelector('#paper-price-input');
        if (pIn) pIn.value = '';
      }
      if (!options.skipFetch) {
        this.fetchLivePriceOrPremium();
      }
    }

    this.updateEstimatedCapital();
  },

  switchOptionType(type, skipFetch = false) {
    App.State.paperOptionType = type;
    const isCe = type === 'CE';
    const btnCe = document.querySelector('#btn-opt-type-ce');
    const btnPe = document.querySelector('#btn-opt-type-pe');

    if (btnCe) btnCe.classList.toggle('active', isCe);
    if (btnPe) btnPe.classList.toggle('active', !isCe);

    // Re-render strike ladder dropdown with current CE/PE premiums
    if (this._lastStrikesData) {
      this.renderStrikeLadder(this._lastStrikesData);
    }

    if (!skipFetch) {
      const sym = (document.querySelector('#paper-stock-input').value || '').trim().toUpperCase();
      if (sym) this.fetchLivePriceOrPremium();
    }
  },

  initQuickChips() {
    // Equity Quantity Chips
    document.querySelectorAll('#equity-qty-quick-btns .btn-qty-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        const qtyInput = document.querySelector('#paper-qty-input');
        const curr = parseInt(qtyInput ? qtyInput.value : 0, 10) || 0;
        const add = parseInt(btn.dataset.qty, 10);
        if (qtyInput) qtyInput.value = curr + add;
        this.updateEstimatedCapital();
      });
    });

    // Lots Quick Chips
    document.querySelectorAll('.btn-lot-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        const lotInput = document.querySelector('#paper-contracts-input');
        if (lotInput) lotInput.value = btn.dataset.lots;
        this.updateEstimatedCapital();
      });
    });

    this.bindTargetAndSlChips();
  },

  updateQuickChips(mode) {
    const targetChips = document.querySelector('#quick-target-chips');
    const slChips = document.querySelector('#quick-sl-chips');

    if (mode === 'OPTION') {
      if (targetChips) {
        targetChips.innerHTML = `
          <button type="button" class="btn-pct-chip" data-pct="20">+20%</button>
          <button type="button" class="btn-pct-chip" data-pct="50">+50%</button>
          <button type="button" class="btn-pct-chip" data-pct="100">+100%</button>
        `;
      }
      if (slChips) {
        slChips.innerHTML = `
          <button type="button" class="btn-pct-chip" data-pct="-15">-15%</button>
          <button type="button" class="btn-pct-chip" data-pct="-30">-30%</button>
          <button type="button" class="btn-pct-chip" data-pct="-50">-50%</button>
        `;
      }
    } else {
      if (targetChips) {
        targetChips.innerHTML = `
          <button type="button" class="btn-pct-chip" data-pct="2">+2%</button>
          <button type="button" class="btn-pct-chip" data-pct="5">+5%</button>
          <button type="button" class="btn-pct-chip" data-pct="10">+10%</button>
        `;
      }
      if (slChips) {
        slChips.innerHTML = `
          <button type="button" class="btn-pct-chip" data-pct="-1">-1%</button>
          <button type="button" class="btn-pct-chip" data-pct="-2">-2%</button>
          <button type="button" class="btn-pct-chip" data-pct="-3">-3%</button>
        `;
      }
    }
    this.bindTargetAndSlChips();
  },

  bindTargetAndSlChips() {
    document.querySelectorAll('#quick-target-chips .btn-pct-chip').forEach(btn => {
      btn.onclick = () => {
        const entry = parseFloat(document.querySelector('#paper-price-input').value || 0);
        if (!entry) return;
        const pct = parseFloat(btn.dataset.pct) / 100.0;
        const target = App.State.paperSide === 'BUY' ? entry * (1 + pct) : entry * (1 - pct);
        document.querySelector('#paper-target-input').value = target.toFixed(2);
      };
    });

    document.querySelectorAll('#quick-sl-chips .btn-pct-chip').forEach(btn => {
      btn.onclick = () => {
        const entry = parseFloat(document.querySelector('#paper-price-input').value || 0);
        if (!entry) return;
        const pct = Math.abs(parseFloat(btn.dataset.pct)) / 100.0;
        const sl = App.State.paperSide === 'BUY' ? entry * (1 - pct) : entry * (1 + pct);
        document.querySelector('#paper-sl-input').value = sl.toFixed(2);
      };
    });
  },

  updateEstimatedCapital() {
    const inst = App.State.paperInstrument;
    const isOpt = inst === 'OPTION';
    const isFut = inst === 'FUTURE';
    const price = parseFloat(document.querySelector('#paper-price-input').value || 0);
    const estEl = document.querySelector('#paper-est-capital');
    const noteEl = document.querySelector('#paper-notional-note');
    if (!estEl) return;

    if (isOpt) {
      const lots = parseInt(document.querySelector('#paper-contracts-input').value || 1, 10);
      const lotSize = App.State.paperLotSize || 100;
      const est = lots * lotSize * price;
      estEl.textContent = App.Utils.money(est);
      if (noteEl) noteEl.textContent = `(${lots * lotSize} units)`;
    } else if (isFut) {
      const lots = parseInt(document.querySelector('#paper-fut-contracts-input')?.value || 1, 10);
      const lotSize = App.State.paperLotSize || 1;
      const notional = lots * lotSize * price;
      const margin = notional * 0.05;
      estEl.textContent = App.Utils.money(margin);
      if (noteEl) noteEl.textContent = `(5% Margin · Notional ${App.Utils.money(notional)})`;
    } else {
      const qty = parseInt(document.querySelector('#paper-qty-input').value || 0, 10);
      const est = qty * price;
      estEl.textContent = App.Utils.money(est);
      if (noteEl) noteEl.textContent = '';
    }
  },

  _ocState: {
    view: 'ltp',
    symbol: 'NIFTY',
    expiry: '',
    data: null,
    selected: null
  },

  openOptionChain(sym) {
    const modal = document.querySelector('#modal-option-chain');
    if (!modal) return;
    const input = document.querySelector('#oc-symbol-input');
    const fallbackSym = (
      sym ||
      document.querySelector('#paper-stock-input')?.value ||
      document.querySelector('#kite-quick-search')?.value ||
      this._ocState.symbol ||
      'NIFTY'
    ).trim().toUpperCase() || 'NIFTY';

    this._ocState.symbol = fallbackSym;
    this._ocState.selected = null;
    if (input) {
      input.value = fallbackSym;
      input.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.loadOptionChain();
        }
      };
    }
    const sheet = document.querySelector('#oc-action-sheet');
    if (sheet) {
      sheet.classList.add('hidden');
      sheet.style.display = 'none';
    }
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    this.loadOptionChain(this._ocState.expiry || '');
  },

  closeOptionChain() {
    const modal = document.querySelector('#modal-option-chain');
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
  },

  setOptionChainView(mode) {
    this._ocState.view = mode === 'greeks' ? 'greeks' : 'ltp';
    const btnLtp = document.querySelector('#btn-oc-view-ltp');
    const btnGreeks = document.querySelector('#btn-oc-view-greeks');
    const thCall = document.querySelector('#oc-th-call');
    const thPut = document.querySelector('#oc-th-put');
    if (btnLtp) btnLtp.classList.toggle('active', this._ocState.view === 'ltp');
    if (btnGreeks) btnGreeks.classList.toggle('active', this._ocState.view === 'greeks');
    if (thCall) thCall.textContent = this._ocState.view === 'greeks' ? 'Call Δ' : 'Call LTP';
    if (thPut) thPut.textContent = this._ocState.view === 'greeks' ? 'Put Δ' : 'Put LTP';
    this.renderOptionChainTable();
  },

  async loadOptionChain(expiryDate) {
    const input = document.querySelector('#oc-symbol-input');
    const rawSym = (input?.value || this._ocState.symbol || 'NIFTY').trim().toUpperCase();
    const sym = rawSym || 'NIFTY';
    this._ocState.symbol = sym;
    if (typeof expiryDate === 'string') {
      this._ocState.expiry = expiryDate;
    }

    const tbody = document.querySelector('#oc-chain-tbody');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="3" style="padding:20px;opacity:0.7;">Loading option chain...</td></tr>';
    }

    try {
      let url = `/market/option-strikes?symbol=${encodeURIComponent(sym)}`;
      if (this._ocState.expiry) {
        url += `&expiry_date=${encodeURIComponent(this._ocState.expiry)}`;
      }
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok || !data || !Array.isArray(data.strikes)) {
        if (tbody) {
          tbody.innerHTML = `<tr><td colspan="3" style="padding:20px;color:#df514c;">${data?.detail || 'Option chain unavailable'}</td></tr>`;
        }
        return;
      }

      this._ocState.data = data;
      if (!this._ocState.expiry && Array.isArray(data.expiries) && data.expiries.length) {
        this._ocState.expiry = data.expiries[0].date || '';
      }

      const spotEl = document.querySelector('#oc-spot-price');
      if (spotEl) {
        spotEl.textContent = data.spot_price != null ? `Spot ₹${Number(data.spot_price).toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : 'Spot —';
      }
      const atmEl = document.querySelector('#oc-stat-atm');
      const lotEl = document.querySelector('#oc-stat-lot');
      const dteEl = document.querySelector('#oc-stat-dte');
      if (atmEl) atmEl.textContent = data.atm_strike ?? '—';
      if (lotEl) lotEl.textContent = data.lot_size ?? '—';
      if (dteEl) dteEl.textContent = data.days_to_expiry != null ? `${data.days_to_expiry}d` : '—';

      const pillsEl = document.querySelector('#oc-expiry-pills');
      this._renderChainUI({
        data,
        view: this._ocState.view,
        selected: this._ocState.selected,
        activeExpiry: this._ocState.expiry,
        pillsEl,
        tbodyEl: tbody,
        thCallEl: document.querySelector('#oc-th-call'),
        thPutEl: document.querySelector('#oc-th-put'),
        onExpiryClick: (expDate) => this.loadOptionChain(expDate),
        onCellClick: (strike, optType, prem) => this.selectChainContract(strike, optType, prem)
      });
    } catch (e) {
      if (tbody) {
        tbody.innerHTML = '<tr><td colspan="3" style="padding:20px;color:#df514c;">Failed to load option chain.</td></tr>';
      }
    }
  },

  _inlineOcView: 'ltp',

  setInlineChainView(mode) {
    this._inlineOcView = mode === 'greeks' ? 'greeks' : 'ltp';
    const btnLtp = document.querySelector('#btn-inline-oc-ltp');
    const btnGreeks = document.querySelector('#btn-inline-oc-greeks');
    if (btnLtp) btnLtp.classList.toggle('active', this._inlineOcView === 'ltp');
    if (btnGreeks) btnGreeks.classList.toggle('active', this._inlineOcView === 'greeks');
    this.renderInlineOptionChain();
  },

  renderInlineOptionChain() {
    const data = this._lastStrikesData;
    if (!data || !Array.isArray(data.strikes)) return;

    const spotEl = document.querySelector('#inline-oc-spot');
    const spotFmt = data.spot_price != null ? Number(data.spot_price).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—';
    if (spotEl) {
      spotEl.textContent = spotFmt !== '—' ? `Spot ${spotFmt}` : 'Spot —';
    }
    const stAtm = document.querySelector('#inline-oc-stat-atm');
    const stLot = document.querySelector('#inline-oc-stat-lot');
    const stDte = document.querySelector('#inline-oc-stat-dte');
    const stSpot = document.querySelector('#inline-oc-stat-spot');
    if (stAtm) stAtm.textContent = data.atm_strike ?? '—';
    if (stLot) stLot.textContent = data.lot_size ?? '—';
    if (stDte) stDte.textContent = data.days_to_expiry != null ? `${data.days_to_expiry}d` : '—';
    if (stSpot) stSpot.textContent = spotFmt;

    const sym = (document.querySelector('#paper-stock-input')?.value || data.symbol || 'NIFTY').trim().toUpperCase();
    const curStrike = parseFloat(document.querySelector('#paper-strike-input')?.value || data.atm_strike || 0);
    const curType = App.State.paperOptionType === 'PE' ? 'PE' : 'CE';
    const selBadge = document.querySelector('#inline-oc-selected-badge');
    if (selBadge) selBadge.textContent = `${curStrike} ${curType}`;

    const expSel = document.querySelector('#paper-expiry-select');
    const activeExpiry = expSel ? expSel.value : '';

    this._renderChainUI({
      data,
      view: this._inlineOcView,
      selected: { strike: curStrike, optType: curType },
      activeExpiry,
      pillsEl: document.querySelector('#inline-oc-expiry-pills'),
      tbodyEl: document.querySelector('#inline-oc-tbody'),
      thCallEl: document.querySelector('#inline-oc-th-call'),
      thPutEl: document.querySelector('#inline-oc-th-put'),
      onExpiryClick: (expDate) => {
        if (expSel) expSel.value = expDate;
        this.fetchOptionStrikes(sym, expDate);
      },
      onCellClick: (strike, optType, prem) => {
        const sIn = document.querySelector('#paper-strike-input');
        if (sIn) sIn.value = strike;
        const pIn = document.querySelector('#paper-price-input');
        if (pIn && prem > 0) pIn.value = Number(prem).toFixed(2);
        this.switchOptionType(optType, true);
        this.renderInlineOptionChain();
        this.updateEstimatedCapital();
      }
    });
  },

  _renderChainUI({ data, view, selected, activeExpiry, pillsEl, tbodyEl, thCallEl, thPutEl, onExpiryClick, onCellClick }) {
    const isGreeks = view === 'greeks';
    if (thCallEl) thCallEl.textContent = isGreeks ? 'Call Δ' : 'Call LTP';
    if (thPutEl) thPutEl.textContent = isGreeks ? 'Put Δ' : 'Put LTP';

    if (pillsEl && Array.isArray(data.expiries)) {
      pillsEl.innerHTML = data.expiries.map((exp, idx) => {
        const isActive = (activeExpiry && activeExpiry === exp.date) || (!activeExpiry && idx === 0);
        const rawLabel = (exp.label || exp.date || '').split('(')[0].trim().replace(/\s+\d{4}$/, '');
        const dteStr = exp.days_to_expiry != null ? ` (${exp.days_to_expiry}d)` : '';
        const pillText = isActive ? `${rawLabel}${dteStr}` : rawLabel;
        return `<button type="button" class="oc-expiry-pill ${isActive ? 'active' : ''}" data-exp="${exp.date}">${pillText}</button>`;
      }).join('');
      pillsEl.querySelectorAll('.oc-expiry-pill').forEach(btn => {
        btn.onclick = () => onExpiryClick(btn.getAttribute('data-exp') || '');
      });
    }

    if (!tbodyEl || !data || !Array.isArray(data.strikes)) return;
    const atm = Number(data.atm_strike || 0);
    const hasOiCols = Boolean(tbodyEl.closest('.zk-oc-table'));

    tbodyEl.innerHTML = data.strikes.map(s => {
      const strikeNum = Number(s.strike);
      const ceItm = strikeNum < atm;
      const peItm = strikeNum > atm;
      const ceSelected = selected && selected.strike === strikeNum && selected.optType === 'CE';
      const peSelected = selected && selected.strike === strikeNum && selected.optType === 'PE';
      const ceVal = isGreeks ? Number(s.ce_delta ?? 0).toFixed(2) : Number(s.ce_premium ?? 0).toFixed(2);
      const peVal = isGreeks ? Number(s.pe_delta ?? 0).toFixed(2) : Number(s.pe_premium ?? 0).toFixed(2);
      const ceChg = s.ce_change_pct != null ? Number(s.ce_change_pct) : 0;
      const peChg = s.pe_change_pct != null ? Number(s.pe_change_pct) : 0;
      const ceSub = `${ceChg > 0 ? '+' : ''}${ceChg.toFixed(2)}%`;
      const peSub = `${peChg > 0 ? '+' : ''}${peChg.toFixed(2)}%`;
      const ceSubCls = ceChg >= 0 ? 'zk-sub-pe' : 'zk-sub-ce';
      const peSubCls = peChg >= 0 ? 'zk-sub-pe' : 'zk-sub-ce';
      const ceOi = s.ce_oi != null ? (Number(s.ce_oi) / 100000).toFixed(2) : '0.00';
      const peOi = s.pe_oi != null ? (Number(s.pe_oi) / 100000).toFixed(2) : '0.00';

      if (hasOiCols) {
        return `<tr class="${s.is_atm ? 'oc-atm-row' : ''}">
          <td class="zk-oi-cell ${ceItm ? 'oc-itm' : ''}">${ceOi}</td>
          <td class="oc-call-cell ${ceItm ? 'oc-itm' : ''} ${ceSelected ? 'oc-selected-cell' : ''}" data-strike="${strikeNum}" data-type="CE" data-prem="${s.ce_premium}">
            <div class="zk-ltp-main">${ceVal}</div>
            <div class="zk-ltp-sub ${ceSubCls}">${ceSub}</div>
          </td>
          <td class="oc-strike-cell"><span>${strikeNum}</span></td>
          <td class="oc-put-cell ${peItm ? 'oc-itm' : ''} ${peSelected ? 'oc-selected-cell' : ''}" data-strike="${strikeNum}" data-type="PE" data-prem="${s.pe_premium}">
            <div class="zk-ltp-main">${peVal}</div>
            <div class="zk-ltp-sub ${peSubCls}">${peSub}</div>
          </td>
          <td class="zk-oi-cell ${peItm ? 'oc-itm' : ''}">${peOi}</td>
        </tr>`;
      }

      return `<tr class="${s.is_atm ? 'oc-atm-row' : ''}">
        <td class="oc-call-cell ${ceItm ? 'oc-itm' : ''} ${ceSelected ? 'oc-selected-cell' : ''}" data-strike="${strikeNum}" data-type="CE" data-prem="${s.ce_premium}">₹${ceVal}</td>
        <td class="oc-strike-cell"><span>${strikeNum}</span></td>
        <td class="oc-put-cell ${peItm ? 'oc-itm' : ''} ${peSelected ? 'oc-selected-cell' : ''}" data-strike="${strikeNum}" data-type="PE" data-prem="${s.pe_premium}">₹${peVal}</td>
      </tr>`;
    }).join('');

    tbodyEl.querySelectorAll('.oc-call-cell, .oc-put-cell').forEach(cell => {
      cell.onclick = () => {
        onCellClick(
          Number(cell.getAttribute('data-strike')),
          cell.getAttribute('data-type'),
          Number(cell.getAttribute('data-prem'))
        );
      };
    });
  },

  renderOptionChainTable() {
    const data = this._ocState.data;
    const tbody = document.querySelector('#oc-chain-tbody');
    if (!tbody || !data || !Array.isArray(data.strikes)) return;
    this._renderChainUI({
      data,
      view: this._ocState.view,
      selected: this._ocState.selected,
      activeExpiry: this._ocState.expiry,
      pillsEl: null,
      tbodyEl: tbody,
      thCallEl: document.querySelector('#oc-th-call'),
      thPutEl: document.querySelector('#oc-th-put'),
      onExpiryClick: () => {},
      onCellClick: (strike, optType, prem) => this.selectChainContract(strike, optType, prem)
    });
  },

  selectChainContract(strike, optType, prem) {
    this._ocState.selected = { strike, optType, prem };
    this.renderOptionChainTable();

    const sheet = document.querySelector('#oc-action-sheet');
    const contractEl = document.querySelector('#oc-sel-contract');
    const ltpEl = document.querySelector('#oc-sel-ltp');
    if (contractEl) contractEl.textContent = `${this._ocState.symbol} ${strike} ${optType}`;
    if (ltpEl) ltpEl.textContent = `LTP ₹${Number(prem || 0).toFixed(2)}`;
    if (sheet) {
      sheet.classList.remove('hidden');
      sheet.style.display = 'flex';
    }
  },

  executeFromOptionChain(side) {
    const sel = this._ocState.selected;
    if (!sel) return;

    const sym = this._ocState.symbol || 'NIFTY';
    const expiry = this._ocState.expiry || '';
    this.closeOptionChain();

    const stockInput = document.querySelector('#paper-stock-input');
    if (stockInput) stockInput.value = sym;

    this.openOrderSheet(sym);
    this.switchInstrument('OPTION');
    this.switchOptionType(sel.optType);

    const expSel = document.querySelector('#paper-expiry-select');
    if (expSel && expiry) expSel.value = expiry;

    const strikeInput = document.querySelector('#paper-strike-input');
    if (strikeInput) strikeInput.value = sel.strike;

    const priceInput = document.querySelector('#paper-price-input');
    if (priceInput && sel.prem > 0) priceInput.value = Number(sel.prem).toFixed(2);

    const sideBtn = side === 'SELL'
      ? document.querySelector('#btn-order-side-sell')
      : document.querySelector('#btn-order-side-buy');
    if (sideBtn) sideBtn.click();

    this.updateEstimatedCapital();
    this.fetchLivePriceOrPremium();
  },

  renderStrikeLadder(data) {
    if (!data || !data.strikes || !data.strikes.length) return;
    const strikeSelect = document.querySelector('#paper-strike-quick-select');
    if (!strikeSelect) return;

    const currentStrike = parseFloat(document.querySelector('#paper-strike-input')?.value || 0);
    const isCe = App.State.paperOptionType === 'CE';

    strikeSelect.innerHTML = `<option value="">⚡ Select Strike Ladder</option>` + data.strikes.map(s => {
      const tag = isCe ? s.ce_tag : s.pe_tag;
      const prem = isCe ? s.ce_premium : s.pe_premium;
      const isSelected = currentStrike === s.strike || (!currentStrike && s.is_atm);
      return `<option value="${s.strike}" ${isSelected ? 'selected' : ''}>${s.strike} (${tag} · ₹${prem})</option>`;
    }).join('');

    strikeSelect.onchange = () => {
      if (strikeSelect.value) {
        document.querySelector('#paper-strike-input').value = strikeSelect.value;
        this.fetchLivePriceOrPremium();
      }
    };
  },

  _clearInlineOptionChain(sym) {
    this._lastStrikesData = null;
    const tbody = document.querySelector('#inline-oc-tbody');
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="5" style="padding:18px;opacity:0.75;text-align:center;">No F&amp;O options available for ${sym}</td></tr>`;
    }
    const pills = document.querySelector('#inline-oc-expiry-pills');
    if (pills) pills.innerHTML = '';
    const selBadge = document.querySelector('#inline-oc-selected-badge');
    if (selBadge) selBadge.textContent = 'No Options';
    const spotEl = document.querySelector('#inline-oc-spot');
    if (spotEl) spotEl.textContent = 'Spot —';
    ['#inline-oc-stat-atm', '#inline-oc-stat-lot', '#inline-oc-stat-dte', '#inline-oc-stat-spot'].forEach(sel => {
      const el = document.querySelector(sel);
      if (el) el.textContent = '—';
    });
    const sIn = document.querySelector('#paper-strike-input');
    if (sIn) sIn.value = '';
    const pIn = document.querySelector('#paper-price-input');
    if (pIn) pIn.value = '';
    this.updateEstimatedCapital();
  },

  _futSpecReqId: 0,
  _optStrikesReqId: 0,

  async fetchFuturesSpec(sym, selectedExpiry = null) {
    const reqId = ++this._futSpecReqId;
    const clean = App.Utils.cleanMarketSymbol(sym) || 'CRUDEOIL';
    if (!selectedExpiry) {
      const contractBadge = document.querySelector('#paper-fut-contract-badge');
      if (contractBadge) contractBadge.textContent = `${clean} FUT …`;
    }
    try {
      const url = selectedExpiry
        ? `/market/mcx-spec?symbol=${encodeURIComponent(clean)}&expiry_date=${encodeURIComponent(selectedExpiry)}`
        : `/market/mcx-spec?symbol=${encodeURIComponent(clean)}`;

      const res = await fetch(url);
      if (reqId !== this._futSpecReqId) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (reqId !== this._futSpecReqId) return;
      this._lastFuturesSpec = data;
      App.State.paperLotSize = Number(data.lot_size || 1);

      const contractBadge = document.querySelector('#paper-fut-contract-badge');
      const lotBadge = document.querySelector('#paper-fut-lot-badge');
      const expSelect = document.querySelector('#paper-fut-expiry-select');
      const titleEl = document.querySelector('#kite-sheet-symbol-title');
      const subEl = document.querySelector('#kite-sheet-ltp-sub');

      if (contractBadge) contractBadge.textContent = data.trading_symbol || `${clean} FUT`;
      if (lotBadge) lotBadge.textContent = `Lot: ${data.lot_size} · Margin 5%`;
      if (titleEl) titleEl.textContent = `${data.symbol} FUT`;
      if (expSelect && Array.isArray(data.expiries) && data.expiries.length) {
        const curVal = selectedExpiry || data.expiry_date || expSelect.value;
        expSelect.innerHTML = data.expiries.map((exp, idx) => `
          <option value="${exp.date}" ${(curVal === exp.date || (!selectedExpiry && idx === 0)) ? 'selected' : ''}>${exp.label}</option>
        `).join('');
      }

      if (data.ltp && data.ltp > 0) {
        const pIn = document.querySelector('#paper-price-input');
        if (pIn) pIn.value = Number(data.ltp).toFixed(2);
        this.updateDefaultTargetAndSl(Number(data.ltp));
        this.updateEstimatedCapital();
        if (subEl) subEl.textContent = `${data.source || 'Upstox Live MCX'} · ${App.Utils.money(data.ltp)}`;
        const chgSign = Number(data.change || 0) >= 0 ? '+' : '';
        App.Utils.showStatus('#paper-order-status', `⚡ Live ${data.trading_symbol || clean}: ${App.Utils.money(data.ltp)} (${chgSign}${data.change_pct}%)`, 'success');
      }
    } catch (err) {
      App.Utils.showStatus('#paper-order-status', 'MCX contract lookup error: ' + err.message, 'error');
    }
  },

  async fetchOptionStrikes(sym, selectedExpiry = null) {
    const reqId = ++this._optStrikesReqId;
    const clean = App.Utils.cleanMarketSymbol(sym) || sym;
    const tbody = document.querySelector('#inline-oc-tbody');
    if (tbody && !selectedExpiry) {
      tbody.innerHTML = `<tr><td colspan="5" style="padding:18px;opacity:0.75;text-align:center;">Loading ${clean} option chain…</td></tr>`;
    }
    const selBadge = document.querySelector('#inline-oc-selected-badge');
    if (selBadge && !selectedExpiry) selBadge.textContent = `${clean} …`;

    try {
      const url = selectedExpiry
        ? `/market/option-strikes?symbol=${encodeURIComponent(clean)}&expiry_date=${encodeURIComponent(selectedExpiry)}`
        : `/market/option-strikes?symbol=${encodeURIComponent(clean)}`;

      const res = await fetch(url);
      if (reqId !== this._optStrikesReqId) return;
      if (!res.ok) {
        this._clearInlineOptionChain(clean);
        return;
      }
      const data = await res.json();
      if (reqId !== this._optStrikesReqId) return;
      this._lastStrikesData = data;

      App.State.paperLotSize = data.lot_size;
      const lotBadge = document.querySelector('#paper-lot-size-badge');
      if (lotBadge) lotBadge.textContent = `Lot Size: ${data.lot_size}`;

      const sbLink = document.querySelector('#link-sensibull-chain');
      if (sbLink) {
        sbLink.href = `https://web.sensibull.com/option-chain?tradingsymbol=${encodeURIComponent(sym)}`;
      }

      // Populate Expiry Select
      const expSelect = document.querySelector('#paper-expiry-select');
      if (expSelect && data.expiries && data.expiries.length) {
        const currentVal = selectedExpiry || expSelect.value;
        expSelect.innerHTML = data.expiries.map((exp, idx) => `
          <option value="${exp.date}" ${(currentVal === exp.date || (!selectedExpiry && idx === 0)) ? 'selected' : ''}>${exp.label}</option>
        `).join('');
      }

      // Update Strike Input with ATM Strike if empty, new symbol, or mismatched with new ticker
      const strikeInput = document.querySelector('#paper-strike-input');
      if (strikeInput) {
        const currentStrike = parseFloat(strikeInput.value);
        const strikeExists = data.strikes && data.strikes.some(s => s.strike === currentStrike);
        if (!selectedExpiry || !strikeInput.value || !strikeExists) {
          strikeInput.value = data.atm_strike;
        }
        const activeStrike = parseFloat(strikeInput.value || data.atm_strike);
        const activeRow = (data.strikes || []).find(s => Number(s.strike) === activeStrike);
        const pIn = document.querySelector('#paper-price-input');
        if (activeRow && pIn) {
          const prePrem = App.State.paperOptionType === 'PE' ? activeRow.pe_premium : activeRow.ce_premium;
          if (prePrem > 0) {
            pIn.value = Number(prePrem).toFixed(2);
            this.updateEstimatedCapital();
          }
        }
      }

      // Populate Strike Ladder Quick Select & Inline Option Chain
      this.renderStrikeLadder(data);
      this.renderInlineOptionChain();

      this.fetchLivePriceOrPremium();
    } catch (err) {
      console.error('Option strikes error:', err);
    }
  },

  async fetchLivePriceOrPremium() {
    const sym = (document.querySelector('#paper-stock-input').value || '').trim().toUpperCase();
    if (!sym) return;

    const isOpt = App.State.paperInstrument === 'OPTION';
    const btn = document.querySelector('#btn-paper-fetch-ltp');
    if (btn) btn.textContent = '⏳ Fetching…';

    try {
      if (App.State.paperInstrument === 'FUTURE') {
        await this.fetchFuturesSpec(sym, document.querySelector('#paper-fut-expiry-select')?.value || null);
      } else if (isOpt) {
        const optType = App.State.paperOptionType;
        const strikeVal = document.querySelector('#paper-strike-input')?.value;
        const strike = parseFloat(strikeVal) || 0;
        const expiry = document.querySelector('#paper-expiry-select')?.value || '';

        let qUrl = `/market/option-price?symbol=${encodeURIComponent(sym)}&option_type=${encodeURIComponent(optType)}`;
        if (strike > 0) {
          qUrl += `&strike=${strike}`;
        }
        if (expiry) {
          qUrl += `&expiry_date=${encodeURIComponent(expiry)}`;
        }

        const res = await fetch(qUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        // If strike was auto-calculated or corrected, update input
        if (data.strike_price) {
          const sIn = document.querySelector('#paper-strike-input');
          if (sIn && (!sIn.value || parseFloat(sIn.value) <= 0)) {
            sIn.value = data.strike_price;
          }
        }

        document.querySelector('#paper-price-input').value = data.premium.toFixed(2);
        this.updateDefaultTargetAndSl(data.premium);
        this.updateEstimatedCapital();

        // Populate Greeks Ribbon & Contract Analytics Deck
        const spotEl = document.querySelector('#greek-spot');
        const premEl = document.querySelector('#greek-premium');
        const lotCostEl = document.querySelector('#greek-lot-cost');
        const deltaEl = document.querySelector('#greek-delta');
        const thetaEl = document.querySelector('#greek-theta');
        const intrEl = document.querySelector('#greek-intrinsic');
        const timeEl = document.querySelector('#greek-time-val');

        const curLotSize = data.lot_size || App.State.paperLotSize || 1;
        const lotCost = (data.premium || 0) * curLotSize;

        if (spotEl) spotEl.textContent = App.Utils.money(data.spot_price);
        if (premEl) premEl.textContent = App.Utils.money(data.premium);
        if (lotCostEl) lotCostEl.textContent = App.Utils.money(lotCost);
        if (deltaEl) deltaEl.textContent = data.delta;
        if (thetaEl) thetaEl.textContent = data.theta;
        if (intrEl) intrEl.textContent = App.Utils.money(data.intrinsic);
        if (timeEl) timeEl.textContent = App.Utils.money(data.time_value);

        const titleEl = document.querySelector('#kite-sheet-symbol-title');
        if (titleEl) titleEl.textContent = data.symbol || sym;
        const subEl = document.querySelector('#kite-sheet-ltp-sub');
        if (subEl) subEl.textContent = `${data.source || 'Live Options'} · ${App.Utils.money(data.premium)}`;

        App.Utils.showStatus('#paper-order-status', `⚡ Live ${data.display_symbol} Premium: ${App.Utils.money(data.premium)} (${data.source})`, 'success');
      } else {
        const res = await fetch(`/market/ltp?symbol=${encodeURIComponent(sym)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();

        if (data.ltp && data.ltp > 0) {
          document.querySelector('#paper-price-input').value = data.ltp.toFixed(2);
          this.updateDefaultTargetAndSl(data.ltp);
          this.updateEstimatedCapital();
          const subEl = document.querySelector('#kite-sheet-ltp-sub');
          if (subEl) subEl.textContent = `${data.source || 'Market Feed'} · ${App.Utils.money(data.ltp)}`;
          if (data.source === 'Default Fallback') {
            App.Utils.showStatus('#paper-order-status', `Live feed unavailable for ${data.symbol}; using ${App.Utils.money(data.ltp)} fallback (you can adjust Price manually).`, 'error');
          } else {
            const changeSign = data.change >= 0 ? '+' : '';
            App.Utils.showStatus('#paper-order-status', `⚡ Live LTP for ${data.symbol}: ${App.Utils.money(data.ltp)} (${changeSign}${data.change_pct}% · ${data.source})`, 'success');
          }
        }
      }
    } catch (err) {
      App.Utils.showStatus('#paper-order-status', 'Price fetch error: ' + err.message, 'error');
    } finally {
      if (btn) btn.textContent = 'Live';
    }
  },

  updateDefaultTargetAndSl(entryPrice) {
    if (!entryPrice || entryPrice <= 0) return;
    const isBuy = App.State.paperSide === 'BUY';
    const isOpt = App.State.paperInstrument === 'OPTION';
    const isFut = App.State.paperInstrument === 'FUTURE';

    const targetPct = isOpt ? 0.50 : (isFut ? 0.02 : 0.05);
    const slPct = isOpt ? 0.30 : (isFut ? 0.01 : 0.02);

    const target = isBuy ? entryPrice * (1 + targetPct) : entryPrice * (1 - targetPct);
    const sl = isBuy ? entryPrice * (1 - slPct) : entryPrice * (1 + slPct);

    document.querySelector('#paper-target-input').value = target.toFixed(2);
    document.querySelector('#paper-sl-input').value = sl.toFixed(2);
  },

  async executeOrder() {
    const sym = (document.querySelector('#paper-stock-input').value || '').trim().toUpperCase();
    if (!sym) {
      App.Utils.showStatus('#paper-order-status', 'Please enter a valid stock or commodity symbol', 'error');
      return;
    }

    const isOpt = App.State.paperInstrument === 'OPTION';
    const isFut = App.State.paperInstrument === 'FUTURE';
    const price = parseFloat(document.querySelector('#paper-price-input').value || 0) || null;
    const target = parseFloat(document.querySelector('#paper-target-input').value || 0) || null;
    const sl = parseFloat(document.querySelector('#paper-sl-input').value || 0) || null;
    const strategy = document.querySelector('#paper-strategy-select').value;

    const payload = {
      symbol: sym,
      instrument_type: App.State.paperInstrument,
      side: App.State.paperSide,
      entry_price: price,
      target_price: target,
      stop_loss_price: sl,
      strategy: strategy,
    };

    if (isOpt) {
      const strike = parseFloat(document.querySelector('#paper-strike-input').value || 0);
      const expiry = document.querySelector('#paper-expiry-select').value;
      const lots = parseInt(document.querySelector('#paper-contracts-input').value || 1, 10);
      const lotSize = App.State.paperLotSize || 100;

      payload.option_type = App.State.paperOptionType;
      payload.strike_price = strike;
      payload.expiry_date = expiry;
      payload.contracts = lots;
      payload.lot_size = lotSize;
      payload.quantity = lots * lotSize;
    } else if (isFut) {
      const expiry = document.querySelector('#paper-fut-expiry-select')?.value || '';
      const lots = parseInt(document.querySelector('#paper-fut-contracts-input')?.value || 1, 10);
      const lotSize = App.State.paperLotSize || 1;
      payload.expiry_date = expiry || null;
      payload.contracts = lots;
      payload.lot_size = lotSize;
      payload.quantity = lots * lotSize;
    } else {
      payload.quantity = parseInt(document.querySelector('#paper-qty-input').value || 10, 10);
    }

    const btn = document.querySelector('#btn-paper-execute');
    const lbl = btn?.querySelector('.kite-swipe-label');
    if (btn) {
      btn.dataset.executing = '1';
      if (lbl) lbl.textContent = 'EXECUTING…';
    }

    try {
      const res = await fetch('/paper/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${res.status}`);
      }

      const data = await res.json();
      App.Utils.showStatus('#paper-order-status', `✅ Order filled! ${App.State.paperSide} ${data.display_symbol || sym} (${data.quantity} units) @ ${App.Utils.money(data.entry_price)}.`, 'success');
      this.loadData();
      if (window.innerWidth <= 960) {
        setTimeout(() => this.closeOrderSheet(), 700);
      }
    } catch (err) {
      App.Utils.showStatus('#paper-order-status', 'Order execution failed: ' + err.message, 'error');
    } finally {
      if (btn) {
        btn.dataset.executing = '0';
        const thumb = btn.querySelector('.kite-swipe-thumb');
        if (thumb) thumb.style.transform = 'translateX(0px)';
        if (lbl) {
          lbl.style.opacity = '1';
          const side = App.State.paperSide === 'SELL' ? 'SELL' : 'BUY';
          lbl.textContent = window.matchMedia('(max-width: 960px)').matches ? `SWIPE TO ${side}` : side;
        }
      }
    }
  },

  async closePosition(positionId) {
    if (!confirm(`Are you sure you want to square-off position #${positionId} at current live market quote?`)) return;

    try {
      const res = await fetch('/paper/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position_id: positionId, exit_reason: 'Manual Exit' }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${res.status}`);
      }

      const data = await res.json();
      App.Utils.showStatus('#paper-order-status', `Position closed! Realized P&L: ${App.Utils.money(data.pnl_amount)} (${App.Utils.formatPct(data.pnl_pct)})`, 'success');
      this.loadData();
    } catch (err) {
      alert('Failed to close position: ' + err.message);
    }
  },

  async resetPortfolio() {
    if (!confirm('⚠️ Reset virtual portfolio? This will clear all open & closed paper trades and restore balance to ₹10,00,000.')) return;

    try {
      const res = await fetch('/paper/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capital: 1000000.0 }),
      });

      if (!res.ok) throw new Error('Reset failed');
      this.loadData();
      App.Utils.showStatus('#paper-order-status', 'Portfolio reset to ₹10,00,000.00 successfully!', 'success');
    } catch (err) {
      alert('Reset failed: ' + err.message);
    }
  },

  async loadData() {
    await Promise.all([
      this.loadSummary(),
      this.loadPositions(),
      this.loadHistory(),
    ]);
  },

  async loadSummary() {
    try {
      const res = await fetch('/paper/summary');
      if (!res.ok) return;
      const s = await res.json();

      const eqEl = document.querySelector('#paper-total-equity');
      const cashEl = document.querySelector('#paper-cash-balance');
      const marginEl = document.querySelector('#paper-invested-amount');
      const openCntEl = document.querySelector('#paper-open-count');
      const uPnlEl = document.querySelector('#paper-unrealized-pnl');
      const uPctEl = document.querySelector('#paper-unrealized-pct');
      const rPnlEl = document.querySelector('#paper-realized-pnl');
      const winRateEl = document.querySelector('#paper-win-rate');
      const totPnlEl = document.querySelector('#paper-total-pnl');

      if (eqEl) eqEl.textContent = App.Utils.money(s.total_equity);
      if (cashEl) cashEl.textContent = App.Utils.money(s.cash_balance);
      const kiteAvailEl = document.querySelector('#kite-avail-cash');
      if (kiteAvailEl) kiteAvailEl.textContent = App.Utils.money(s.cash_balance);
      if (marginEl) marginEl.textContent = App.Utils.money(s.invested_amount ?? s.invested_margin);
      if (openCntEl) openCntEl.textContent = `${s.open_positions_count} active`;

      if (totPnlEl) {
        const sign = s.total_pnl > 0 ? '+' : '';
        totPnlEl.textContent = `${sign}${App.Utils.money(s.total_pnl)} (${App.Utils.formatPct(s.total_pnl_pct)})`;
        totPnlEl.className = s.total_pnl > 0 ? 'kpi-pnl-pos' : (s.total_pnl < 0 ? 'kpi-pnl-neg' : 'kpi-pnl-neutral');
      }

      if (uPnlEl) {
        const sign = s.unrealized_pnl > 0 ? '+' : '';
        uPnlEl.textContent = `${sign}${App.Utils.money(s.unrealized_pnl)}`;
        uPnlEl.className = `kite-pnl-main ${s.unrealized_pnl > 0 ? 'kpi-pnl-pos' : (s.unrealized_pnl < 0 ? 'kpi-pnl-neg' : 'kpi-pnl-neutral')}`;
      }

      if (uPctEl) {
        uPctEl.textContent = App.Utils.formatPct(s.unrealized_pnl_pct);
        uPctEl.className = `kite-pct-pill ${s.unrealized_pnl > 0 ? 'kpi-pnl-pos' : (s.unrealized_pnl < 0 ? 'kpi-pnl-neg' : '')}`;
      }

      if (rPnlEl) {
        const sign = s.realized_pnl > 0 ? '+' : '';
        rPnlEl.textContent = `${sign}${App.Utils.money(s.realized_pnl)}`;
        rPnlEl.className = `kite-pnl-main ${s.realized_pnl > 0 ? 'kpi-pnl-pos' : (s.realized_pnl < 0 ? 'kpi-pnl-neg' : 'kpi-pnl-neutral')}`;
      }

      if (winRateEl) {
        winRateEl.textContent = `Win: ${s.win_rate_pct.toFixed(1)}% · ${s.winning_trades}W/${s.losing_trades}L`;
      }

      const badgeOpen = document.querySelector('#badge-open-positions');
      const badgeHist = document.querySelector('#badge-history-trades');
      if (badgeOpen) badgeOpen.textContent = s.open_positions_count;
      if (badgeHist) badgeHist.textContent = s.total_trades;
    } catch (err) {
      console.debug('Summary fetch error:', err);
    }
  },

  async loadPositions() {
    try {
      const res = await fetch('/paper/positions');
      if (!res.ok) return;
      const positions = await res.json();
      this.cachedPositions = positions;
      this.renderPositionsTable(positions);
    } catch (err) {
      console.debug('Positions fetch error:', err);
    }
  },

  renderPositionsTable(positions) {
    const tbody = document.querySelector('#paper-positions-rows');
    if (!tbody) return;

    if (!positions || !positions.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">No open positions. Search any stock above or tap + Order.</td></tr>`;
      this._lastPositionsMap = {};
      return;
    }

    const prevMap = this._lastPositionsMap || {};
    const newMap = {};

    tbody.innerHTML = positions.map(pos => {
      const pnlCls = pos.unrealized_pnl > 0 ? 'positive' : (pos.unrealized_pnl < 0 ? 'negative' : '');
      const sideCls = pos.side.toLowerCase();
      const isOpt = pos.instrument_type === 'OPTION';
      const isFut = pos.instrument_type === 'FUTURE';
      const optTypeCls = pos.option_type ? (pos.option_type === 'CE' ? 'call' : 'put') : 'equity';

      const prevPrice = prevMap[pos.id];
      let flashClass = '';
      if (prevPrice !== undefined && prevPrice !== null) {
        if (pos.current_price > prevPrice) {
          flashClass = 'flash-price-up';
        } else if (pos.current_price < prevPrice) {
          flashClass = 'flash-price-down';
        }
      }
      newMap[pos.id] = pos.current_price;

      const qtyText = (isOpt || isFut)
        ? `Qty. ${pos.quantity} (${pos.contracts || 1}L)`
        : `Qty. ${pos.quantity}`;
      const typeLabel = isOpt ? (pos.option_type || 'OPT') : (isFut ? 'FUT' : 'CNC');
      const pnlSign = pos.unrealized_pnl > 0 ? '+' : '';

      return `<tr class="kite-row">
        <td class="kite-cell-inst">
          <div class="kite-row-top">
            <span class="kite-row-meta">${qtyText} · Avg. ${App.Utils.money(pos.entry_price)}</span>
            <span class="kite-mini-tag ${sideCls}">${pos.side} · ${typeLabel}</span>
          </div>
          <div class="kite-row-sym-line">
            <a class="kite-sym-link" target="_blank" rel="noopener noreferrer" href="https://in.tradingview.com/chart/?symbol=${encodeURIComponent(App.Utils.tvSymbol(pos.symbol))}">
              ${pos.display_symbol || pos.symbol}
            </a>
          </div>
          <div class="kite-row-tsl">
            <span>T: ${App.Utils.money(pos.target_price)}</span>
            <span>·</span>
            <span>SL: ${App.Utils.money(pos.stop_loss_price)}</span>
          </div>
        </td>
        <td class="kite-cell-ltp">
          <div class="kite-ltp-val ${flashClass}">LTP ${App.Utils.money(pos.current_price)}</div>
          <div class="kite-row-meta">Inv. ${App.Utils.money(pos.invested_amount)}</div>
        </td>
        <td class="kite-cell-pnl ${pnlCls}">
          <div class="kite-pnl-amt">${pnlSign}${App.Utils.money(pos.unrealized_pnl)}</div>
          <div class="kite-pnl-pct">${App.Utils.formatPct(pos.unrealized_pnl_pct)}</div>
        </td>
        <td class="kite-cell-act">
          <div class="kite-row-actions">
            <button type="button" class="kite-act-btn" onclick="App.Paper.openModifyModal(${pos.id})" title="Modify">Modify</button>
            <button type="button" class="kite-act-btn exit" onclick="App.Paper.closePosition(${pos.id})" title="Exit">Exit</button>
          </div>
        </td>
      </tr>`;
    }).join('');

    this._lastPositionsMap = newMap;
  },

  async loadHistory() {
    try {
      const res = await fetch('/paper/history');
      if (!res.ok) return;
      const history = await res.json();
      this.renderHistoryTable(history);
    } catch (err) {
      console.debug('History fetch error:', err);
    }
  },

  renderHistoryTable(history) {
    const tbody = document.querySelector('#paper-history-rows');
    if (!tbody) return;

    if (!history || !history.length) {
      tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">No closed trades yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = history.map(t => {
      const pnlCls = t.pnl_amount > 0 ? 'positive' : (t.pnl_amount < 0 ? 'negative' : '');
      const sideCls = t.side.toLowerCase();
      const isOpt = t.instrument_type === 'OPTION';
      const isFut = t.instrument_type === 'FUTURE';
      const typeLabel = isOpt ? (t.option_type || 'OPT') : (isFut ? 'FUT' : 'CNC');
      const exitDate = (t.exit_time || '').split(' ')[0];
      const pnlSign = t.pnl_amount > 0 ? '+' : '';

      return `<tr class="kite-row">
        <td class="kite-cell-inst">
          <div class="kite-row-top">
            <span class="kite-row-meta">Qty. ${t.quantity} · ${exitDate}</span>
            <span class="kite-mini-tag ${sideCls}">${t.side} · ${typeLabel}</span>
          </div>
          <div class="kite-row-sym-line">
            <a class="kite-sym-link" target="_blank" rel="noopener noreferrer" href="https://in.tradingview.com/chart/?symbol=${encodeURIComponent(App.Utils.tvSymbol(t.symbol))}">
              ${t.display_symbol || t.symbol}
            </a>
          </div>
          <div class="kite-row-meta">${t.exit_reason} · ${t.holding_duration}</div>
        </td>
        <td class="kite-cell-ltp">
          <div class="kite-ltp-val">${App.Utils.money(t.entry_price)} → ${App.Utils.money(t.exit_price)}</div>
        </td>
        <td class="kite-cell-pnl ${pnlCls}">
          <div class="kite-pnl-amt">${pnlSign}${App.Utils.money(t.pnl_amount)}</div>
          <div class="kite-pnl-pct">${App.Utils.formatPct(t.pnl_pct)}</div>
        </td>
        <td class="kite-cell-act">
          <button type="button" class="kite-act-btn exit" onclick="App.Paper.deleteHistoryTrade(${t.id})" title="Delete">Delete</button>
        </td>
      </tr>`;
    }).join('');
  },

  async deleteHistoryTrade(tradeId) {
    if (!confirm(`Are you sure you want to remove trade #${tradeId} from your history journal?`)) return;

    try {
      const res = await fetch(`/paper/trades/${tradeId}`, {
        method: 'DELETE',
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${res.status}`);
      }

      await this.loadHistory();
      await this.loadSummary();
    } catch (err) {
      alert('Failed to delete trade: ' + err.message);
    }
  },

  initSubtabs() {
    const tabPos = document.querySelector('#paper-tab-positions');
    const tabHist = document.querySelector('#paper-tab-history');
    const viewPos = document.querySelector('#paper-view-positions');
    const viewHist = document.querySelector('#paper-view-history');
    const posPnlRow = document.querySelector('#kite-pos-pnl-row');
    const histPnlRow = document.querySelector('#kite-hist-pnl-row');

    if (tabPos && tabHist && viewPos && viewHist) {
      tabPos.addEventListener('click', () => {
        tabPos.classList.add('active');
        tabHist.classList.remove('active');
        viewPos.style.display = 'block';
        viewHist.style.display = 'none';
        if (posPnlRow) posPnlRow.style.display = 'flex';
        if (histPnlRow) histPnlRow.style.display = 'none';
      });

      tabHist.addEventListener('click', () => {
        tabHist.classList.add('active');
        tabPos.classList.remove('active');
        viewHist.style.display = 'block';
        viewPos.style.display = 'none';
        if (posPnlRow) posPnlRow.style.display = 'none';
        if (histPnlRow) histPnlRow.style.display = 'flex';
      });
    }
  },

  prefillOrder(symbol, price, strategy, instType = null, side = null) {
    App.Router.switchTab('paper');
    const cleanSym = App.Utils.cleanMarketSymbol(symbol);
    const resolvedInst = instType || (App.Utils.isMcxSymbol(cleanSym) ? 'FUTURE' : 'EQUITY');

    if (side === 'BUY' || side === 'SELL') {
      const sideBtn = document.querySelector(side === 'SELL' ? '#btn-order-side-sell' : '#btn-order-side-buy');
      if (sideBtn) sideBtn.click();
    }

    const stockInput = document.querySelector('#paper-stock-input');
    const priceInput = document.querySelector('#paper-price-input');
    const stratSelect = document.querySelector('#paper-strategy-select');

    if (stockInput) stockInput.value = cleanSym;
    if (priceInput && price > 0) priceInput.value = Number(price).toFixed(2);
    if (stratSelect && strategy) {
      for (let opt of stratSelect.options) {
        if (opt.value.toLowerCase().includes(strategy.toLowerCase()) || strategy.toLowerCase().includes(opt.value.toLowerCase())) {
          stratSelect.value = opt.value;
          break;
        }
      }
    }

    this.switchInstrument(resolvedInst, { skipFetch: true, preservePrice: Boolean(price && price > 0) });
    this.updateDefaultTargetAndSl(price);
    this.updateEstimatedCapital();
    this.openOrderSheet(cleanSym, { preservePrice: Boolean(price && price > 0), triggerFetch: true, forceSame: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  openModifyModal(positionId) {
    const pos = (this.cachedPositions || []).find(p => p.id === positionId);
    if (!pos) {
      this.loadPositions().then(() => {
        const p2 = (this.cachedPositions || []).find(p => p.id === positionId);
        if (p2) this.populateAndShowModifyModal(p2);
      });
      return;
    }
    this.populateAndShowModifyModal(pos);
  },

  populateAndShowModifyModal(pos) {
    this.activeModPos = pos;
    const isLotBased = pos.instrument_type === 'OPTION' || pos.instrument_type === 'FUTURE';

    // Header context
    const symEl = document.querySelector('#mod-pos-symbol');
    const typeEl = document.querySelector('#mod-pos-type');
    const entryEl = document.querySelector('#mod-pos-entry');
    const curEl = document.querySelector('#mod-pos-current');
    const idEl = document.querySelector('#mod-pos-id');

    if (symEl) symEl.textContent = pos.display_symbol || pos.symbol;
    if (typeEl) typeEl.textContent = `${pos.instrument_type} (${pos.side})`;
    if (entryEl) entryEl.textContent = App.Utils.money(pos.entry_price);
    if (curEl) curEl.textContent = App.Utils.money(pos.current_price);
    if (idEl) idEl.value = pos.id;

    // Quantity / Lots inputs & chips
    const labelQty = document.querySelector('#mod-label-qty');
    const inputQty = document.querySelector('#mod-input-qty');
    const lotHint = document.querySelector('#mod-lot-hint');
    const quickChips = document.querySelector('#mod-qty-quick-chips');

    if (isLotBased) {
      if (labelQty) labelQty.textContent = 'Number of Lots';
      if (inputQty) inputQty.value = pos.contracts || Math.max(1, Math.round(pos.quantity / (pos.lot_size || 1)));
      if (lotHint) {
        lotHint.style.display = 'inline-block';
        lotHint.textContent = `Lot Size: ${pos.lot_size || 1}`;
      }
      if (quickChips) {
        quickChips.innerHTML = `
          <button type="button" class="btn-qty-chip" onclick="App.Paper.setModQty(1)">1L</button>
          <button type="button" class="btn-qty-chip" onclick="App.Paper.setModQty(2)">2L</button>
          <button type="button" class="btn-qty-chip" onclick="App.Paper.setModQty(5)">5L</button>
          <button type="button" class="btn-qty-chip" onclick="App.Paper.setModQty(10)">10L</button>
        `;
      }
    } else {
      if (labelQty) labelQty.textContent = 'Quantity (Shares)';
      if (inputQty) inputQty.value = pos.quantity;
      if (lotHint) lotHint.style.display = 'none';
      if (quickChips) {
        quickChips.innerHTML = `
          <button type="button" class="btn-qty-chip" onclick="App.Paper.adjustModQty(5)">+5</button>
          <button type="button" class="btn-qty-chip" onclick="App.Paper.adjustModQty(10)">+10</button>
          <button type="button" class="btn-qty-chip" onclick="App.Paper.adjustModQty(25)">+25</button>
          <button type="button" class="btn-qty-chip" onclick="App.Paper.adjustModQty(50)">+50</button>
        `;
      }
    }

    // Target, SL, Notes
    const inputTarget = document.querySelector('#mod-input-target');
    const inputSl = document.querySelector('#mod-input-sl');
    const inputNotes = document.querySelector('#mod-input-notes');
    const statusBox = document.querySelector('#mod-order-status');

    if (inputTarget) inputTarget.value = pos.target_price ? Number(pos.target_price).toFixed(2) : '';
    if (inputSl) inputSl.value = pos.stop_loss_price ? Number(pos.stop_loss_price).toFixed(2) : '';
    if (inputNotes) inputNotes.value = pos.notes || '';
    if (statusBox) statusBox.style.display = 'none';

    this.updateModCalculations();

    const modal = document.querySelector('#modal-modify-order');
    if (modal) modal.style.display = 'flex';
  },

  closeModifyModal() {
    const modal = document.querySelector('#modal-modify-order');
    if (modal) modal.style.display = 'none';
    this.activeModPos = null;
  },

  setModQty(val) {
    const inputQty = document.querySelector('#mod-input-qty');
    if (inputQty) {
      inputQty.value = val;
      this.updateModCalculations();
    }
  },

  adjustModQty(delta) {
    const inputQty = document.querySelector('#mod-input-qty');
    if (inputQty) {
      const cur = parseInt(inputQty.value, 10) || 0;
      inputQty.value = Math.max(1, cur + delta);
      this.updateModCalculations();
    }
  },

  applyModTargetPct(pct) {
    if (!this.activeModPos) return;
    const base = this.activeModPos.entry_price || this.activeModPos.current_price;
    const target = base * (1 + pct / 100);
    const inputTarget = document.querySelector('#mod-input-target');
    if (inputTarget) {
      inputTarget.value = target.toFixed(2);
      this.updateModCalculations();
    }
  },

  applyModSlPct(pct) {
    if (!this.activeModPos) return;
    const base = this.activeModPos.entry_price || this.activeModPos.current_price;
    const sl = base * (1 + pct / 100);
    const inputSl = document.querySelector('#mod-input-sl');
    if (inputSl) {
      inputSl.value = sl.toFixed(2);
      this.updateModCalculations();
    }
  },

  updateModCalculations() {
    if (!this.activeModPos) return;
    const pos = this.activeModPos;
    const isFut = pos.instrument_type === 'FUTURE';
    const isLotBased = pos.instrument_type === 'OPTION' || isFut;
    const lotSize = pos.lot_size || 1;
    const entryPrice = pos.entry_price;
    const marginMult = isFut ? 0.05 : 1.0;

    const inputQty = document.querySelector('#mod-input-qty');
    const inputTarget = document.querySelector('#mod-input-target');
    const inputSl = document.querySelector('#mod-input-sl');
    const capImpactEl = document.querySelector('#mod-capital-impact');
    const rrValEl = document.querySelector('#mod-rr-value');
    const riskValEl = document.querySelector('#mod-risk-val');
    const rewardValEl = document.querySelector('#mod-reward-val');

    const qtyVal = parseInt(inputQty?.value, 10) || 0;
    const targetVal = parseFloat(inputTarget?.value) || 0;
    const slVal = parseFloat(inputSl?.value) || 0;

    // 1. Margin impact preview
    const oldQty = pos.quantity;
    const newQty = isLotBased ? qtyVal * lotSize : qtyVal;
    const qtyDiff = newQty - oldQty;
    const costDiff = qtyDiff * entryPrice * marginMult;

    if (capImpactEl) {
      if (qtyDiff > 0) {
        capImpactEl.innerHTML = `<span style="color: #b45309; font-weight: 600;">⚠️ Sizing Up: Additional Margin Required: ${App.Utils.money(costDiff)}</span>`;
      } else if (qtyDiff < 0) {
        capImpactEl.innerHTML = `<span style="color: #10b981; font-weight: 600;">✓ Sizing Down: Margin to be Credited: ${App.Utils.money(Math.abs(costDiff))}</span>`;
      } else {
        capImpactEl.innerHTML = `<span style="color: #78716c;">Position size unchanged (${newQty} units)</span>`;
      }
    }

    // 2. Risk to Reward indicator
    if (targetVal > 0 && slVal > 0 && entryPrice > 0) {
      const riskPerUnit = Math.abs(entryPrice - slVal);
      const rewardPerUnit = Math.abs(targetVal - entryPrice);
      const totalRisk = riskPerUnit * (newQty || 1);
      const totalReward = rewardPerUnit * (newQty || 1);

      if (riskValEl) riskValEl.textContent = `Risk: ${App.Utils.money(totalRisk)}`;
      if (rewardValEl) rewardValEl.textContent = `Reward: ${App.Utils.money(totalReward)}`;

      if (rrValEl) {
        if (riskPerUnit > 0) {
          const ratio = (rewardPerUnit / riskPerUnit).toFixed(2);
          rrValEl.textContent = `1 : ${ratio}`;
          rrValEl.style.color = ratio >= 2 ? '#10b981' : (ratio >= 1.5 ? '#b45309' : '#ef4444');
        } else {
          rrValEl.textContent = '—';
        }
      }
    } else {
      if (rrValEl) rrValEl.textContent = '—';
      if (riskValEl) riskValEl.textContent = 'Risk: —';
      if (rewardValEl) rewardValEl.textContent = 'Reward: —';
    }
  },

  async submitModifyOrder() {
    if (!this.activeModPos) return;
    const pos = this.activeModPos;
    const isLotBased = pos.instrument_type === 'OPTION' || pos.instrument_type === 'FUTURE';

    const inputQty = document.querySelector('#mod-input-qty');
    const inputTarget = document.querySelector('#mod-input-target');
    const inputSl = document.querySelector('#mod-input-sl');
    const inputNotes = document.querySelector('#mod-input-notes');
    const statusBox = document.querySelector('#mod-order-status');
    const submitBtn = document.querySelector('#btn-submit-modify-order');

    const qtyVal = parseInt(inputQty?.value, 10);
    const targetVal = parseFloat(inputTarget?.value) || null;
    const slVal = parseFloat(inputSl?.value) || null;
    const notesVal = inputNotes?.value || '';

    if (!qtyVal || qtyVal <= 0) {
      App.Utils.showStatus('#mod-order-status', 'Quantity must be at least 1', 'error');
      return;
    }

    const payload = {
      position_id: pos.id,
      target_price: targetVal,
      stop_loss_price: slVal,
      notes: notesVal,
    };

    if (isLotBased) {
      payload.contracts = qtyVal;
    } else {
      payload.quantity = qtyVal;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = '<span>⏳ Saving...</span>';
    }

    try {
      const res = await fetch('/paper/modify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${res.status}`);
      }

      const data = await res.json();
      this.closeModifyModal();
      App.Utils.showStatus('#paper-order-status', `Position #${pos.id} (${pos.display_symbol || pos.symbol}) updated successfully!`, 'success');
      this.loadData();
    } catch (err) {
      App.Utils.showStatus('#mod-order-status', 'Modification failed: ' + err.message, 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>💾 Update Order</span>';
      }
    }
  },
};

// =====================================================================
// 7. Strategy Tester & Quantitative Backtest Engine Module
// =====================================================================
App.Backtester = {
  _initialized: false,
  _currentTrades: [],
  _selectedTradeIndex: 0,
  _activeStrategy: 'RB_KnoxDiv',
  _activePeriod: '1y',

  init() {
    if (this._initialized) return;
    this._initialized = true;

    // Strategy selector pills
    document.querySelectorAll('#backtest-strategy-group .pill').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#backtest-strategy-group .pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this._activeStrategy = btn.dataset.strategy || 'RB_KnoxDiv';
        this.runBacktest();
      });
    });

    // Time Horizon period pills
    document.querySelectorAll('#backtest-period-group .pill').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#backtest-period-group .pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this._activePeriod = btn.dataset.period || '1y';

        // Clear custom date inputs so preset period is cleanly used
        const sInput = document.querySelector('#backtest-start-date');
        const eInput = document.querySelector('#backtest-end-date');
        if (sInput) sInput.value = '';
        if (eInput) eInput.value = '';

        this.runBacktest();
      });
    });

    // Custom Date Range inputs -> de-activate period pills & auto re-run
    const startDateInput = document.querySelector('#backtest-start-date');
    const endDateInput = document.querySelector('#backtest-end-date');
    if (startDateInput) {
      startDateInput.addEventListener('change', () => {
        document.querySelectorAll('#backtest-period-group .pill').forEach(b => b.classList.remove('active'));
        this.runBacktest();
      });
    }
    if (endDateInput) {
      endDateInput.addEventListener('change', () => {
        document.querySelectorAll('#backtest-period-group .pill').forEach(b => b.classList.remove('active'));
        this.runBacktest();
      });
    }

    // Universe/Watchlist dropdown change -> populate stock dropdown & reset specific stock
    const univSelect = document.querySelector('#backtest-universe-select');
    const stockSelect = document.querySelector('#backtest-stock-select');
    const customInput = document.querySelector('#backtest-custom-input');

    if (univSelect) {
      univSelect.addEventListener('change', () => {
        if (customInput) customInput.value = '';
        if (stockSelect) stockSelect.value = '';
        this.populateStockSelect(univSelect.value);
        this.runBacktest();
      });
    }

    // Specific stock dropdown change -> clear custom input & auto-run
    if (stockSelect) {
      stockSelect.addEventListener('change', () => {
        if (customInput) customInput.value = '';
        this.runBacktest();
      });
    }

    // Input on custom ticker -> clear stock select
    if (customInput) {
      customInput.addEventListener('input', () => {
        if (stockSelect) stockSelect.value = '';
      });
      customInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.runBacktest();
        }
      });
    }

    // Direction change -> auto re-run
    const directionSelect = document.querySelector('#backtest-direction-select');
    if (directionSelect) {
      directionSelect.addEventListener('change', () => {
        this.runBacktest();
      });
    }

    this.populateUniverseSelect();
    this.populateStockSelect('');
  },

  clearDateRange() {
    const startDateInput = document.querySelector('#backtest-start-date');
    const endDateInput = document.querySelector('#backtest-end-date');
    if (startDateInput) startDateInput.value = '';
    if (endDateInput) endDateInput.value = '';

    this._activePeriod = '1y';
    document.querySelectorAll('#backtest-period-group .pill').forEach(b => {
      b.classList.toggle('active', b.dataset.period === '1y');
    });
    this.runBacktest();
  },



  initOnce() {
    this.init();
    this.populateUniverseSelect();
  },

  populateUniverseSelect() {
    const select = document.querySelector('#backtest-universe-select');
    if (!select) return;

    let html = `
      <option value="">All Universes (Combined)</option>
      <option value="Nifty50">Nifty 50 Index</option>
    `;



    const customLists = App.State.customWatchlists || [];
    if (customLists.length) {
      html += `<optgroup label="⭐ Your Custom Watchlists">`;
      customLists.forEach(cw => {
        html += `<option value="custom:${cw.name}">⭐ ${cw.name} (${(cw.symbols || []).length} Stocks)</option>`;
      });
      html += `</optgroup>`;
    }

    select.innerHTML = html;
  },

  async populateStockSelect(universe) {
    const stockSelect = document.querySelector('#backtest-stock-select');
    if (!stockSelect) return;

    let symbols = [];

    if (universe && universe.startsWith('custom:')) {
      const customName = universe.replace('custom:', '').trim();
      const found = (App.State.customWatchlists || []).find(w => w.name === customName);
      if (found && found.symbols && found.symbols.length) {
        symbols = found.symbols;
      }
    } else if (universe) {
      symbols = (App.State.universeSymbols || [])
        .filter(s => {
          const list = Array.isArray(s.membership) ? s.membership : (Array.isArray(s.indices) ? s.indices : []);
          return list.includes(universe);
        })
        .map(s => s.symbol);
    }

    if (!symbols.length) {
      symbols = (App.State.universeSymbols || []).map(s => s.symbol);
    }

    const uniqueSymbols = Array.from(new Set(symbols)).sort();

    stockSelect.innerHTML = `
      <option value="">-- All Stocks in Watchlist (${uniqueSymbols.length}) --</option>
      ${uniqueSymbols.map(s => `<option value="${s}">${s}</option>`).join('')}
    `;
  },

  quickPickStock(symbol) {
    const customInput = document.querySelector('#backtest-custom-input');
    const stockSelect = document.querySelector('#backtest-stock-select');
    if (stockSelect) stockSelect.value = '';
    if (customInput) customInput.value = symbol;
    this.runBacktest();
  },

  quickPickUniverse(univName) {
    const univSelect = document.querySelector('#backtest-universe-select');
    const stockSelect = document.querySelector('#backtest-stock-select');
    const customInput = document.querySelector('#backtest-custom-input');
    if (stockSelect) stockSelect.value = '';
    if (customInput) customInput.value = '';

    if (univSelect) {
      const match = Array.from(univSelect.options).find(o => o.value.includes(univName) || o.text.includes(univName));
      if (match) {
        univSelect.value = match.value;
        this.populateStockSelect(match.value);
      }
    }
    this.runBacktest();
  },


  async runBacktest() {
    this._ohlcCache = {};
    const univSelect = document.querySelector('#backtest-universe-select');
    const stockSelect = document.querySelector('#backtest-stock-select');
    const customInput = document.querySelector('#backtest-custom-input');

    const targetInput = document.querySelector('#backtest-target-pct');
    const stopLossInput = document.querySelector('#backtest-stoploss-pct');
    const directionSelect = document.querySelector('#backtest-direction-select');

    const customTicker = customInput ? customInput.value.trim().toUpperCase() : '';
    const selectedStock = stockSelect ? stockSelect.value.trim().toUpperCase() : '';
    const symbolToTest = customTicker || selectedStock || null;

    const universe = (univSelect && !symbolToTest) ? univSelect.value : null;
    const strategy = this._activeStrategy || 'RB_KnoxDiv';

    const targetPct = targetInput ? parseFloat(targetInput.value) || 5.0 : 5.0;
    const stopLossPct = stopLossInput ? parseFloat(stopLossInput.value) || 3.0 : 3.0;
    const signalType = directionSelect ? directionSelect.value || null : null;

    const runBtn = document.querySelector('#btn-run-backtest');
    const tradesList = document.querySelector('#backtest-trades-list');
    const tradesCount = document.querySelector('#backtest-trades-count');
    const universeBadge = document.querySelector('#bt-universe-badge');

    if (runBtn) {
      runBtn.disabled = true;
      runBtn.innerHTML = `<span>⏳ Simulating Trades...</span>`;
    }

    if (tradesList) {
      tradesList.innerHTML = `
        <div class="empty-cell" style="padding: 40px 15px; text-align: center;">
          <div class="pulse-dot" style="margin: 0 auto 12px auto;"></div>
          <p style="color: #a5b4fc;">Simulating strategy across historical OHLC candles...</p>
        </div>
      `;
    }

    try {
      const startDateInput = document.querySelector('#backtest-start-date');
      const endDateInput = document.querySelector('#backtest-end-date');
      const startDate = startDateInput ? startDateInput.value.trim() || null : null;
      const endDate = endDateInput ? endDateInput.value.trim() || null : null;
      const period = this._activePeriod || '1y';

      const payload = {
        symbol: symbolToTest,
        index: universe,
        strategy: strategy,
        target_pct: targetPct,
        stop_loss_pct: stopLossPct,
        signal_type: signalType,
        period: period,
        start_date: startDate,
        end_date: endDate,
      };


      const res = await fetch('/backtest/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });


      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      this._currentTrades = data.trades || [];
      App.State.backtestSummary = data.summary;

      // Update KPI Banner
      const s = data.summary || {};
      const elTotal = document.querySelector('#bt-kpi-total-trades');
      const elWin = document.querySelector('#bt-kpi-win-rate');
      const elWinSub = document.querySelector('#bt-kpi-win-sub');
      const elPF = document.querySelector('#bt-kpi-profit-factor');
      const elNet = document.querySelector('#bt-kpi-net-return');
      const elDD = document.querySelector('#bt-kpi-max-drawdown');
      const elDays = document.querySelector('#bt-kpi-avg-days');

      if (elTotal) elTotal.textContent = s.total_trades || 0;
      if (elWin) {
        const wr = s.win_rate_pct !== undefined ? s.win_rate_pct : 0;
        elWin.textContent = `${wr.toFixed(1)}%`;
        elWin.style.color = wr >= 55 ? '#10b981' : (wr >= 45 ? '#f59e0b' : '#f43f5e');
      }
      if (elWinSub) elWinSub.textContent = `${s.winning_trades || 0}W / ${s.losing_trades || 0}L`;
      if (elPF) {
        const pf = s.profit_factor !== undefined ? s.profit_factor : 0;
        elPF.textContent = pf.toFixed(2);
        elPF.style.color = pf >= 1.5 ? '#10b981' : (pf >= 1.0 ? '#f59e0b' : '#f43f5e');
      }
      if (elNet) {
        const nr = s.net_return_pct !== undefined ? s.net_return_pct : 0;
        elNet.textContent = `${nr >= 0 ? '+' : ''}${nr.toFixed(1)}%`;
        elNet.style.color = nr >= 0 ? '#10b981' : '#f43f5e';
      }
      if (elDD) elDD.textContent = `${(s.max_drawdown_pct || 0).toFixed(1)}%`;
      if (elDays) elDays.textContent = `${(s.avg_holding_days || 0).toFixed(1)} days`;

      if (tradesCount) tradesCount.textContent = `${this._currentTrades.length} trades`;
      if (universeBadge) universeBadge.textContent = `${s.universe || 'Completed'} (${data.execution_time_ms}ms)`;

      // Render Trade Cards
      if (!this._currentTrades.length) {
        if (tradesList) {
          tradesList.innerHTML = `<div class="empty-cell" style="padding: 40px 15px; text-align: center; color: #64748b;">No trades triggered matching the selected strategy and filter parameters.</div>`;
        }
        this.renderEmptyDiagnostic();
      } else {
        if (tradesList) {
          tradesList.innerHTML = this._currentTrades.map((t, idx) => {
            const isWin = t.outcome === 'WIN';
            const isBuy = t.signal_type.toLowerCase() === 'buy';
            const pnlFormatted = `${t.pnl_pct >= 0 ? '+' : ''}${t.pnl_pct.toFixed(2)}%`;
            return `
              <div class="article-list-item ${idx === 0 ? 'selected' : ''}" id="bt-trade-item-${idx}" onclick="App.Backtester.selectTrade(${idx})">
                <div class="item-meta">
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <strong class="bt-ledger-sym">${t.symbol}</strong>
                    <span class="badge ${isBuy ? 'badge-bullish' : 'badge-bearish'}">${isBuy ? 'BUY' : 'SELL'}</span>
                  </div>
                  <span class="badge ${isWin ? 'badge-bullish' : 'badge-bearish'} bt-ledger-pnl">${pnlFormatted}</span>
                </div>
                <div class="bt-ledger-meta">
                  <span>${t.strategy} • ${t.exit_reason}</span>
                  <span class="bt-ledger-date">${t.entry_date}</span>
                </div>
              </div>
            `;
          }).join('');
        }

        // Auto-select first trade without jumping away from the summary KPIs
        this.selectTrade(0, false);
      }

      // Also render Analytics Tab
      this.renderAnalyticsTab(s);

    } catch (err) {
      if (tradesList) {
        tradesList.innerHTML = `<div class="empty-cell" style="padding: 40px 15px; text-align: center; color: #f43f5e;">Backtest failed: ${err.message}</div>`;
      }
    } finally {
      if (runBtn) {
        runBtn.disabled = false;
        runBtn.innerHTML = `<span>Run Test</span>`;
      }
    }
  },

  toggleFilters(forceOpen) {
    const drawer = document.querySelector('#bt-filters-drawer');
    const btn = document.querySelector('#btn-bt-filters');
    if (!drawer) return;
    const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : (drawer.style.display === 'none');
    drawer.style.display = shouldOpen ? 'flex' : 'none';
    if (btn) btn.classList.toggle('active', shouldOpen);
  },

  selectTrade(idx, shouldScroll = true) {
    this._selectedTradeIndex = idx;
    const trades = this._currentTrades || [];
    const t = trades[idx];
    if (!t) return;

    document.querySelectorAll('#backtest-trades-list .article-list-item').forEach(el => el.classList.remove('selected'));
    const selectedEl = document.querySelector(`#bt-trade-item-${idx}`);
    if (selectedEl) selectedEl.classList.add('selected');

    if (shouldScroll && window.innerWidth <= 900) {
      const insp = document.querySelector('.bt-inspector-clean');
      if (insp) insp.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }


    const diagView = document.querySelector('#bt-selected-trade-view');
    const titleEl = document.querySelector('#bt-inspect-title');
    const subEl = document.querySelector('#bt-inspect-sub');

    if (titleEl) titleEl.textContent = `${t.symbol} • ${t.strategy} (${t.signal_type.toUpperCase()})`;
    if (subEl) subEl.textContent = `Entry: ${t.entry_date} @ ₹${t.entry_price.toFixed(2)} → Exit: ${t.exit_date} @ ₹${t.exit_price.toFixed(2)}`;

    const isWin = t.outcome === 'WIN';
    const isBuy = t.signal_type.toLowerCase() === 'buy';

    if (diagView) {
      diagView.innerHTML = `
        <!-- Minimalist Visual Timeline -->
        <div class="inspect-timeline">
          <div class="timeline-step">
            <div class="step-circle done">✓</div>
            <div class="step-name">Signal</div>
            <div class="bt-step-date">${t.signal_date}</div>
          </div>
          <div class="timeline-connector"></div>
          <div class="timeline-step">
            <div class="step-circle done">✓</div>
            <div class="step-name">Confirmed</div>
            <div class="bt-step-date">Next Day</div>
          </div>
          <div class="timeline-connector"></div>
          <div class="timeline-step">
            <div class="step-circle done">₹</div>
            <div class="step-name">Open</div>
            <div class="bt-step-date">${t.entry_date}</div>
          </div>
          <div class="timeline-connector"></div>
          <div class="timeline-step">
            <div class="step-circle ${isWin ? 'bt-step-win' : 'bt-step-loss'}">${isWin ? '🎯' : '🛑'}</div>
            <div class="step-name ${isWin ? 'bt-val-win' : 'bt-val-loss'}">${t.exit_reason}</div>
            <div class="bt-step-date">${t.exit_date}</div>
          </div>
        </div>

        <!-- 3 Performance Metric Cards -->
        <div class="bt-diag-grid">
          <div class="bt-diag-card">
            <div class="bt-diag-label">OUTCOME</div>
            <div class="bt-diag-val ${isWin ? 'bt-val-win' : 'bt-val-loss'}">${t.outcome}</div>
            <div class="bt-diag-sub">${t.exit_reason}</div>
          </div>
          <div class="bt-diag-card">
            <div class="bt-diag-label">NET RETURN</div>
            <div class="bt-diag-val ${isWin ? 'bt-val-win' : 'bt-val-loss'}">${t.pnl_pct >= 0 ? '+' : ''}${t.pnl_pct.toFixed(2)}%</div>
            <div class="bt-diag-sub">₹${(t.pnl_amount >= 0 ? '+' : '')}${t.pnl_amount.toFixed(2)} / share</div>
          </div>
          <div class="bt-diag-card">
            <div class="bt-diag-label">HOLDING TIME</div>
            <div class="bt-diag-val bt-val-accent">${t.holding_days} Days</div>
            <div class="bt-diag-sub">${t.entry_date} to ${t.exit_date}</div>
          </div>
        </div>

        <!-- Execution Levels Table -->
        <div class="bt-exec-card">
          <h5 class="bt-exec-title">Price Execution Levels</h5>
          <div class="bt-exec-grid">
            <div><span class="bt-exec-lbl">Entry Price:</span> <strong class="bt-exec-strong">₹${t.entry_price.toFixed(2)}</strong></div>
            <div><span class="bt-exec-lbl">Exit Price:</span> <strong class="bt-exec-strong">₹${t.exit_price.toFixed(2)}</strong></div>
            <div><span class="bt-exec-lbl">Target Level:</span> <strong class="bt-val-win">₹${(t.target_price || 0).toFixed(2)}</strong></div>
            <div><span class="bt-exec-lbl">Stop Loss Level:</span> <strong class="bt-val-loss">₹${(t.stop_loss_price || 0).toFixed(2)}</strong></div>
            <div><span class="bt-exec-lbl">Signal Date:</span> <span class="bt-exec-muted">${t.signal_date}</span></div>
            <div><span class="bt-exec-lbl">Confirmation:</span> <span class="bt-val-win bt-exec-bold">✅ Verified Next Day</span></div>
          </div>
        </div>

        <!-- 1-Click Bridge Actions -->
        <div class="bt-diag-actions">
          <button type="button" class="btn-subtle bt-btn-chart" onclick="App.Backtester.switchInspectorTab('chart')">
            🕯️ View Exact Candle Chart
          </button>
          <button type="button" class="btn-subtle" onclick="App.Backtester.openTradingViewWithDate()">
            📈 Open on TradingView (Alt+G Date Copied) ↗
          </button>
          <button type="button" class="btn-subtle" onclick="App.Backtester.sendToPaperTrading('${t.symbol}', '${t.signal_type}', ${t.entry_price}, ${t.target_price || 0}, ${t.stop_loss_price || 0})">
            💼 Place Paper Trade
          </button>
          <button type="button" class="btn-subtle" onclick="App.Backtester.sendToNewsAnalyzer('${t.symbol}')">
            📰 AI News Sentiment
          </button>
          <a href="https://www.screener.in/company/${encodeURIComponent(App.Utils.screenerSymbol(t.symbol))}/consolidated/" target="_blank" class="btn-subtle bt-btn-link">
            📊 Screener.in ↗
          </a>
        </div>
      `;
    }

    // If currently on chart tab, refresh chart to this trade
    if (this._activeInspectorTab === 'chart') {
      this.renderCandleChart();
    }
  },

  switchInspectorTab(tab) {
    this._activeInspectorTab = tab;
    document.querySelectorAll('.terminal-header-bar .term-pill').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.term-tab-pane').forEach(p => (p.style.display = 'none'));

    const btn = document.querySelector(`#btn-bt-tab-${tab}`);
    const pane = document.querySelector(`#bt-pane-${tab}`);
    if (btn) btn.classList.add('active');
    if (pane) pane.style.display = 'block';

    if (tab === 'chart') {
      this.renderCandleChart();
    }
  },

  async renderCandleChart() {
    const trades = this._currentTrades || [];
    const t = trades[this._selectedTradeIndex];
    if (!t) return;

    const reqId = (this._chartReqId = (this._chartReqId || 0) + 1);
    const titleEl = document.querySelector('#bt-chart-trade-title');
    const badgeEl = document.querySelector('#bt-chart-trade-badge');
    const loadingEl = document.querySelector('#bt-chart-loading');
    const container = document.querySelector('#bt-trade-chart-container');

    const isBuy = t.signal_type.toLowerCase() === 'buy';
    const is30m = Boolean(
      (t.strategy && (t.strategy.includes('30min') || t.strategy.toUpperCase().includes('30M'))) ||
      (t.entry_date && t.entry_date.includes(' '))
    );

    if (titleEl) {
      titleEl.innerHTML = `<strong>${t.symbol}</strong> • ${t.strategy} <span style="color: #94a3b8; font-weight: normal; font-size: 0.8rem;">(Entry: ${t.entry_date} @ ₹${t.entry_price.toFixed(2)})</span>`;
    }
    if (badgeEl) {
      badgeEl.className = `badge ${isBuy ? 'badge-bullish' : 'badge-bearish'}`;
      badgeEl.textContent = isBuy ? 'BUY' : 'SELL';
    }

    if (loadingEl) {
      loadingEl.innerHTML = `<span style="color: #78716c; font-size: 0.85rem;">Loading historical candles & trade markers...</span>`;
      loadingEl.style.display = 'flex';
    }

    try {
      await App.Utils.ensureLightweightCharts();
      if (reqId !== this._chartReqId) return;

      if (!this._ohlcCache) this._ohlcCache = {};

      let period = is30m ? '60d' : (this._activePeriod || '1y');
      if (!is30m && t.signal_date) {
        const sigYearMs = Date.now() - new Date(t.signal_date.substring(0, 10)).getTime();
        const daysAgo = sigYearMs / 86400000;
        if (daysAgo > 1800) period = 'max';
        else if (daysAgo > 1080 && !['5y', '10y', 'max'].includes(period)) period = '5y';
        else if (daysAgo > 710 && !['3y', '5y', '10y', 'max'].includes(period)) period = '3y';
        else if (daysAgo > 350 && !['2y', '3y', '5y', '10y', 'max'].includes(period)) period = '2y';
      }

      const interval = is30m ? '30m' : '1d';
      const cacheKey = `${t.symbol}_${period}_${interval}`;
      let candles = this._ohlcCache[cacheKey];
      if (!candles) {
        const res = await fetch(`/market/ohlc/${encodeURIComponent(t.symbol)}?period=${encodeURIComponent(period)}&interval=${interval}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        candles = await res.json();
        this._ohlcCache[cacheKey] = candles;
      }

      if (reqId !== this._chartReqId) return;

      // Sanitize & deduplicate candles in ascending order
      const cleanCandles = [];
      const seenCandleTimes = new Set();
      (Array.isArray(candles) ? candles : []).forEach((c) => {
        if (!c || c.time === undefined || c.time === null) return;
        const op = Number(c.open), hi = Number(c.high), lo = Number(c.low), cl = Number(c.close);
        if (![op, hi, lo, cl].every(Number.isFinite)) return;
        if (seenCandleTimes.has(c.time)) return;
        seenCandleTimes.add(c.time);
        cleanCandles.push({
          ...c,
          open: op,
          high: Math.max(hi, op, cl),
          low: Math.min(lo, op, cl),
          close: cl,
        });
      });
      cleanCandles.sort((a, b) => (typeof a.time === 'number' ? a.time - b.time : (a.time > b.time ? 1 : -1)));

      if (!cleanCandles.length) {
        throw new Error(`No historical candles returned for ${t.symbol}`);
      }

      this._currentCandles = cleanCandles;

      if (!container || typeof LightweightCharts === 'undefined') {
        throw new Error('Chart container or LightweightCharts library unavailable.');
      }

      // Dispose previous chart instance
      if (this._chartInstance) {
        try {
          this._chartInstance.remove();
        } catch (e) {
          console.debug('Chart remove error:', e);
        }
        this._chartInstance = null;
        this._candlestickSeries = null;
      }

      // Initialize Lightweight Chart (Dynamic Pure Black Dark / Warm Ivory Theme)
      const isDark = document.documentElement.classList.contains('dark-theme');
      const initHeight = Math.max(240, container.clientHeight || (window.innerWidth <= 768 ? 260 : 420));
      const chart = LightweightCharts.createChart(container, {
        width: container.clientWidth || 700,
        height: initHeight,
        handleScroll: { vertTouchDrag: false },
        layout: {
          background: { color: isDark ? '#080a0f' : '#ffffff' },
          textColor: isDark ? '#cbd5e1' : '#57534e',
          fontSize: 11,
          fontFamily: 'Plus Jakarta Sans, system-ui, -apple-system, sans-serif',
        },
        grid: {
          vertLines: { color: isDark ? '#151923' : 'rgba(168, 142, 110, 0.14)' },
          horzLines: { color: isDark ? '#151923' : 'rgba(168, 142, 110, 0.14)' },
        },
        crosshair: {
          mode: LightweightCharts.CrosshairMode.Normal,
          vertLine: {
            color: isDark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(180, 83, 9, 0.35)',
            width: 1,
            style: LightweightCharts.LineStyle.Dashed,
            labelBackgroundColor: isDark ? '#181c26' : '#1c1917',
          },
          horzLine: {
            color: isDark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(180, 83, 9, 0.35)',
            width: 1,
            style: LightweightCharts.LineStyle.Dashed,
            labelBackgroundColor: isDark ? '#181c26' : '#1c1917',
          },
        },
        rightPriceScale: {
          borderColor: isDark ? '#232938' : 'rgba(168, 142, 110, 0.28)',
          textColor: isDark ? '#cbd5e1' : '#57534e',
        },
        timeScale: {
          borderColor: isDark ? '#232938' : 'rgba(168, 142, 110, 0.28)',
          textColor: isDark ? '#cbd5e1' : '#57534e',
          timeVisible: true,
          secondsVisible: false,
        },
      });

      this._chartInstance = chart;

      // Add Candlestick Series
      const candleSeries = chart.addCandlestickSeries({
        upColor: '#15803d',
        downColor: '#b91c1c',
        borderVisible: true,
        borderColor: '#15803d',
        borderUpColor: '#15803d',
        borderDownColor: '#b91c1c',
        wickUpColor: '#15803d',
        wickDownColor: '#b91c1c',
      });
      this._candlestickSeries = candleSeries;

      candleSeries.setData(cleanCandles);

      const findCandleTime = (dtStr) => {
        if (!dtStr || !cleanCandles.length) return null;
        const exact = cleanCandles.find(c => c.time === dtStr);
        if (exact) return exact.time;
        const byDt = cleanCandles.find(c => c.datetime && (c.datetime === dtStr || c.datetime.startsWith(dtStr) || dtStr.startsWith(c.datetime)));
        if (byDt) return byDt.time;
        const datePrefix = dtStr.substring(0, 10);
        const byPrefix = cleanCandles.find(c => (typeof c.time === 'string' && c.time.startsWith(datePrefix)) || (c.datetime && c.datetime.startsWith(datePrefix)));
        return byPrefix ? byPrefix.time : null;
      };

      const sigTime = findCandleTime(t.signal_date);
      const entryTime = findCandleTime(t.entry_date);
      const exitTime = findCandleTime(t.exit_date);

      // Add Markers on Exact Trade Candles (ensuring unique ascending timestamps per series)
      const markers = [];
      const usedMarkerTimes = new Set();

      if (sigTime && entryTime && sigTime === entryTime) {
        usedMarkerTimes.add(entryTime);
        markers.push({
          time: entryTime,
          position: isBuy ? 'belowBar' : 'aboveBar',
          color: '#15803d',
          shape: isBuy ? 'arrowUp' : 'arrowDown',
          text: `ENTRY ₹${t.entry_price.toFixed(2)} (${t.strategy})`,
        });
      } else {
        if (sigTime) {
          usedMarkerTimes.add(sigTime);
          markers.push({
            time: sigTime,
            position: isBuy ? 'belowBar' : 'aboveBar',
            color: '#d97706',
            shape: isBuy ? 'arrowUp' : 'arrowDown',
            text: `SIG (${t.strategy})`,
          });
        }
        if (entryTime && !usedMarkerTimes.has(entryTime)) {
          usedMarkerTimes.add(entryTime);
          markers.push({
            time: entryTime,
            position: isBuy ? 'aboveBar' : 'belowBar',
            color: isBuy ? '#22c55e' : '#ef4444',
            shape: isBuy ? 'arrowUp' : 'arrowDown',
            text: `IN ₹${t.entry_price.toFixed(2)}`,
          });
        }
      }

      if (exitTime && !usedMarkerTimes.has(exitTime)) {
        const isWin = t.outcome === 'WIN';
        usedMarkerTimes.add(exitTime);
        markers.push({
          time: exitTime,
          position: isBuy ? 'aboveBar' : 'belowBar',
          color: isWin ? '#15803d' : '#b91c1c',
          shape: isBuy ? 'arrowDown' : 'arrowUp',
          text: `EXIT ₹${t.exit_price.toFixed(2)} (${t.exit_reason})`,
        });
      }

      markers.sort((a, b) => (typeof a.time === 'number' ? a.time - b.time : (a.time > b.time ? 1 : a.time < b.time ? -1 : 0)));
      candleSeries.setMarkers(markers);

      // Add Target Level Price Line
      if (t.target_price) {
        candleSeries.createPriceLine({
          price: t.target_price,
          color: '#15803d',
          lineWidth: 2,
          lineStyle: LightweightCharts.LineStyle.Dashed,
          axisLabelVisible: true,
          title: `TARGET (₹${t.target_price.toFixed(2)})`,
        });
      }

      // Add Stop Loss Price Line
      if (t.stop_loss_price) {
        candleSeries.createPriceLine({
          price: t.stop_loss_price,
          color: '#b91c1c',
          lineWidth: 2,
          lineStyle: LightweightCharts.LineStyle.Dashed,
          axisLabelVisible: true,
          title: `STOP LOSS (₹${t.stop_loss_price.toFixed(2)})`,
        });
      }

      // Add Entry Price Line
      if (t.entry_price) {
        candleSeries.createPriceLine({
          price: t.entry_price,
          color: '#b45309',
          lineWidth: 1,
          lineStyle: LightweightCharts.LineStyle.Dotted,
          axisLabelVisible: true,
          title: `ENTRY (₹${t.entry_price.toFixed(2)})`,
        });
      }

      // Auto-focus around the trade candle
      this.centerChartOnTrade();

      // Responsive Chart Resizing via ResizeObserver
      if (this._resizeObserver) {
        try { this._resizeObserver.disconnect(); } catch (e) {}
      }
      this._resizeObserver = new ResizeObserver((entries) => {
        if (!entries || !entries.length || !this._chartInstance) return;
        const rect = entries[0].contentRect;
        if (rect.width > 0) {
          const opts = { width: rect.width };
          if (rect.height > 120) opts.height = rect.height;
          this._chartInstance.applyOptions(opts);
        }
      });
      this._resizeObserver.observe(container);

      if (loadingEl) loadingEl.style.display = 'none';

    } catch (err) {
      if (reqId !== this._chartReqId) return;
      console.error('Failed to load candle chart:', err);
      if (loadingEl) {
        loadingEl.innerHTML = `<div style="text-align: center; padding: 16px;"><div style="color: #f43f5e; margin-bottom: 10px;">Failed to load candle chart: ${err.message}</div><button type="button" class="btn-subtle" onclick="App.Backtester.renderCandleChart()">🔄 Retry Chart</button></div>`;
        loadingEl.style.display = 'flex';
      }
    }
  },


  centerChartOnTrade() {
    const trades = this._currentTrades || [];
    const t = trades[this._selectedTradeIndex];
    if (!t || !this._chartInstance || !this._currentCandles || !this._currentCandles.length) return;

    const candles = this._currentCandles;
    const findCandleIdx = (dtStr) => {
      if (!dtStr) return -1;
      let idx = candles.findIndex(c => c.time === dtStr);
      if (idx >= 0) return idx;
      idx = candles.findIndex(c => c.datetime && (c.datetime === dtStr || c.datetime.startsWith(dtStr) || dtStr.startsWith(c.datetime)));
      if (idx >= 0) return idx;
      const datePrefix = dtStr.substring(0, 10);
      return candles.findIndex(c => (typeof c.time === 'string' && c.time.startsWith(datePrefix)) || (c.datetime && c.datetime.startsWith(datePrefix)));
    };

    const entryIdx = findCandleIdx(t.entry_date);
    const exitIdx = findCandleIdx(t.exit_date);

    const refIdx = entryIdx >= 0 ? entryIdx : (exitIdx >= 0 ? exitIdx : candles.length - 1);
    const fromIdx = Math.max(0, refIdx - 20);
    const toIdx = Math.min(candles.length - 1, (exitIdx >= 0 ? exitIdx : refIdx) + 20);

    if (fromIdx < toIdx) {
      this._chartInstance.timeScale().setVisibleRange({
        from: candles[fromIdx].time,
        to: candles[toIdx].time,
      });
    } else {
      this._chartInstance.timeScale().fitContent();
    }
  },

  fitChart() {
    if (this._chartInstance) {
      this._chartInstance.timeScale().fitContent();
    }
  },

  openTradingViewWithDate() {
    const trades = this._currentTrades || [];
    const t = trades[this._selectedTradeIndex];
    if (!t) return;

    const dateStr = t.entry_date ? t.entry_date.substring(0, 10) : '';
    if (navigator.clipboard && dateStr) {
      navigator.clipboard.writeText(dateStr).catch(() => {});
    }

    const is30m = Boolean(
      (t.strategy && (t.strategy.includes('30min') || t.strategy.toUpperCase().includes('30M'))) ||
      (t.entry_date && t.entry_date.includes(' '))
    );
    const tvInterval = is30m ? '30' : 'D';

    this.showToast(`📋 Trade Date (${dateStr}) copied! In TradingView, press Alt + G and Enter to jump directly to this exact candle.`);

    const tvUrl = `https://in.tradingview.com/chart/?symbol=${encodeURIComponent(App.Utils.tvSymbol(t.symbol))}&interval=${tvInterval}`;
    window.open(tvUrl, '_blank', 'noopener,noreferrer');
  },

  showToast(message) {
    let toast = document.querySelector('#bt-toast-notification');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'bt-toast-notification';
      toast.style.cssText = `
        position: fixed;
        bottom: 24px;
        right: 24px;
        background: linear-gradient(135deg, #fffdfa 0%, #fbf4ea 100%);
        border: 1px solid rgba(180, 83, 9, 0.4);
        color: #1c1917;
        padding: 14px 20px;
        border-radius: 12px;
        font-size: 0.85rem;
        font-weight: 700;
        box-shadow: 0 10px 30px rgba(70, 55, 35, 0.15), 0 2px 8px rgba(180, 83, 9, 0.12);
        z-index: 99999;
        max-width: 420px;
        line-height: 1.5;
        transition: all 0.3s ease;
        display: flex;
        align-items: center;
        gap: 10px;
      `;
      document.body.appendChild(toast);
    }
    toast.innerHTML = `<span>⚡</span> <span>${message}</span>`;
    toast.style.opacity = '1';
    toast.style.transform = 'translateY(0)';

    setTimeout(() => {
      if (toast) {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(10px)';
      }
    }, 6000);
  },

  renderAnalyticsTab(summary) {
    const pane = document.querySelector('#bt-analytics-view');
    if (!pane || !summary) return;

    pane.innerHTML = `
      <div class="bt-analytics-grid">
        <div class="bt-analytics-card">
          <div class="bt-analytics-label">AVG WIN TRADE</div>
          <div class="bt-analytics-val bt-val-win">+${(summary.avg_win_pct || 0).toFixed(2)}%</div>
        </div>
        <div class="bt-analytics-card">
          <div class="bt-analytics-label">AVG LOSS TRADE</div>
          <div class="bt-analytics-val bt-val-loss">${(summary.avg_loss_pct || 0).toFixed(2)}%</div>
        </div>
        <div class="bt-analytics-card">
          <div class="bt-analytics-label">PAYOFF RATIO</div>
          <div class="bt-analytics-val bt-val-accent">${(Math.abs((summary.avg_win_pct || 1) / (summary.avg_loss_pct || -1))).toFixed(2)}</div>
        </div>
        <div class="bt-analytics-card">
          <div class="bt-analytics-label">WIN/LOSS SPLIT</div>
          <div class="bt-analytics-val">${summary.winning_trades || 0} / ${summary.losing_trades || 0}</div>
        </div>
      </div>
      <div class="bt-analytics-summary">
        <strong class="bt-analytics-heading">Quantitative Strategy Summary:</strong><br>
        Over the backtested historical window, this strategy executed <strong>${summary.total_trades || 0}</strong> simulated trades with a <strong>${(summary.win_rate_pct || 0).toFixed(1)}% win rate</strong> and profit factor of <strong>${(summary.profit_factor || 0).toFixed(2)}</strong>. Cumulative return resulted in <strong>${(summary.net_return_pct || 0).toFixed(1)}%</strong> with maximum peak-to-trough drawdown of <strong>${(summary.max_drawdown_pct || 0).toFixed(1)}%</strong>.
      </div>
    `;
  },


  renderEmptyDiagnostic() {
    const diagView = document.querySelector('#bt-selected-trade-view');
    if (diagView) {
      diagView.innerHTML = `<div class="empty-cell" style="padding: 50px 20px; text-align: center; color: #64748b;">No trades available for inspection.</div>`;
    }
  },


  sendToPaperTrading(symbol, direction, price, target, stoploss) {
    const side = String(direction || '').toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
    App.Paper.prefillOrder(symbol, price, 'Knoxville Divergence');
    App.State.paperSide = side;
    const btnBuy = document.querySelector('#btn-order-side-buy');
    const btnSell = document.querySelector('#btn-order-side-sell');
    if (btnBuy) btnBuy.classList.toggle('active', side === 'BUY');
    if (btnSell) btnSell.classList.toggle('active', side === 'SELL');

    const targetNum = Number(target);
    const stopNum = Number(stoploss);
    const targetInput = document.querySelector('#paper-target-input');
    const stopInput = document.querySelector('#paper-sl-input');
    if (targetInput && Number.isFinite(targetNum) && targetNum > 0) targetInput.value = targetNum.toFixed(2);
    if (stopInput && Number.isFinite(stopNum) && stopNum > 0) stopInput.value = stopNum.toFixed(2);
    App.Paper.updateEstimatedCapital();
  },

  sendToNewsAnalyzer(symbol) {
    App.Router.switchTab('news');
    const customInput = document.querySelector('#news-custom-input');
    if (customInput) customInput.value = symbol;
    App.News.analyzeTicker(symbol);
  }
};

// =====================================================================
// 8. Custom Floating Autocomplete Manager
// =====================================================================
App.Autocomplete = {
  _remoteCache: new Map(),

  async searchMarketCatalog(query) {
    const cleanQ = String(query || '').trim().toUpperCase();
    if (!cleanQ || cleanQ.length < 2) return [];
    if (this._remoteCache.has(cleanQ)) {
      return this._remoteCache.get(cleanQ);
    }
    try {
      const res = await fetch(`/market/search?q=${encodeURIComponent(query.trim())}&limit=25`, { cache: 'no-store' });
      if (!res.ok) return [];
      const data = await res.json();
      const items = Array.isArray(data) ? data : [];
      if (this._remoteCache.size > 100) this._remoteCache.clear();
      this._remoteCache.set(cleanQ, items);
      return items;
    } catch (_) {
      return [];
    }
  },

  initAll() {
    this.attach('#symbol-search', {
      onSelect: (item) => {
        const input = document.querySelector('#symbol-search');
        if (input) {
          input.value = item.symbol;
          App.Screener.filterTableByQuery(item.symbol);
          const clearBtn = document.querySelector('#btn-clear-search');
          if (clearBtn) clearBtn.style.display = 'block';
        }
      },
      onInput: (query) => {
        App.Screener.filterTableByQuery(query);
        const clearBtn = document.querySelector('#btn-clear-search');
        if (clearBtn) clearBtn.style.display = query ? 'block' : 'none';
      }
    });

    this.attach('#news-custom-input', {
      onSelect: (item) => {
        const input = document.querySelector('#news-custom-input');
        if (input) input.value = item.symbol;
      }
    });

    this.attach('#paper-stock-input', {
      allowCustomSymbol: true,
      remoteSearch: (q) => this.searchMarketCatalog(q),
      onSelect: (item) => {
        App.Paper.selectStockSymbol(item.symbol, { forceSame: true });
      }
    });

    this.attach('#backtest-custom-input', {
      onSelect: (item) => {
        const input = document.querySelector('#backtest-custom-input');
        if (input) input.value = item.symbol;
      }
    });

    // Wire clear search button
    const clearBtn = document.querySelector('#btn-clear-search');
    const searchInput = document.querySelector('#symbol-search');
    if (clearBtn && searchInput) {
      clearBtn.addEventListener('click', () => {
        searchInput.value = '';
        clearBtn.style.display = 'none';
        App.Screener.filterTableByQuery('');
        searchInput.focus();
      });
    }

    // '/' keyboard shortcut to focus search input
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) {
        if (searchInput && App.State.activeTab === 'screener') {
          e.preventDefault();
          searchInput.focus();
        }
      }
    });
  },

  attach(selector, options = {}) {
    const input = document.querySelector(selector);
    if (!input) return;

    const parent = input.parentElement;
    if (parent) {
      const parentPos = window.getComputedStyle(parent).position;
      if (parentPos === 'static') {
        parent.style.position = 'relative';
      }
    }

    let dropdown = parent ? parent.querySelector('.custom-autocomplete-dropdown') : null;
    if (!dropdown && parent) {
      dropdown = document.createElement('div');
      dropdown.className = 'custom-autocomplete-dropdown';
      parent.appendChild(dropdown);
    }
    if (!dropdown) return;

    let activeIndex = -1;
    let currentMatches = [];
    let remoteTimer = null;
    let remoteReqId = 0;

    const getParentsToElevate = () => {
      return [
        parent,
        input.closest('.toolbar'),
        input.closest('.command-bar'),
        input.closest('.strategy-cmd-bar'),
        input.closest('.search-wrapper'),
        input.closest('.stock-input-wrapper'),
        input.closest('.cmd-field-group'),
        input.closest('.form-group'),
      ].filter(Boolean);
    };

    const getSymbols = () => {
      if (App.State.universeSymbols && App.State.universeSymbols.length) {
        return App.State.universeSymbols;
      }
      return [];
    };

    const closeDropdown = () => {
      clearTimeout(remoteTimer);
      dropdown.style.display = 'none';
      dropdown.innerHTML = '';
      activeIndex = -1;
      currentMatches = [];
      getParentsToElevate().forEach(el => el.classList.remove('autocomplete-open'));
    };

    const buildRenderList = (rawMatches, query) => {
      const list = [...rawMatches];
      if (options.allowCustomSymbol) {
        const customSym = App.Utils.cleanMarketSymbol(query);
        if (customSym && customSym.length >= 2) {
          const hasExact = list.some(m => (m.symbol || '').toUpperCase() === customSym);
          if (!hasExact) {
            list.push({
              symbol: customSym,
              name: 'Trade any stock / fetch live market price',
              membership: ['CUSTOM'],
              _custom: true,
            });
          }
        }
      }
      return list;
    };

    const renderItems = (matches, query = '') => {
      const list = buildRenderList(matches, query);
      currentMatches = list;
      activeIndex = -1;
      if (!list.length) {
        if (options.allowCustomSymbol) {
          closeDropdown();
          return;
        }
        dropdown.innerHTML = `<div class="custom-autocomplete-empty">No matching symbols found</div>`;
        dropdown.style.display = 'block';
        getParentsToElevate().forEach(el => el.classList.add('autocomplete-open'));
        return;
      }

      dropdown.innerHTML = list.slice(0, 30).map((m, idx) => {
        const mem = Array.isArray(m.membership) ? m.membership.join(', ') : (m.membership || '');
        const symEsc = App.Utils.escapeHtml(m.symbol);
        const nameEsc = m.name ? App.Utils.escapeHtml(m.name) : '';
        const memEsc = App.Utils.escapeHtml(mem);
        const symPart = nameEsc
          ? `<div style="display:flex;flex-direction:column;gap:1px;min-width:0;"><span class="custom-autocomplete-symbol">${symEsc}</span><span style="font-size:0.7rem;opacity:0.72;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:190px;">${nameEsc}</span></div>`
          : `<span class="custom-autocomplete-symbol">${symEsc}</span>`;
        return `
          <div class="custom-autocomplete-item" data-index="${idx}">
            ${symPart}
            <span class="custom-autocomplete-meta">${memEsc}</span>
          </div>
        `;
      }).join('');

      dropdown.querySelectorAll('.custom-autocomplete-item').forEach(itemEl => {
        itemEl.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const idx = parseInt(itemEl.dataset.index, 10);
          const selected = currentMatches[idx];
          if (selected) {
            input.value = selected.symbol;
            if (options.onSelect) options.onSelect(selected);
          }
          closeDropdown();
        });
      });

      dropdown.style.display = 'block';
      getParentsToElevate().forEach(el => el.classList.add('autocomplete-open'));
    };

    const updateActiveItem = () => {
      const items = dropdown.querySelectorAll('.custom-autocomplete-item');
      items.forEach((it, idx) => {
        if (idx === activeIndex) {
          it.classList.add('active');
          it.scrollIntoView({ block: 'nearest' });
        } else {
          it.classList.remove('active');
        }
      });
    };

    const rankAndMergeMatches = (all, query, filterLocal = true) => {
      if (!query) return all.slice(0, 25);
      const qClean = App.Utils.cleanMarketSymbol(query) || query;
      const items = filterLocal
        ? all.filter(s => {
            const sym = (s.symbol || '').toUpperCase();
            const name = (s.name || '').toUpperCase();
            const mem = Array.isArray(s.membership) ? s.membership.join(' ').toUpperCase() : '';
            return sym.includes(qClean) || sym.includes(query) || (name && name.includes(query)) || mem.includes(query);
          })
        : [...all];
      return items.sort((a, b) => {
        const aSym = (a.symbol || '').toUpperCase();
        const bSym = (b.symbol || '').toUpperCase();
        const aExact = aSym === qClean || aSym === query;
        const bExact = bSym === qClean || bSym === query;
        if (aExact !== bExact) return aExact ? -1 : 1;
        const aStarts = aSym.startsWith(qClean) || aSym.startsWith(query);
        const bStarts = bSym.startsWith(qClean) || bSym.startsWith(query);
        if (aStarts !== bStarts) return aStarts ? -1 : 1;
        return aSym.localeCompare(bSym);
      }).slice(0, 30);
    };

    const doSearch = (val) => {
      const query = (val || '').trim().toUpperCase();
      const all = getSymbols();
      const localMatches = rankAndMergeMatches(all, query, true);

      if (all.length || options.allowCustomSymbol || options.remoteSearch) {
        renderItems(localMatches, val || '');
      } else {
        closeDropdown();
      }

      if (options.remoteSearch && query.length >= 2) {
        clearTimeout(remoteTimer);
        const reqId = ++remoteReqId;
        remoteTimer = setTimeout(async () => {
          const remoteItems = await options.remoteSearch(val.trim());
          if (reqId !== remoteReqId || dropdown.style.display === 'none') return;
          if (!Array.isArray(remoteItems) || !remoteItems.length) return;
          const bySym = new Map();
          for (const it of remoteItems) {
            if (it && it.symbol) bySym.set(it.symbol.toUpperCase(), it);
          }
          for (const it of localMatches) {
            if (it && it.symbol) {
              const key = it.symbol.toUpperCase();
              const prev = bySym.get(key);
              bySym.set(key, prev ? { ...it, name: it.name || prev.name || '' } : it);
            }
          }
          const merged = rankAndMergeMatches(Array.from(bySym.values()), query, false);
          renderItems(merged, val || '');
        }, 200);
      }
    };

    input.addEventListener('focus', () => {
      doSearch(input.value);
    });

    input.addEventListener('input', () => {
      if (options.onInput) options.onInput(input.value);
      doSearch(input.value);
    });

    input.addEventListener('keydown', (e) => {
      if (dropdown.style.display === 'none' || !currentMatches.length) {
        if (e.key === 'ArrowDown') {
          doSearch(input.value);
        }
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeIndex = (activeIndex + 1) % Math.min(currentMatches.length, 30);
        updateActiveItem();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        activeIndex = (activeIndex - 1 + Math.min(currentMatches.length, 30)) % Math.min(currentMatches.length, 30);
        updateActiveItem();
      } else if (e.key === 'Enter') {
        if (activeIndex >= 0 && activeIndex < currentMatches.length) {
          e.preventDefault();
          const selected = currentMatches[activeIndex];
          input.value = selected.symbol;
          if (options.onSelect) options.onSelect(selected);
          closeDropdown();
        } else if (options.allowCustomSymbol) {
          closeDropdown();
        }
      } else if (e.key === 'Escape') {
        closeDropdown();
      }
    });

    document.addEventListener('click', (e) => {
      if (parent && !parent.contains(e.target)) {
        closeDropdown();
      }
    });
  }
};

// =====================================================================
// 8. User Authentication & Terminal Multi-User Management
// =====================================================================
App.Auth = {
  activeTab: 'login',

  async init() {
    this.bindEvents();
    await this.checkSession();
  },

  bindEvents() {
    const btnUser = document.querySelector('#btn-user-menu');
    const userDropdown = document.querySelector('#user-dropdown-menu');

    if (btnUser && userDropdown) {
      btnUser.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = userDropdown.style.display === 'block';
        userDropdown.style.display = isOpen ? 'none' : 'block';
      });

      document.addEventListener('click', (e) => {
        if (!e.target.closest('.user-menu-wrapper')) {
          userDropdown.style.display = 'none';
        }
      });
    }

    const btnLink = document.querySelector('#btn-link-google');
    if (btnLink) {
      btnLink.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.triggerGoogleLink();
      });
    }

    const modalAuth = document.querySelector('#modal-auth');
    if (modalAuth) {
      modalAuth.addEventListener('click', (e) => {
        if (e.target === modalAuth) this.closeAuthModal();
      });
    }

    const modalLink = document.querySelector('#modal-link-google');
    if (modalLink) {
      modalLink.addEventListener('click', (e) => {
        if (e.target === modalLink) this.closeLinkModal();
      });
    }

    this.initGoogleAuth();
  },

  async checkSession() {
    const token = localStorage.getItem('stratlab_auth_token');
    if (!token) {
      window.location.replace('/login');
      return;
    }

    try {
      const res = await fetch('/auth/me');
      if (res.ok) {
        const data = await res.json();
        this.setCurrentUser(data.user);
      } else {
        localStorage.removeItem('stratlab_auth_token');
        localStorage.removeItem('stratlab_user');
        window.location.replace('/login');
      }
    } catch (err) {
      console.debug('Failed to verify session:', err);
    }
  },

  setCurrentUser(user) {
    App.State.currentUser = user;
    localStorage.setItem('stratlab_user', JSON.stringify(user));

    const nameLabel = document.querySelector('#nav-username-label');
    const ddName = document.querySelector('#dropdown-user-name');
    const ddSub = document.querySelector('#dropdown-user-sub');

    const display = user.display_name || user.username;
    if (nameLabel) nameLabel.textContent = display;
    if (ddName) ddName.textContent = display;
    if (ddSub) ddSub.textContent = `@${user.username} (ID: ${user.id})`;

    // Update Google link status in user dropdown
    const gStatusRow = document.querySelector('#user-google-status-row');
    const gStatusText = document.querySelector('#user-google-status-text');
    const btnLink = document.querySelector('#btn-link-google');
    const gDivider = document.querySelector('#user-google-divider');

    if (user.google_id) {
      if (gStatusRow) {
        gStatusRow.style.display = 'block';
        if (gStatusText) gStatusText.textContent = `✓ Google: ${user.email || 'Linked'}`;
      }
      if (btnLink) btnLink.style.display = 'none';
      if (gDivider) gDivider.style.display = 'block';
    } else {
      if (gStatusRow) gStatusRow.style.display = 'none';
      if (btnLink) btnLink.style.display = 'flex';
      if (gDivider) gDivider.style.display = 'block';
    }
  },

  async openAuthModal(tab = 'login') {
    this.activeTab = tab;
    this.switchAuthTab(tab);

    const userDropdown = document.querySelector('#user-dropdown-menu');
    if (userDropdown) userDropdown.style.display = 'none';

    await this.loadQuickUsers();

    const modal = document.querySelector('#modal-auth');
    if (modal) modal.style.display = 'flex';
  },

  closeAuthModal() {
    const modal = document.querySelector('#modal-auth');
    if (modal) modal.style.display = 'none';
    const status1 = document.querySelector('#auth-login-status');
    const status2 = document.querySelector('#auth-reg-status');
    if (status1) status1.style.display = 'none';
    if (status2) status2.style.display = 'none';
  },

  switchAuthTab(tab) {
    this.activeTab = tab;
    const isLogin = tab === 'login';

    const tabLogin = document.querySelector('#tab-auth-login');
    const tabReg = document.querySelector('#tab-auth-register');
    const formLogin = document.querySelector('#form-auth-login');
    const formReg = document.querySelector('#form-auth-register');
    const modalTitle = document.querySelector('#auth-modal-title');
    const modalSub = document.querySelector('#auth-modal-sub');

    if (tabLogin) tabLogin.classList.toggle('active', isLogin);
    if (tabReg) tabReg.classList.toggle('active', !isLogin);
    if (formLogin) formLogin.style.display = isLogin ? 'block' : 'none';
    if (formReg) formReg.style.display = isLogin ? 'none' : 'block';

    if (modalTitle) modalTitle.textContent = isLogin ? 'Terminal Sign In' : 'Create Trader Account';
    if (modalSub) modalSub.textContent = isLogin 
      ? 'Sign in to access your personal trades, portfolio balance, and watchlists.' 
      : 'Create a new isolated trading profile with ₹10,00,000 initial virtual capital.';
  },

  async loadQuickUsers() {
    const section = document.querySelector('#auth-quick-switch-section');
    const listEl = document.querySelector('#auth-quick-users-list');
    if (!section || !listEl) return;

    try {
      const res = await fetch('/auth/users');
      if (!res.ok) return;
      const users = await res.json();
      if (!users || users.length <= 1) {
        section.style.display = 'none';
        return;
      }

      const curId = App.State.currentUser?.id;
      listEl.innerHTML = users.map(u => {
        const isCurrent = u.id === curId;
        return `<button type="button" class="auth-user-chip ${isCurrent ? 'active' : ''}" onclick="App.Auth.selectQuickUser('${u.username}')">
          👤 ${u.display_name || u.username} ${isCurrent ? '(Active)' : ''}
        </button>`;
      }).join('');
      section.style.display = 'block';
    } catch (err) {
      section.style.display = 'none';
    }
  },

  selectQuickUser(username) {
    this.switchAuthTab('login');
    const uInput = document.querySelector('#auth-login-username');
    const pInput = document.querySelector('#auth-login-password');
    if (uInput) uInput.value = username;
    if (pInput) {
      pInput.value = '';
      pInput.focus();
    }
  },

  async submitLogin() {
    const uInput = document.querySelector('#auth-login-username');
    const pInput = document.querySelector('#auth-login-password');
    const btn = document.querySelector('#btn-submit-login');

    const username = uInput?.value.trim();
    const password = pInput?.value;

    if (!username || !password) {
      App.Utils.showStatus('#auth-login-status', 'Username and password are required', 'error');
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span>⏳ Signing in...</span>';
    }

    try {
      const res = await fetch('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Login failed (HTTP ${res.status})`);
      }

      const data = await res.json();
      localStorage.setItem('stratlab_auth_token', data.token);
      this.setCurrentUser(data.user);
      this.closeAuthModal();

      App.Utils.showStatus('#paper-order-status', `Switched account to: ${data.user.display_name || data.user.username}`, 'success');
      this.onUserSwitched();
    } catch (err) {
      App.Utils.showStatus('#auth-login-status', err.message, 'error');
      if (err.message && (err.message.includes('does not exist') || err.message.includes('Create Account'))) {
        const statusEl = document.querySelector('#auth-login-status');
        if (statusEl && username) {
          const promptDiv = document.createElement('div');
          promptDiv.style.marginTop = '8px';
          promptDiv.innerHTML = `<button type="button" class="btn btn-sm btn-outline-primary" style="width: 100%; font-weight: 600; cursor: pointer; padding: 6px 10px;">
            ✨ Click here to create account "${username}"
          </button>`;
          promptDiv.querySelector('button').onclick = () => {
            this.switchAuthTab('register');
            const regU = document.querySelector('#auth-reg-username');
            const regP = document.querySelector('#auth-reg-password');
            const regD = document.querySelector('#auth-reg-display');
            if (regU) regU.value = username;
            if (regP && password) regP.value = password;
            if (regD) regD.value = username.charAt(0).toUpperCase() + username.slice(1);
          };
          statusEl.appendChild(promptDiv);
        }
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<span>⚡ Sign In &amp; Load Terminal</span>';
      }
    }
  },

  async submitRegister() {
    const uInput = document.querySelector('#auth-reg-username');
    const dInput = document.querySelector('#auth-reg-display');
    const pInput = document.querySelector('#auth-reg-password');
    const btn = document.querySelector('#btn-submit-register');

    const username = uInput?.value.trim();
    const displayName = dInput?.value.trim();
    const password = pInput?.value;

    if (!username || !password) {
      App.Utils.showStatus('#auth-reg-status', 'Username and password are required', 'error');
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span>⏳ Creating account...</span>';
    }

    try {
      const res = await fetch('/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, display_name: displayName }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Registration failed (HTTP ${res.status})`);
      }

      const data = await res.json();
      localStorage.setItem('stratlab_auth_token', data.token);
      this.setCurrentUser(data.user);
      this.closeAuthModal();

      App.Utils.showStatus('#paper-order-status', `Welcome ${data.user.display_name || data.user.username}! Virtual account ready with ₹10,00,000.`, 'success');
      this.onUserSwitched();
    } catch (err) {
      App.Utils.showStatus('#auth-reg-status', err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '<span>🚀 Create Account &amp; Start Trading</span>';
      }
    }
  },

  async logout() {
    const userDropdown = document.querySelector('#user-dropdown-menu');
    if (userDropdown) userDropdown.style.display = 'none';

    try {
      await fetch('/auth/logout', { method: 'POST' });
    } catch (e) {}

    localStorage.removeItem('stratlab_auth_token');
    localStorage.removeItem('stratlab_user');
    App.State.currentUser = null;

    window.location.replace('/login');
  },

  onUserSwitched() {
    // Reset index filter to all universes
    App.State.indexFilter = '';
    const lookbackSelect = document.querySelector('#lookback-index');
    if (lookbackSelect) lookbackSelect.value = '';

    if (App.Screener) {
      App.Screener._allSignals = [];
    }

    if (App.Paper && App.Paper.loadData) {
      App.Paper.loadData();
    }

    if (App.Init && App.Init.loadUniverseSymbols) {
      App.Init.loadUniverseSymbols();
    }

    if (App.Screener && App.Screener.loadCustomWatchlists) {
      App.Screener.loadCustomWatchlists().then(() => {
        if (App.Screener.fetchSignals) {
          App.Screener.fetchSignals();
        }
      });
    }
  },

  googleClientId: '',

  async initGoogleAuth() {
    try {
      const res = await fetch('/auth/google/config');
      if (!res.ok) return;
      const cfg = await res.json();
      this.googleClientId = (cfg.client_id || '').trim();
      if (this.googleClientId) {
        this.setupGoogleGSI();
      }
    } catch (err) {
      console.debug('Google auth config lookup failed:', err);
    }
  },

  setupGoogleGSI(attempt = 0) {
    if (!window.google || !window.google.accounts || !this.googleClientId) {
      if (attempt < 15) {
        setTimeout(() => this.setupGoogleGSI(attempt + 1), 400);
      }
      return;
    }

    try {
      window.google.accounts.id.initialize({
        client_id: this.googleClientId,
        callback: (resp) => this.handleGoogleCallback(resp),
        auto_select: false,
        cancel_on_tap_outside: true,
      });

      // Render button in modal if container exists
      const modalSec = document.querySelector('#modal-google-auth-section');
      const modalBtn = document.querySelector('#modal-google-btn-container');
      if (modalSec && modalBtn) {
        modalSec.style.display = 'block';
        modalBtn.innerHTML = '';
        const isDark = document.documentElement.classList.contains('dark-theme');
        window.google.accounts.id.renderButton(modalBtn, {
          theme: isDark ? 'filled_black' : 'outline',
          size: 'large',
          type: 'standard',
          shape: 'rectangular',
          text: 'continue_with',
          logo_alignment: 'left',
          width: 340,
        });
      }
    } catch (err) {
      console.debug('Google GSI setup error:', err);
    }
  },

  async triggerGoogleLink() {
    const userDropdown = document.querySelector('#user-dropdown-menu');
    if (userDropdown) userDropdown.style.display = 'none';

    if (!this.googleClientId) {
      await this.initGoogleAuth();
    }

    const targetLabel = document.querySelector('#link-target-username');
    if (targetLabel && App.State.currentUser) {
      targetLabel.textContent = `@${App.State.currentUser.username} (${App.State.currentUser.display_name || ''})`;
    }

    const modal = document.querySelector('#modal-link-google');
    if (modal) modal.style.display = 'flex';

    this.renderGoogleLinkButton();
  },

  closeLinkModal() {
    const modal = document.querySelector('#modal-link-google');
    if (modal) modal.style.display = 'none';
    const status = document.querySelector('#link-google-status');
    if (status) status.style.display = 'none';
  },

  renderGoogleLinkButton(attempt = 0) {
    const container = document.querySelector('#link-google-btn-container');
    if (!container) return;

    if (!this.googleClientId) {
      container.innerHTML = '<div style="color: #dc2626; font-size: 0.82rem;">Google OAuth Client ID not configured.</div>';
      return;
    }

    if (!window.google || !window.google.accounts) {
      container.innerHTML = '<div style="color: #78716c; font-size: 0.82rem;">Loading Google services...</div>';
      if (attempt < 15) {
        setTimeout(() => this.renderGoogleLinkButton(attempt + 1), 400);
      } else {
        container.innerHTML = '<div style="color: #a1a1aa; font-size: 0.82rem;">Google Sign-In script unavailable in this browser session.</div>';
      }
      return;
    }

    try {
      container.innerHTML = '';
      window.google.accounts.id.initialize({
        client_id: this.googleClientId,
        callback: (resp) => this.handleGoogleLinkCallback(resp),
        auto_select: false,
        cancel_on_tap_outside: true,
      });

      const isDark = document.documentElement.classList.contains('dark-theme');
      window.google.accounts.id.renderButton(container, {
        theme: isDark ? 'filled_black' : 'outline',
        size: 'large',
        type: 'standard',
        shape: 'rectangular',
        text: 'continue_with',
        logo_alignment: 'left',
        width: 320,
      });
    } catch (err) {
      console.warn('Google link button render error:', err);
    }
  },

  async handleGoogleLinkCallback(response) {
    if (!response || !response.credential) return;

    const statusEl = document.querySelector('#link-google-status');
    if (statusEl) {
      App.Utils.showStatus('#link-google-status', 'Linking Google account with STRATLAB...', 'info');
    }

    try {
      const res = await fetch('/auth/google/link', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('stratlab_auth_token')}`,
        },
        body: JSON.stringify({ credential: response.credential }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Linking failed (HTTP ${res.status})`);
      }

      this.setCurrentUser(data.user);
      this.closeLinkModal();
      App.Utils.showStatus('#paper-order-status', data.message || 'Google account linked successfully!', 'success');
      alert(`✅ ${data.message || 'Google account linked successfully!'}`);
    } catch (err) {
      if (statusEl) {
        App.Utils.showStatus('#link-google-status', err.message, 'error');
      } else {
        alert(`⚠️ Could not link Google account: ${err.message}`);
      }
    } finally {
      this.setupGoogleGSI();
    }
  },

  async handleGoogleCallback(response) {
    if (!response || !response.credential) return;

    try {
      const res = await fetch('/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: response.credential }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Google sign-in failed (HTTP ${res.status})`);
      }

      localStorage.setItem('stratlab_auth_token', data.token);
      this.setCurrentUser(data.user);
      this.closeAuthModal();

      App.Utils.showStatus('#paper-order-status', `Authenticated via Google as: ${data.user.display_name || data.user.username}`, 'success');
      this.onUserSwitched();
    } catch (err) {
      App.Utils.showStatus('#auth-login-status', err.message, 'error');
    }
  },

};

// =====================================================================
// 8.5. Theme Manager (Dark / Light Mode)
// =====================================================================
App.Theme = {
  THEME_KEY: 'stratlab_theme',

  init() {
    const saved = localStorage.getItem(this.THEME_KEY);
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const currentTheme = saved || 'dark';

    this.applyTheme(currentTheme, false);

    const toggleBtn = document.querySelector('#btn-theme-toggle');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        this.toggleTheme();
      });
    }

    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
        if (!localStorage.getItem(this.THEME_KEY)) {
          this.applyTheme(e.matches ? 'dark' : 'light', false);
        }
      });
    }
  },

  getCurrentTheme() {
    return document.documentElement.classList.contains('dark-theme') ? 'dark' : 'light';
  },

  toggleTheme() {
    const nextTheme = this.getCurrentTheme() === 'dark' ? 'light' : 'dark';
    this.applyTheme(nextTheme, true);
  },

  applyTheme(theme, save = true) {
    const isDark = theme === 'dark';
    const metaScheme = document.querySelector('meta[name="color-scheme"]');
    if (metaScheme) metaScheme.setAttribute('content', isDark ? 'dark' : 'light');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', isDark ? '#06070a' : '#f7f3eb');
    if (isDark) {
      document.documentElement.classList.add('dark-theme');
      document.documentElement.setAttribute('data-theme', 'dark');
      if (document.body) {
        document.body.classList.add('dark-theme');
        document.body.setAttribute('data-theme', 'dark');
      }
    } else {
      document.documentElement.classList.remove('dark-theme');
      document.documentElement.setAttribute('data-theme', 'light');
      if (document.body) {
        document.body.classList.remove('dark-theme');
        document.body.setAttribute('data-theme', 'light');
      }
    }

    if (save) {
      localStorage.setItem(this.THEME_KEY, theme);
    }

    const chartOpts = {
      layout: {
        background: { color: isDark ? '#080a0f' : '#ffffff' },
        textColor: isDark ? '#cbd5e1' : '#57534e',
      },
      grid: {
        vertLines: { color: isDark ? '#151923' : 'rgba(168, 142, 110, 0.14)' },
        horzLines: { color: isDark ? '#151923' : 'rgba(168, 142, 110, 0.14)' },
      },
      crosshair: {
        vertLine: {
          color: isDark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(28, 25, 23, 0.28)',
          labelBackgroundColor: isDark ? '#181c26' : '#f5f0e6',
        },
        horzLine: {
          color: isDark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(28, 25, 23, 0.28)',
          labelBackgroundColor: isDark ? '#181c26' : '#f5f0e6',
        },
      },
      rightPriceScale: {
        borderColor: isDark ? '#232938' : 'rgba(168, 142, 110, 0.28)',
        textColor: isDark ? '#cbd5e1' : '#57534e',
      },
      timeScale: {
        borderColor: isDark ? '#232938' : 'rgba(168, 142, 110, 0.28)',
        textColor: isDark ? '#cbd5e1' : '#57534e',
      },
    };

    if (window.App && App.Backtester && App.Backtester._chartInstance) {
      try {
        App.Backtester._chartInstance.applyOptions(chartOpts);
      } catch (err) {
        console.debug('Failed to update backtest chart theme dynamically:', err);
      }
    }

    if (window.App && App.MCX) {
      if (App.MCX._chartInstance) {
        try {
          App.MCX._chartInstance.applyOptions(chartOpts);
        } catch (err) {
          console.debug('Failed to update MCX chart theme dynamically:', err);
        }
      }
      const tvTheme = isDark ? 'dark' : 'light';
      if (
        App.State && App.State.activeTab === 'mcx' &&
        App.MCX._chartMode === 'tv' &&
        App.MCX._tvRenderedTheme !== tvTheme
      ) {
        App.MCX.renderTradingViewWidget(true);
      }
    }

    this.updateToggleUI(isDark);

    // Sync Google Sign-In button appearance if initialized
    if (window.google && window.google.accounts && App.Auth && App.Auth.googleClientId) {
      const modalBtn = document.querySelector('#modal-google-btn-container');
      if (modalBtn && modalBtn.childElementCount > 0) {
        try {
          App.Auth.setupGoogleGSI();
        } catch (e) {}
      }
      const linkBtn = document.querySelector('#link-google-btn-container');
      if (linkBtn && linkBtn.childElementCount > 0) {
        try {
          App.Auth.renderGoogleLinkButton();
        } catch (e) {}
      }
    }
  },

  updateToggleUI(isDark) {
    const btn = document.querySelector('#btn-theme-toggle');
    const icon = document.querySelector('#theme-toggle-icon');
    const label = document.querySelector('#theme-toggle-label');

    if (icon) {
      icon.textContent = isDark ? '☀️' : '🌙';
    }
    if (label) {
      label.textContent = isDark ? 'Light' : 'Dark';
    }
    if (btn) {
      btn.title = isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode';
      btn.setAttribute('aria-label', btn.title);
    }
  }
};

// =====================================================================
// 8.8. MCX Real-Time Knoxville Continuous Terminal
// =====================================================================
App.MCX = {
  _initialized: false,
  _activeCommodity: 'CRUDEOIL',
  _activeTimeframe: '15m',
  _chartMode: 'knox', // 'knox' (MCX INR Knoxville) | 'tv' (TradingView Live Widget)
  _autoFetchEnabled: true,
  _soundEnabled: true,
  _linesVisible: true,
  _pollTimer: null,
  _knoxPollTimer: null,
  _tvLoadTimer: null,
  _tvRenderedKey: null,
  _lastRenderedKey: null,
  _zerodhaAuthed: null,
  _chartInstance: null,
  _candleSeries: null,
  _knoxLineSeries: [],
  _priceLines: [],
  _resizeObserver: null,
  _chartReqId: 0,
  _hasRenderedCandles: false,
  _lastChartData: null,
  _seenAlertIds: new Set(),
  _alertsInitialized: false,
  _prevPrices: {},
  _chartDataCache: {},
  _chartAbortCtrl: null,
  _chartFetching: false,
  _siblingsWarmed: false,
  _commoditiesData: null,
  _knoxSettings: { bars_back: 200, rsi_period: 14, momentum_period: 20 },
  _zerodhaCheckedAt: 0,
  _settingsSynced: false,
  _renderedChartSig: null,

  stopPolling() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    if (this._knoxPollTimer) {
      clearInterval(this._knoxPollTimer);
      this._knoxPollTimer = null;
    }
    if (this._tvLoadTimer) {
      clearTimeout(this._tvLoadTimer);
      this._tvLoadTimer = null;
    }
  },

  syncSelectionUI() {
    const sym = this._activeCommodity || 'CRUDEOIL';
    const tf = this._activeTimeframe || '15m';
    document.querySelectorAll('.mcx-commodity-card').forEach(c => c.classList.remove('active'));
    const activeCard = document.querySelector(`#mcx-card-${sym}`);
    if (activeCard) activeCard.classList.add('active');

    document.querySelectorAll('.mcx-tf-row').forEach(r => r.classList.remove('active'));
    const activeRow = document.querySelector(`#mcx-tf-${sym}-${tf}`);
    if (activeRow) activeRow.classList.add('active');

    document.querySelectorAll('[id^="btn-mcx-chart-"]').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('[id^="btn-mcx-tf-"]').forEach(btn => btn.classList.remove('active'));
    const b1 = document.querySelector(`#btn-mcx-chart-${sym}`);
    const b2 = document.querySelector(`#btn-mcx-tf-${tf}`);
    if (b1) b1.classList.add('active');
    if (b2) b2.classList.add('active');
  },

  toggleTools() {
    const drawer = document.querySelector('#mcx-tools-drawer');
    const btn = document.querySelector('#btn-mcx-tools');
    if (!drawer) return;
    const isHidden = drawer.style.display === 'none' || !drawer.style.display;
    drawer.style.display = isHidden ? 'flex' : 'none';
    if (btn) btn.classList.toggle('active', isHidden);
  },

  init() {
    if (App.State.activeTab !== 'mcx') {
      this.stopPolling();
      return;
    }

    // Restore preferred chart mode
    try {
      const savedMode = localStorage.getItem('stratlab_mcx_chart_mode');
      if (savedMode === 'tv' || savedMode === 'knox') {
        this._chartMode = savedMode;
      }
    } catch (e) {}

    // Restore RB Knox div input settings (defaults: Bars Back 200, RSI Period 14, Momentum Period 20)
    try {
      const savedCfg = JSON.parse(localStorage.getItem('stratlab_mcx_knox_settings') || 'null');
      if (savedCfg && Number(savedCfg.bars_back) >= 10 && Number(savedCfg.rsi_period) >= 2 && Number(savedCfg.momentum_period) >= 2) {
        this._knoxSettings = {
          bars_back: Number(savedCfg.bars_back),
          rsi_period: Number(savedCfg.rsi_period),
          momentum_period: Number(savedCfg.momentum_period),
        };
      }
    } catch (e) {}
    this.syncSelectionUI();
    this.syncKnoxSettingsUI();
    this.loadKnoxSettings();

    // Check notification permissions
    if ('Notification' in window && Notification.permission === 'default') {
      try { Notification.requestPermission(); } catch (e) {}
    }

    this.pollOverview(false);
    this._zerodhaAuthed = false;

    // Sync mode visibility and render active chart on next frame
    requestAnimationFrame(() => {
      if (App.State.activeTab === 'mcx') {
        this.setChartMode(this._chartMode);
      }
    });

    // Ultra-fluid 2-second overview/quote polling loop while MCX tab is active
    if (!this._pollTimer) {
      this._pollTimer = setInterval(() => {
        if (App.State.activeTab === 'mcx') {
          this.pollOverview(false);
        } else {
          this.stopPolling();
        }
      }, 2000);
    }

    // Balanced 8-second full candlestick & Knoxville sync (live candle updates every 2s via pollOverview)
    if (!this._knoxPollTimer) {
      this._knoxPollTimer = setInterval(() => {
        if (App.State.activeTab === 'mcx' && this._chartMode === 'knox' && this._autoFetchEnabled) {
          if (!this._chartFetching) {
            this.renderKnoxChart({ silent: true, force: false });
          }
        } else if (App.State.activeTab !== 'mcx') {
          this.stopPolling();
        }
      }, 8000);
    }
  },

  toggleKnoxSettings() {
    const drawer = document.querySelector('#mcx-tools-drawer');
    const drawerBtn = document.querySelector('#btn-mcx-tools');
    const panel = document.querySelector('#mcx-knox-settings-panel');
    if (!panel) return;
    const isHidden = panel.style.display === 'none' || !panel.style.display;
    if (isHidden && drawer && (drawer.style.display === 'none' || !drawer.style.display)) {
      drawer.style.display = 'flex';
      if (drawerBtn) drawerBtn.classList.add('active');
    }
    panel.style.display = isHidden ? 'flex' : 'none';
    if (isHidden) {
      this.syncKnoxSettingsUI();
    }
  },

  syncKnoxSettingsUI() {
    const cfg = this._knoxSettings || { bars_back: 200, rsi_period: 14, momentum_period: 20 };
    const lbl = document.querySelector('#mcx-knox-settings-label');
    if (lbl) lbl.textContent = `Settings (${cfg.bars_back} · ${cfg.rsi_period} · ${cfg.momentum_period})`;

    const bbIn = document.querySelector('#mcx-input-bars-back');
    const rsiIn = document.querySelector('#mcx-input-rsi-period');
    const momIn = document.querySelector('#mcx-input-mom-period');
    if (bbIn && document.activeElement !== bbIn) bbIn.value = cfg.bars_back;
    if (rsiIn && document.activeElement !== rsiIn) rsiIn.value = cfg.rsi_period;
    if (momIn && document.activeElement !== momIn) momIn.value = cfg.momentum_period;

    const thRsi = document.querySelector('#mcx-th-rsi');
    const thMom = document.querySelector('#mcx-th-mom');
    if (thRsi) thRsi.textContent = `RSI (${cfg.rsi_period})`;
    if (thMom) thMom.textContent = `Momentum (${cfg.momentum_period})`;
  },

  async loadKnoxSettings() {
    if (this._settingsSynced) return;
    try {
      const savedLocal = localStorage.getItem('stratlab_mcx_knox_settings');
      if (savedLocal) {
        // Push user's saved settings to backend scanner once per session
        await fetch('/api/mcx/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(this._knoxSettings),
        });
        this._settingsSynced = true;
        return;
      }
      const res = await fetch('/api/mcx/settings');
      if (res.ok) {
        const data = await res.json();
        if (data && data.bars_back) {
          this._knoxSettings = {
            bars_back: Number(data.bars_back),
            rsi_period: Number(data.rsi_period),
            momentum_period: Number(data.momentum_period),
          };
          this.syncKnoxSettingsUI();
          this._settingsSynced = true;
        }
      }
    } catch (e) {
      console.debug('Load MCX Knoxville settings error:', e);
    }
  },

  async applyKnoxSettings() {
    const bbIn = document.querySelector('#mcx-input-bars-back');
    const rsiIn = document.querySelector('#mcx-input-rsi-period');
    const momIn = document.querySelector('#mcx-input-mom-period');
    const statusEl = document.querySelector('#mcx-knox-settings-status');

    const bars_back = Math.max(10, Math.min(500, parseInt(bbIn ? bbIn.value : 200, 10) || 200));
    const rsi_period = Math.max(2, Math.min(100, parseInt(rsiIn ? rsiIn.value : 14, 10) || 14));
    const momentum_period = Math.max(2, Math.min(100, parseInt(momIn ? momIn.value : 20, 10) || 20));

    this._knoxSettings = { bars_back, rsi_period, momentum_period };
    try {
      localStorage.setItem('stratlab_mcx_knox_settings', JSON.stringify(this._knoxSettings));
    } catch (e) {}
    this._chartDataCache = {};
    this.syncKnoxSettingsUI();

    try {
      const res = await fetch('/api/mcx/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this._knoxSettings),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.knox_settings) {
          this._knoxSettings = data.knox_settings;
          this.syncKnoxSettingsUI();
        }
        if (statusEl) {
          statusEl.textContent = `Applied (${bars_back} · ${rsi_period} · ${momentum_period})`;
          setTimeout(() => { if (statusEl) statusEl.textContent = ''; }, 2500);
        }
      }
    } catch (e) {
      console.error('Failed to update MCX Knoxville settings:', e);
    }

    this.pollOverview(true);
  },

  resetKnoxSettings() {
    const bbIn = document.querySelector('#mcx-input-bars-back');
    const rsiIn = document.querySelector('#mcx-input-rsi-period');
    const momIn = document.querySelector('#mcx-input-mom-period');
    if (bbIn) bbIn.value = 200;
    if (rsiIn) rsiIn.value = 14;
    if (momIn) momIn.value = 20;
    this.applyKnoxSettings();
  },

  setChartMode(mode) {
    this._chartMode = mode === 'knox' ? 'knox' : 'tv';
    try {
      localStorage.setItem('stratlab_mcx_chart_mode', this._chartMode);
    } catch (e) {}

    const btnTv = document.querySelector('#btn-mcx-mode-tv');
    const btnKnox = document.querySelector('#btn-mcx-mode-knox');
    const tvWrap = document.querySelector('#mcx-tv-chart-wrapper');
    const knoxWrap = document.querySelector('#mcx-knox-chart-wrapper');

    if (btnTv) btnTv.classList.toggle('active', this._chartMode === 'tv');
    if (btnKnox) btnKnox.classList.toggle('active', this._chartMode === 'knox');
    if (tvWrap) tvWrap.style.display = this._chartMode === 'tv' ? 'block' : 'none';
    if (knoxWrap) knoxWrap.style.display = this._chartMode === 'knox' ? 'block' : 'none';

    this.updateChartHeader();
    this.renderChart({ force: false });
    if (this._chartMode === 'knox') {
      requestAnimationFrame(() => this._resizeChartToContainer(!this._hasRenderedCandles));
    }
  },

  _resizeChartToContainer(fit = false) {
    const container = document.querySelector('#mcx-chart-container');
    if (!this._chartInstance || !container) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w > 0) {
      const opts = { width: w };
      if (h > 150) opts.height = h;
      this._chartInstance.applyOptions(opts);
      if (fit || this._pendingFit) {
        this._pendingFit = false;
        this._chartInstance.timeScale().fitContent();
      }
    }
  },

  toggleAutoFetch() {
    this._autoFetchEnabled = !this._autoFetchEnabled;
    const btn = document.querySelector('#btn-mcx-autofetch');
    if (btn) {
      btn.textContent = this._autoFetchEnabled ? '⚡ Auto-Fetch: ON (8s)' : '⏸ Auto-Fetch: PAUSED';
      btn.style.borderColor = '';
      btn.style.color = '';
      btn.classList.toggle('is-paused', !this._autoFetchEnabled);
    }
    if (this._autoFetchEnabled && this._chartMode === 'knox') {
      this.renderKnoxChart({ silent: true, force: true });
    }
  },

  fitChart() {
    if (this._chartInstance) {
      this._chartInstance.timeScale().fitContent();
    }
  },

  _syncPriceLines() {
    if (this._priceLines && this._priceLines.length > 0 && this._candleSeries) {
      this._priceLines.forEach(pl => {
        try { this._candleSeries.removePriceLine(pl); } catch (e) {}
      });
    }
    this._priceLines = [];
  },

  _clearKnoxOverlays() {
    this._renderedChartSig = null;
    if (this._knoxLineSeries && this._knoxLineSeries.length > 0 && this._chartInstance) {
      this._knoxLineSeries.forEach(s => {
        try { this._chartInstance.removeSeries(s); } catch (e) {}
      });
    }
    this._knoxLineSeries = [];

    if (this._priceLines && this._priceLines.length > 0 && this._candleSeries) {
      this._priceLines.forEach(pl => {
        try { this._candleSeries.removePriceLine(pl); } catch (e) {}
      });
    }
    this._priceLines = [];
  },

  toggleKnoxLines() {
    this._linesVisible = !this._linesVisible;
    const btn = document.querySelector('#btn-toggle-knox-lines');
    if (btn) btn.textContent = this._linesVisible ? 'Toggle Lines' : 'Show Lines';
    if (this._knoxLineSeries) {
      this._knoxLineSeries.forEach(s => {
        try { s.applyOptions({ visible: this._linesVisible }); } catch (e) {}
      });
    }
  },

  selectSymbolTimeframe(sym, tf) {
    if (!['15m', '1h', '3h'].includes(tf)) {
      tf = '15m';
    }
    this._activeCommodity = sym;
    this._activeTimeframe = tf;
    this._renderedChartSig = null;

    this.syncSelectionUI();
    this.updateChartHeader();
    this.renderChart({ force: false });
  },

  async checkZerodhaStatus(force = false) {
    const now = Date.now();
    if (!force && this._zerodhaAuthed !== null && (now - this._zerodhaCheckedAt) < 30000) {
      return;
    }
    this._zerodhaCheckedAt = now;
    try {
      const res = await fetch('/api/mcx/zerodha/login-url');
      const data = await res.json();
      const statusEl = document.querySelector('#mcx-zerodha-status');
      const btn = document.querySelector('#btn-mcx-zerodha');
      const wasAuthed = this._zerodhaAuthed;
      this._zerodhaAuthed = Boolean(data.authenticated);

      if (btn) {
        btn.style.background = '';
        btn.style.borderColor = '';
        btn.style.color = '';
        btn.classList.remove('mcx-zerodha-connected', 'mcx-zerodha-expired');
      }

      if (data.authenticated) {
        if (statusEl) {
          statusEl.textContent = data.user_name ? `✅ ${data.user_name} (${data.user_id || 'Kite'})` : '✅ Zerodha Connected';
        }
        if (btn) {
          btn.classList.add('mcx-zerodha-connected');
          btn.title = 'Zerodha Kite session active';
        }
        if (wasAuthed === false) {
          this._chartDataCache = {};
          if (this._chartMode === 'knox') {
            this.renderKnoxChart({ silent: true, force: true });
          }
        }
      } else {
        if (statusEl) {
          statusEl.textContent = data.token_expired ? 'Reconnect Zerodha (Expired)' : 'Connect Zerodha';
        }
        if (btn) {
          if (data.token_expired) {
            btn.classList.add('mcx-zerodha-expired');
            btn.title = data.auth_error || 'Daily Zerodha session expired — click to reconnect';
          } else {
            btn.title = 'Connect Zerodha Kite for live F&O feeds';
          }
        }
      }
    } catch (e) {
      console.debug('Zerodha status error:', e);
    }
  },

  toggleSound() {
    this._soundEnabled = !this._soundEnabled;
    const icon = document.querySelector('#mcx-sound-icon');
    const text = document.querySelector('#mcx-sound-text');
    if (icon) icon.textContent = this._soundEnabled ? '🔊' : '🔇';
    if (text) text.textContent = this._soundEnabled ? 'Sound: ON' : 'Sound: MUTED';
  },

  _audioCtx: null,
  _audioUnlocked: false,
  _globalAlertTimer: null,
  _toastHideTimer: null,

  unlockAudio() {
    if (this._audioUnlocked && this._audioCtx && this._audioCtx.state === 'running') return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!this._audioCtx) {
        this._audioCtx = new AudioCtx();
      }
      if (this._audioCtx.state === 'suspended') {
        this._audioCtx.resume().catch(() => {});
      }
      // Play a silent 1ms buffer to unlock mobile Safari / Chrome WebAudio on first tap
      const buf = this._audioCtx.createBuffer(1, 1, 22050);
      const src = this._audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(this._audioCtx.destination);
      src.start(0);
      this._audioUnlocked = true;
    } catch (e) {
      console.debug('Audio unlock skipped:', e);
    }
  },

  initGlobalAlerts() {
    const unlockOnce = () => {
      this.unlockAudio();
      document.removeEventListener('pointerdown', unlockOnce);
      document.removeEventListener('touchstart', unlockOnce);
      document.removeEventListener('keydown', unlockOnce);
    };
    document.addEventListener('pointerdown', unlockOnce, { passive: true });
    document.addEventListener('touchstart', unlockOnce, { passive: true });
    document.addEventListener('keydown', unlockOnce, { passive: true });

    if (!this._globalAlertTimer) {
      // Seed initial seen alerts quietly and poll every 4s when user is on any other tab
      this.pollGlobalAlerts();
      this._globalAlertTimer = setInterval(() => {
        if (!document.hidden && App.State.activeTab !== 'mcx') {
          this.pollGlobalAlerts();
        }
      }, 4000);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          if (App.State.activeTab === 'mcx') {
            this.pollOverview(false);
          } else {
            this.pollGlobalAlerts();
          }
        }
      });
    }
  },

  async pollGlobalAlerts() {
    try {
      const res = await fetch(`/api/mcx/alerts?limit=5&_t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const alerts = await res.json();
      if (Array.isArray(alerts)) {
        this._notifyNewAlerts(alerts);
      }
    } catch (e) {
      console.debug('Global alert poll error:', e);
    }
  },

  playChime() {
    if (!this._soundEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!this._audioCtx) {
        this._audioCtx = new AudioCtx();
      }
      const ctx = this._audioCtx;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1760, ctx.currentTime + 0.12);
      osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.25);
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.35);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    } catch (e) {
      console.debug('Audio chime error:', e);
    }
    try {
      if (navigator && typeof navigator.vibrate === 'function') {
        navigator.vibrate([160, 70, 160]);
      }
    } catch (e) {}
  },

  async pollOverview(forceChart = false) {
    if (App.State.activeTab !== 'mcx') return;
    try {
      const res = await fetch(`/api/mcx/overview?_t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      if (App.State.activeTab !== 'mcx') return;
      const data = await res.json();
      if (data.knox_settings) {
        const panel = document.querySelector('#mcx-knox-settings-panel');
        if (!panel || panel.style.display === 'none' || !panel.style.display) {
          this._knoxSettings = {
            bars_back: Number(data.knox_settings.bars_back) || 200,
            rsi_period: Number(data.knox_settings.rsi_period) || 14,
            momentum_period: Number(data.knox_settings.momentum_period) || 20,
          };
          this.syncKnoxSettingsUI();
        }
      }
      this._commoditiesData = data.commodities;
      this.updateMatrix(data.commodities);
      this.updateAlerts(data.recent_alerts);
      this.updateChartHeader();

      if (forceChart) {
        this.renderChart({ force: this._chartMode === 'knox' });
      } else if (this._chartMode === 'knox' && this._candleSeries && this._lastChartData && this._lastChartData.symbol === this._activeCommodity) {
        const activeComm = data.commodities && data.commodities[this._activeCommodity];
        const liveLtp = activeComm ? Number(activeComm.latest_price) : 0;
        const candles = this._lastChartData.candles;
        if (candles && candles.length > 0 && Number.isFinite(liveLtp) && liveLtp > 0) {
          const lastBar = candles[candles.length - 1];
          if (lastBar && lastBar.close > 0 && Math.abs(liveLtp - lastBar.close) / lastBar.close < 0.2) {
            const updatedBar = {
              time: lastBar.time,
              open: lastBar.open,
              high: Math.max(lastBar.high, liveLtp),
              low: Math.min(lastBar.low, liveLtp),
              close: liveLtp,
            };
            candles[candles.length - 1] = updatedBar;
            try { this._candleSeries.update(updatedBar); } catch (e) {}
          }
        }
      }
    } catch (err) {
      console.debug('MCX poll error:', err);
    }
  },

  isNseIndex(sym) {
    return sym === 'NIFTY50' || sym === 'BANKNIFTY';
  },

  formatInstrumentPrice(sym, value, compact = false) {
    const num = Number(value);
    const fmt = compact
      ? num.toLocaleString('en-IN')
      : num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return this.isNseIndex(sym) ? fmt : `₹ ${fmt}`;
  },

  updateMatrix(commodities) {
    if (!commodities) return;
    ['CRUDEOIL', 'GOLD', 'SILVER', 'NIFTY50', 'BANKNIFTY'].forEach(sym => {
      const item = commodities[sym];
      if (!item) return;

      const priceEl = document.querySelector(`#mcx-price-${sym}`);
      const changeEl = document.querySelector(`#mcx-change-${sym}`);
      const rangeEl = document.querySelector(`#mcx-range-${sym}`);

      // Live price with tick flash animation
      if (priceEl && item.latest_price > 0) {
        const prevPrice = this._prevPrices[sym];
        const currentPrice = Number(item.latest_price);
        priceEl.textContent = this.formatInstrumentPrice(sym, currentPrice, false);

        if (prevPrice !== undefined && prevPrice > 0) {
          if (currentPrice > prevPrice) {
            priceEl.classList.remove('flash-up', 'flash-down');
            void priceEl.offsetWidth; // retrigger CSS animation
            priceEl.classList.add('flash-up');
          } else if (currentPrice < prevPrice) {
            priceEl.classList.remove('flash-up', 'flash-down');
            void priceEl.offsetWidth;
            priceEl.classList.add('flash-down');
          }
        }
        this._prevPrices[sym] = currentPrice;
      }

      if (changeEl && item.change_pct !== undefined) {
        const isUp = Number(item.change_pct) >= 0;
        const sign = isUp ? '+' : '';
        const arrow = isUp ? '▲' : '▼';
        const ptsText = item.change_pts !== undefined ? ` (${sign}${Number(item.change_pts).toFixed(2)})` : '';
        changeEl.textContent = `${arrow} ${sign}${Number(item.change_pct).toFixed(2)}%`;
        changeEl.title = `${arrow} ${sign}${Number(item.change_pct).toFixed(2)}%${ptsText}`;
        changeEl.style.color = '';
        changeEl.classList.toggle('mcx-change-up', isUp);
        changeEl.classList.toggle('mcx-change-down', !isUp);
      }

      if (rangeEl && (item.day_high > 0 || item.day_low > 0)) {
        rangeEl.textContent = `H: ${this.formatInstrumentPrice(sym, item.day_high, true)}  L: ${this.formatInstrumentPrice(sym, item.day_low, true)}`;
      }

      ['15m', '1h', '3h'].forEach(tf => {
        const tfData = item.timeframes && item.timeframes[tf];
        if (!tfData) return;

        const badge = document.querySelector(`#mcx-signal-${sym}-${tf}`);
        const rsiEl = document.querySelector(`#mcx-rsi-${sym}-${tf}`);
        const momEl = document.querySelector(`#mcx-mom-${sym}-${tf}`);

        if (rsiEl) rsiEl.textContent = (tfData.rsi !== null && tfData.rsi !== undefined) ? Number(tfData.rsi).toFixed(1) : '--';
        if (momEl) momEl.textContent = (tfData.momentum !== null && tfData.momentum !== undefined) ? (tfData.momentum > 0 ? `+${Number(tfData.momentum).toFixed(2)}` : Number(tfData.momentum).toFixed(2)) : '--';

        if (badge) {
          badge.style.background = '';
          badge.style.color = '';
          badge.style.borderColor = '';
          badge.classList.remove('mcx-sig-bull', 'mcx-sig-bear', 'mcx-sig-neutral');
          if (tfData.signal === 'BULLISH') {
            badge.textContent = `🟢 ${tf} BUY`;
            badge.classList.add('mcx-sig-bull');
          } else if (tfData.signal === 'BEARISH') {
            badge.textContent = `🔴 ${tf} SELL`;
            badge.classList.add('mcx-sig-bear');
          } else {
            badge.textContent = tf;
            badge.classList.add('mcx-sig-neutral');
          }
        }
      });
    });
  },

  _formatCleanSignalLabel(alert) {
    if (!alert) return 'SIGNAL';
    const raw = String(alert.signal_label || '');
    const isTest = raw.includes('[TEST]');
    const isBuy = String(alert.signal || '').toUpperCase() === 'BUY';
    return `${isBuy ? '🟢 BUY SIGNAL' : '🔴 SELL SIGNAL'}${isTest ? ' [TEST]' : ''}`;
  },

  _notifyNewAlerts(alerts) {
    if (!Array.isArray(alerts) || alerts.length === 0) {
      this._alertsInitialized = true;
      return;
    }

    const newest = alerts[0];
    let shouldTrigger = false;
    if (!this._alertsInitialized) {
      this._alertsInitialized = true;
      alerts.forEach(a => {
        if (a && a.id) this._seenAlertIds.add(a.id);
      });
      if (newest && String(newest.signal_label || '').includes('[TEST]')) {
        shouldTrigger = true;
      }
    } else if (newest && !this._seenAlertIds.has(newest.id)) {
      this._seenAlertIds.add(newest.id);
      shouldTrigger = true;
    }

    if (!shouldTrigger || !newest) return;

    this.playChime();
    if (App.State.activeTab === 'mcx') {
      this.showBanner(newest);
    }
    this.showFloatingToast(newest);

    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(`🚨 F&O Signal Alert!`, {
          body: `${newest.commodity_name} (${newest.timeframe}) -> ${this._formatCleanSignalLabel(newest)} at ${this.formatInstrumentPrice(newest.symbol, newest.price, false)}`,
          icon: '/static/favicon.ico',
        });
      } catch (e) {}
    }
  },

  showFloatingToast(alert) {
    if (!alert) return;
    let toast = document.querySelector('#mcx-floating-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'mcx-floating-toast';
      toast.className = 'mcx-floating-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }

    const isBear = String(alert.signal || '').toUpperCase() !== 'BUY' &&
      String(alert.signal_label || '').toUpperCase().includes('BEAR');
    toast.classList.toggle('is-bearish', isBear);
    const label = this._formatCleanSignalLabel(alert);
    const priceStr = this.formatInstrumentPrice(alert.symbol, alert.price, false);

    toast.innerHTML = `
      <div class="mcx-toast-body">
        <div class="mcx-toast-head">
          <span class="mcx-toast-icon">${alert.icon || '🚨'}</span>
          <strong class="mcx-toast-title">${label}</strong>
        </div>
        <div class="mcx-toast-desc">${alert.commodity_name || alert.symbol} (${alert.timeframe}) • ${priceStr}</div>
      </div>
      <div class="mcx-toast-actions">
        <button type="button" class="btn-primary btn-xs" id="mcx-toast-view-btn">Chart</button>
        <button type="button" class="btn-subtle btn-xs" id="mcx-toast-close-btn" aria-label="Dismiss alert">✕</button>
      </div>
    `;

    const viewBtn = toast.querySelector('#mcx-toast-view-btn');
    const closeBtn = toast.querySelector('#mcx-toast-close-btn');
    if (viewBtn) {
      viewBtn.onclick = () => {
        toast.classList.remove('is-visible');
        if (App.Router && App.State.activeTab !== 'mcx') {
          App.Router.switchTab('mcx');
        }
        setTimeout(() => this.viewChartForAlert(alert.symbol, alert.timeframe), 60);
      };
    }
    if (closeBtn) {
      closeBtn.onclick = () => toast.classList.remove('is-visible');
    }

    toast.classList.add('is-visible');
    if (this._toastHideTimer) clearTimeout(this._toastHideTimer);
    this._toastHideTimer = setTimeout(() => {
      toast.classList.remove('is-visible');
    }, 9000);
  },

  updateAlerts(alerts) {
    if (!alerts || !Array.isArray(alerts)) return;
    const tbody = document.querySelector('#mcx-alerts-tbody');
    const countBadge = document.querySelector('#mcx-alerts-count');
    if (countBadge) countBadge.textContent = `${alerts.length} Signals`;
    if (!tbody) return;

    if (alerts.length === 0) {
      this._alertsInitialized = true;
      tbody.innerHTML = `
        <tr>
          <td colspan="8" class="mcx-alerts-empty">
            Monitoring F&amp;O instruments continuously. Any new 15m, 1h, or 3h signal will appear here automatically!
          </td>
        </tr>
      `;
      return;
    }

    this._notifyNewAlerts(alerts);

    // Build table rows using semantic theme-aware classes
    tbody.innerHTML = alerts.map(a => {
      const isBull = a.signal === 'BUY';
      const dirCls = isBull ? 'is-bull' : 'is-bear';
      const cleanLbl = this._formatCleanSignalLabel(a);

      return `
        <tr class="mcx-alert-row">
          <td class="mcx-alert-time">${a.candle_time || a.timestamp}</td>
          <td class="mcx-alert-comm">${a.icon || '🔥'} ${a.commodity_name}</td>
          <td style="text-align: center;"><span class="mcx-alert-tf">${a.timeframe}</span></td>
          <td><span class="mcx-alert-sig ${dirCls}">${cleanLbl}</span></td>
          <td class="mcx-alert-price">${this.formatInstrumentPrice(a.symbol, a.price, false)}</td>
          <td class="mcx-alert-num">${Number(a.rsi).toFixed(1)}</td>
          <td class="mcx-alert-num">${a.momentum > 0 ? '+' : ''}${Number(a.momentum).toFixed(2)}</td>
          <td style="text-align: center;">
            <div style="display: inline-flex; gap: 4px; align-items: center;">
              <button class="btn-subtle btn-xs" onclick="App.MCX.viewChartForAlert('${a.symbol}', '${a.timeframe}')">Chart</button>
              <button class="btn-primary btn-xs" onclick="App.MCX.openPaperTrade('${a.symbol}', '${a.signal}', 'Knoxville Divergence')">Trade</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  },

  showBanner(alert) {
    const banner = document.querySelector('#mcx-alert-banner');
    const title = document.querySelector('#mcx-banner-title');
    const desc = document.querySelector('#mcx-banner-desc');
    const icon = document.querySelector('#mcx-banner-icon');
    if (!banner) return;

    const isBear = String(alert.signal || '').toUpperCase() !== 'BUY' &&
      String(alert.signal_label || '').toUpperCase().includes('BEAR');
    banner.classList.toggle('mcx-banner-bearish', isBear);
    if (icon) icon.textContent = alert.icon || '🚨';
    if (title) title.textContent = `🚨 ${this._formatCleanSignalLabel(alert)}!`;
    if (desc) desc.textContent = `${alert.commodity_name} (${alert.timeframe}) confirmed at ${alert.price} on candle close.`;
    banner.style.display = 'flex';
  },

  openPaperTrade(symOverride = null, sideOverride = null, strategyOverride = 'Knoxville Divergence') {
    if (!window.App || !App.Paper) return;
    const rawSym = symOverride || this._activeCommodity || 'CRUDEOIL';
    const isIdx = this.isNseIndex(rawSym);
    const paperSym = isIdx ? (rawSym === 'NIFTY50' ? 'NIFTY' : rawSym) : rawSym;
    const cData = this._commoditiesData && this._commoditiesData[rawSym];
    const ltp = cData && cData.latest_price > 0 ? Number(cData.latest_price) : 0;
    const instType = isIdx ? 'OPTION' : 'FUTURE';
    App.Paper.prefillOrder(paperSym, isIdx ? 0 : ltp, strategyOverride, instType, sideOverride);
  },

  selectChartCommodity(sym) {
    this.selectSymbolTimeframe(sym, this._activeTimeframe);
  },

  selectChartTimeframe(tf) {
    this.selectSymbolTimeframe(this._activeCommodity, tf);
  },

  viewChartForAlert(sym, tf) {
    this._chartMode = 'knox';
    try {
      localStorage.setItem('stratlab_mcx_chart_mode', 'knox');
    } catch (e) {}
    const btnTv = document.querySelector('#btn-mcx-mode-tv');
    const btnKnox = document.querySelector('#btn-mcx-mode-knox');
    const tvWrap = document.querySelector('#mcx-tv-chart-wrapper');
    const knoxWrap = document.querySelector('#mcx-knox-chart-wrapper');
    if (btnTv) btnTv.classList.remove('active');
    if (btnKnox) btnKnox.classList.add('active');
    if (tvWrap) tvWrap.style.display = 'none';
    if (knoxWrap) knoxWrap.style.display = 'block';

    this.selectSymbolTimeframe(sym, tf);
    const container = document.querySelector('#mcx-chart-container') || document.querySelector('#mcx-knox-chart-wrapper');
    if (container) container.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },

  updateChartTitle() {
    this.updateChartHeader();
  },

  getTvDirectSymbol(sym) {
    const map = {
      'CRUDEOIL': 'MCX:CRUDEOIL1!',
      'GOLD': 'MCX:GOLD1!',
      'SILVER': 'MCX:SILVER1!',
      'NIFTY50': 'NSE:NIFTY',
      'BANKNIFTY': 'NSE:BANKNIFTY',
    };
    return map[sym] || `MCX:${sym || 'CRUDEOIL'}1!`;
  },

  getTvWidgetSymbol(sym) {
    const map = {
      'CRUDEOIL': 'TVC:USOIL',
      'GOLD': 'OANDA:XAUUSD',
      'SILVER': 'OANDA:XAGUSD',
      'NIFTY50': 'NSE:NIFTY',
      'BANKNIFTY': 'NSE:BANKNIFTY',
    };
    return map[sym] || 'TVC:USOIL';
  },

  getTvInterval(tf) {
    const map = { '15m': '15', '1h': '60', '3h': '180' };
    return map[tf] || '15';
  },

  updateChartHeader() {
    const sym = this._activeCommodity;
    const tf = this._activeTimeframe;
    const names = {
      'CRUDEOIL': 'Crude Oil',
      'GOLD': 'Gold',
      'SILVER': 'Silver',
      'NIFTY50': 'NIFTY 50',
      'BANKNIFTY': 'NIFTY BANK',
    };
    const icons = {
      'CRUDEOIL': '🛢️',
      'GOLD': '🪙',
      'SILVER': '🥈',
      'NIFTY50': '📈',
      'BANKNIFTY': '🏦',
    };

    const isIdx = this.isNseIndex(sym);
    const tvSym = this.getTvDirectSymbol(sym);
    const widgetSym = this.getTvWidgetSymbol(sym);
    const name = names[sym] || sym;
    const icon = icons[sym] || '📈';

    const title = document.querySelector('#mcx-chart-title');
    const iconEl = document.querySelector('#mcx-chart-icon');
    const currPriceEl = document.querySelector('#mcx-chart-curr-price');
    const activeBadge = document.querySelector('#mcx-chart-active-lines-badge');
    const statsEl = document.querySelector('#mcx-chart-indicator-stats');
    const tvBtn = document.querySelector('#btn-open-tv-chart');
    const tvBtnText = document.querySelector('#btn-open-tv-chart-text');
    const sourceBadge = document.querySelector('#mcx-chart-source-badge');
    const tvFeedNote = document.querySelector('#mcx-tv-feed-note');

    if (title) {
      title.textContent = this._chartMode === 'tv'
        ? `${name} (${tf}) • TradingView`
        : `${name} (${tf})`;
    }
    if (iconEl) iconEl.textContent = icon;

    const cachedChartForHeader = this._chartDataCache && this._chartDataCache[`${sym}_${tf}`];
    if (sourceBadge) {
      if (this._chartMode === 'tv') {
        sourceBadge.textContent = `TradingView: ${widgetSym}`;
        sourceBadge.classList.remove('mcx-src-zerodha', 'mcx-src-yahoo', 'mcx-src-fallback');
        sourceBadge.style.background = '';
        sourceBadge.style.color = '';
        sourceBadge.style.borderColor = '';
      } else if (cachedChartForHeader && cachedChartForHeader.source) {
        const cSrc = cachedChartForHeader.source;
        const cIdx = cachedChartForHeader.exchange === 'NSE' || isIdx;
        sourceBadge.classList.remove('mcx-src-zerodha', 'mcx-src-yahoo', 'mcx-src-fallback');
        if (cSrc === 'groww' || cSrc === 'zerodha') {
          sourceBadge.textContent = cIdx ? '🟢 Groww Live NSE' : '🟢 Zerodha Live MCX';
          sourceBadge.classList.add('mcx-src-zerodha');
        } else if (cSrc === 'upstox') {
          sourceBadge.textContent = cIdx ? '🟢 Upstox Live NSE' : '🟢 Upstox Live MCX INR';
          sourceBadge.classList.add('mcx-src-zerodha');
        } else {
          sourceBadge.textContent = '⚠️ Synthetic Fallback';
          sourceBadge.classList.add('mcx-src-fallback');
        }
      } else {
        sourceBadge.textContent = isIdx ? 'Loading NSE…' : 'Loading MCX…';
        sourceBadge.classList.remove('mcx-src-zerodha', 'mcx-src-yahoo', 'mcx-src-fallback');
      }
    }

    if (tvFeedNote) {
      const feedKind = isIdx ? 'Live NSE index benchmark' : 'Live global benchmark';
      tvFeedNote.innerHTML = `📈 Streaming TradingView Advanced Chart (<strong class="mcx-accent-blue">${widgetSym}</strong> • ${feedKind}) — Switch to <strong class="mcx-accent-green">F&amp;O Live Chart</strong> for clean divergence lines or open <strong class="mcx-accent-strong">${tvSym}</strong> directly.`;
    }

    if (tvBtn) {
      tvBtn.href = `https://in.tradingview.com/chart/?symbol=${encodeURIComponent(tvSym)}`;
    }
    if (tvBtnText) {
      tvBtnText.textContent = `🚀 Open ${tvSym} in TradingView`;
    }

    const cData = this._commoditiesData && this._commoditiesData[sym];
    const cachedChart = this._chartDataCache && this._chartDataCache[`${sym}_${tf}`];
    if (cData) {
      if (currPriceEl && cData.latest_price > 0) {
        currPriceEl.textContent = this.formatInstrumentPrice(sym, cData.latest_price, false);
      }
      const tfData = cData.timeframes && cData.timeframes[tf];
      if (statsEl && tfData) {
        const rsiStr = (tfData.rsi !== null && tfData.rsi !== undefined) ? Number(tfData.rsi).toFixed(1) : '--';
        const momStr = (tfData.momentum !== null && tfData.momentum !== undefined) ? (tfData.momentum > 0 ? `+${Number(tfData.momentum).toFixed(2)}` : Number(tfData.momentum).toFixed(2)) : '--';
        statsEl.textContent = `RSI: ${rsiStr} | Mom: ${momStr}`;
      }
      if (activeBadge) {
        const actCount = Number(
          (this._chartMode === 'knox' && cachedChart && cachedChart.active_lines_count !== undefined)
            ? cachedChart.active_lines_count
            : (tfData && tfData.active_lines_count !== undefined ? tfData.active_lines_count : 0)
        );
        activeBadge.textContent = `${actCount} Active`;
        activeBadge.classList.toggle('mcx-rays-idle', actCount <= 0);
        activeBadge.style.background = '';
        activeBadge.style.color = '';
      }
    }
  },

  _renderTvFallback(host, reasonText) {
    if (!host) return;
    const tvDirectSym = this.getTvDirectSymbol(this._activeCommodity);
    host.innerHTML = `<div class="mcx-tv-fallback">
      <div class="mcx-tv-fallback-title">TradingView Live Embed Unavailable</div>
      <p class="mcx-tv-fallback-sub">${reasonText}</p>
      <div style="display: flex; gap: 10px; flex-wrap: wrap; justify-content: center;">
        <button type="button" class="btn-primary" onclick="App.MCX.setChartMode('knox')">🇮🇳 Switch to F&amp;O Live Chart</button>
        <button type="button" class="btn-subtle" onclick="App.MCX.renderTradingViewWidget(true)">🔄 Retry TradingView</button>
        <a href="https://in.tradingview.com/chart/?symbol=${encodeURIComponent(tvDirectSym)}" target="_blank" rel="noopener noreferrer" class="btn-subtle" style="text-decoration: none;">🚀 Open ${tvDirectSym} on TradingView ↗</a>
      </div>
    </div>`;
  },

  renderTradingViewWidget(force = false) {
    const host = document.querySelector('#mcx-tv-widget-host');
    if (!host) return;

    if (this._tvLoadTimer) {
      clearTimeout(this._tvLoadTimer);
      this._tvLoadTimer = null;
    }

    const isDark = document.documentElement.classList.contains('dark-theme');
    const tvTheme = isDark ? 'dark' : 'light';
    const widgetSym = this.getTvWidgetSymbol(this._activeCommodity);
    if (this.isNseIndex(this._activeCommodity)) {
      this._tvRenderedKey = null;
      this._tvRenderedTheme = tvTheme;
      this._renderTvFallback(
        host,
        `TradingView restricts external iframe embedding for <strong>${widgetSym}</strong> ("This symbol isn't available here"). Switch to our <strong>F&amp;O Live Chart</strong> for real-time Groww/Upstox NSE candles, or open directly on TradingView.`
      );
      return;
    }
    const tvInterval = this.getTvInterval(this._activeTimeframe);
    const key = `${widgetSym}_${tvInterval}_${tvTheme}`;
    if (!force && this._tvRenderedKey === key && host.querySelector('iframe')) {
      return;
    }
    this._tvRenderedKey = key;
    this._tvRenderedTheme = tvTheme;

    host.innerHTML = '';
    const wrapper = document.createElement('div');
    wrapper.className = 'tradingview-widget-container';
    wrapper.style.cssText = 'width: 100%; height: 100%; position: relative;';

    const widgetDiv = document.createElement('div');
    widgetDiv.className = 'tradingview-widget-container__widget';
    widgetDiv.style.cssText = 'width: 100%; height: 100%;';

    const config = {
      autosize: true,
      symbol: widgetSym,
      interval: tvInterval,
      timezone: 'Asia/Kolkata',
      theme: tvTheme,
      style: '1',
      locale: 'in',
      allow_symbol_change: true,
      hide_side_toolbar: false,
      save_image: false,
      calendar: false,
      studies: ['STD;RSI'],
      support_host: 'https://www.tradingview.com',
    };

    const script = document.createElement('script');
    script.type = 'text/javascript';
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.async = true;
    script.text = JSON.stringify(config);
    script.onerror = () => {
      if (this._tvLoadTimer) {
        clearTimeout(this._tvLoadTimer);
        this._tvLoadTimer = null;
      }
      this._renderTvFallback(
        host,
        'External TradingView widget scripts could not be loaded in this environment. Switch to our F&O Live Chart or launch TradingView in a new tab.'
      );
    };

    wrapper.appendChild(widgetDiv);
    wrapper.appendChild(script);
    host.appendChild(wrapper);

    // Guard against silent CDN/iframe block leaving an empty blank rectangle
    this._tvLoadTimer = setTimeout(() => {
      if (App.State.activeTab !== 'mcx' || this._chartMode !== 'tv') return;
      const frame = host.querySelector('iframe');
      if (!frame || frame.offsetHeight < 40) {
        this._renderTvFallback(
          host,
          'TradingView embed did not render an interactive chart frame (blocked by browser/network or ad-shield). Switch to F&O Live Chart or open TradingView directly.'
        );
      }
    }, 5000);

    const syncEl = document.querySelector('#mcx-chart-last-sync');
    if (syncEl) syncEl.textContent = `Streaming ${widgetSym} (${this._activeTimeframe})`;
  },

  renderChart(options = {}) {
    this.updateChartHeader();
    if (this._chartMode === 'tv') {
      this.renderTradingViewWidget(Boolean(options.force));
      return Promise.resolve();
    }
    return this.renderKnoxChart(options);
  },

  _ensureChartInit(container) {
    if (this._chartInstance && this._candleSeries) {
      if (container.clientWidth > 0) {
        this._chartInstance.applyOptions({ width: container.clientWidth });
      }
      return;
    }

    if (typeof LightweightCharts === 'undefined') {
      throw new Error('LightweightCharts library is not loaded yet.');
    }

    const isDark = document.documentElement.classList.contains('dark-theme');

    // Preserve themed loading indicator overlay
    container.innerHTML = `<div id="mcx-chart-loading" class="mcx-chart-loading"><span class="mcx-chart-loading-text">Loading live F&amp;O chart…</span></div>`;

    const mcxInitHeight = Math.max(300, container.clientHeight || (window.innerWidth <= 768 ? 340 : 500));
    const chart = LightweightCharts.createChart(container, {
      width: container.clientWidth || 800,
      height: mcxInitHeight,
      handleScroll: { vertTouchDrag: false },
      layout: {
        background: { color: isDark ? '#080a0f' : '#ffffff' },
        textColor: isDark ? '#cbd5e1' : '#57534e',
        fontSize: 11,
        fontFamily: 'Plus Jakarta Sans, system-ui, -apple-system, sans-serif',
      },
      localization: {
        timeFormatter: (time) => {
          if (typeof time !== 'number') return String(time);
          return new Date(time * 1000).toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata',
            day: '2-digit',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });
        },
      },
      grid: {
        vertLines: { color: isDark ? '#141414' : 'rgba(168, 142, 110, 0.12)' },
        horzLines: { color: isDark ? '#141414' : 'rgba(168, 142, 110, 0.12)' },
      },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
        vertLine: {
          color: isDark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(28, 25, 23, 0.28)',
          width: 1,
          style: LightweightCharts.LineStyle.Dashed,
          labelBackgroundColor: isDark ? '#181818' : '#f5f0e6',
        },
        horzLine: {
          color: isDark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(28, 25, 23, 0.28)',
          width: 1,
          style: LightweightCharts.LineStyle.Dashed,
          labelBackgroundColor: isDark ? '#181818' : '#f5f0e6',
        },
      },
      rightPriceScale: {
        borderColor: isDark ? '#222222' : 'rgba(168, 142, 110, 0.28)',
        textColor: isDark ? '#a1a1aa' : '#57534e',
        autoScale: true,
      },
      timeScale: {
        borderColor: isDark ? '#222222' : 'rgba(168, 142, 110, 0.28)',
        textColor: isDark ? '#a1a1aa' : '#57534e',
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time, tickMarkType) => {
          if (typeof time !== 'number') return String(time);
          const d = new Date(time * 1000);
          if (tickMarkType <= 2) {
            return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
          }
          return d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
        },
      },
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#22c55e',
      downColor: '#ef4444',
      borderVisible: true,
      borderColor: '#22c55e',
      borderUpColor: '#22c55e',
      borderDownColor: '#ef4444',
      wickUpColor: '#22c55e',
      wickDownColor: '#ef4444',
    });

    this._chartInstance = chart;
    this._candleSeries = candleSeries;

    if (this._resizeObserver) {
      try { this._resizeObserver.disconnect(); } catch (e) {}
    }
    this._resizeObserver = new ResizeObserver((entries) => {
      if (!entries || !entries.length || !this._chartInstance) return;
      const rect = entries[0].contentRect;
      if (rect.width > 0) {
        const opts = { width: rect.width };
        if (rect.height > 150) opts.height = rect.height;
        this._chartInstance.applyOptions(opts);
        if (this._pendingFit) {
          this._pendingFit = false;
          this._chartInstance.timeScale().fitContent();
        }
      }
    });
    this._resizeObserver.observe(container);
  },

  async warmupDefaultChart() {
    try {
      const cfg = this._knoxSettings || { bars_back: 200, rsi_period: 14, momentum_period: 20 };
      const sym = this._activeCommodity || 'CRUDEOIL';
      const tf = this._activeTimeframe || '15m';
      const cacheKey = `${sym}_${tf}`;
      if (this._chartDataCache[cacheKey]) return;
      const params = new URLSearchParams({
        symbol: sym,
        timeframe: tf,
        force: 'false',
        bars_back: cfg.bars_back,
        rsi_period: cfg.rsi_period,
        momentum_period: cfg.momentum_period,
      });
      const res = await fetch(`/api/mcx/chart?${params.toString()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data && Array.isArray(data.candles) && data.candles.length) {
        this._chartDataCache[cacheKey] = data;
      }
    } catch (e) {}
  },

  async _warmSiblingCharts() {
    if (this._siblingsWarmed) return;
    this._siblingsWarmed = true;
    const cfg = this._knoxSettings || { bars_back: 200, rsi_period: 14, momentum_period: 20 };
    const activeSym = this._activeCommodity || 'CRUDEOIL';
    const targets = [
      ['CRUDEOIL', '15m'],
      ['GOLD', '15m'],
      ['SILVER', '15m'],
      ['NIFTY50', '15m'],
      ['BANKNIFTY', '15m'],
      [activeSym, '1h'],
      [activeSym, '3h'],
    ];
    await Promise.all(targets.map(async ([sym, tf]) => {
      const k = `${sym}_${tf}`;
      if (this._chartDataCache[k]) return;
      try {
        const params = new URLSearchParams({
          symbol: sym,
          timeframe: tf,
          force: 'false',
          bars_back: cfg.bars_back,
          rsi_period: cfg.rsi_period,
          momentum_period: cfg.momentum_period,
        });
        const res = await fetch(`/api/mcx/chart?${params.toString()}`, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data && Array.isArray(data.candles) && data.candles.length) {
            this._chartDataCache[k] = data;
          }
        }
      } catch (e) {}
    }));
  },

  async renderKnoxChart({ silent = false, force = false } = {}) {
    if (silent && App.State.activeTab !== 'mcx') return;
    const container = document.querySelector('#mcx-chart-container');
    if (!container) return;

    if (this._chartAbortCtrl && (!silent || force)) {
      try { this._chartAbortCtrl.abort(); } catch (e) {}
    }
    const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._chartAbortCtrl = abortCtrl;
    this._chartFetching = true;

    const reqId = ++this._chartReqId;
    const cacheKey = `${this._activeCommodity}_${this._activeTimeframe}`;
    const isSwitching = this._lastRenderedKey !== cacheKey;
    let loading = document.querySelector('#mcx-chart-loading');

    const setLoadingMessage = (html, show) => {
      loading = document.querySelector('#mcx-chart-loading');
      if (!loading) return;
      if (html !== null) loading.innerHTML = html;
      loading.style.display = show ? 'flex' : 'none';
    };

    const updateSourceIndicators = (data) => {
      const sourceBadge = document.querySelector('#mcx-chart-source-badge');
      const sourceBanner = document.querySelector('#mcx-knox-source-banner');
      const sourceBannerText = document.querySelector('#mcx-knox-source-banner-text');
      const syncEl = document.querySelector('#mcx-chart-last-sync');

      const src = data.source || 'calibrated';
      const isIdx = data.exchange === 'NSE' || this.isNseIndex(data.symbol || this._activeCommodity);
      if (sourceBadge && this._chartMode === 'knox') {
        sourceBadge.classList.remove('mcx-src-zerodha', 'mcx-src-yahoo', 'mcx-src-fallback');
        sourceBadge.style.background = '';
        sourceBadge.style.color = '';
        sourceBadge.style.borderColor = '';
        if (src === 'groww' || src === 'zerodha') {
          sourceBadge.textContent = isIdx ? '🟢 Groww Live NSE' : '🟢 Zerodha Live MCX';
          sourceBadge.classList.add('mcx-src-zerodha');
        } else if (src === 'upstox') {
          sourceBadge.textContent = isIdx ? '🟢 Upstox Live NSE' : '🟢 Upstox Live MCX INR';
          sourceBadge.classList.add('mcx-src-zerodha');
        } else {
          sourceBadge.textContent = '⚠️ Synthetic Fallback';
          sourceBadge.classList.add('mcx-src-fallback');
        }
      }

      if (sourceBanner) {
        sourceBanner.style.display = 'none';
      }

      if (syncEl) {
        const nowStr = new Date().toLocaleTimeString('en-IN', { hour12: false });
        syncEl.textContent = `Last Sync: ${nowStr} (${src.toUpperCase()})`;
      }
    };

    let loadingDelayTimer = null;
    if (!silent && !this._chartDataCache[cacheKey]) {
      loadingDelayTimer = setTimeout(() => {
        if (reqId === this._chartReqId && !this._chartDataCache[cacheKey]) {
          setLoadingMessage(`<span class="mcx-chart-loading-text">Loading live F&amp;O chart…</span>`, true);
        }
      }, 150);
    }

    const applyChartData = (data, shouldFit) => {
      if (!data || !Array.isArray(data.candles) || data.candles.length === 0) {
        throw new Error('No candlestick data available.');
      }

      // Sanitize, sort, and deduplicate candles by ascending timestamp
      const cleanCandles = [];
      const seenTimes = new Set();
      data.candles.forEach(c => {
        if (!c) return;
        const t = Number(c.time);
        const op = Number(c.open), hi = Number(c.high), lo = Number(c.low), cl = Number(c.close);
        if (![t, op, hi, lo, cl].every(Number.isFinite)) return;
        if (seenTimes.has(t)) return;
        seenTimes.add(t);
        cleanCandles.push({
          time: t,
          open: op,
          high: Math.max(hi, op, cl),
          low: Math.min(lo, op, cl),
          close: cl,
        });
      });
      cleanCandles.sort((a, b) => a.time - b.time);

      if (cleanCandles.length === 0) {
        throw new Error('All returned candles were invalid.');
      }

      const lastRaw = data.candles[data.candles.length - 1] || {};
      const cfg = data.knox_settings || this._knoxSettings || {};
      const renderSig = `${data.symbol}|${data.timeframe}|${data.source}|${data.fetched_at}|${data.candles.length}|${lastRaw.time}|${lastRaw.close}|${cfg.bars_back}|${cfg.rsi_period}|${cfg.momentum_period}`;
      if (silent && this._hasRenderedCandles && !shouldFit && this._renderedChartSig === renderSig) {
        const currPriceElFast = document.querySelector('#mcx-chart-curr-price');
        const fastLtp = data.latest_quote?.ltp || lastRaw.close || 0;
        if (currPriceElFast && fastLtp > 0) {
          currPriceElFast.textContent = this.formatInstrumentPrice(data.symbol || this._activeCommodity, fastLtp, false);
        }
        updateSourceIndicators(data);
        setLoadingMessage(null, false);
        return;
      }

      // Clear previous Knoxville overlays right before applying new series data
      this._clearKnoxOverlays();

      // 1. Candlestick series
      this._candleSeries.setData(cleanCandles);
      this._hasRenderedCandles = true;
      this._lastRenderedKey = cacheKey;
      this._renderedChartSig = renderSig;
      this._lastChartData = { ...data, candles: cleanCandles };

      // 2. Keep chart clean: zero arrow or text markers on candlesticks
      this._candleSeries.setMarkers([]);

      // 3. Clean Solid Red Diagonal Divergence Lines Only
      const cleanLines = Array.isArray(data.lines) ? data.lines : [];
      cleanLines.forEach(line => {
        if (!line) return;
        const startT = Number(line.start_time);
        const endT = Number(line.end_time);
        const fallbackP = Number(line.price);
        const startP = Number.isFinite(Number(line.start_price)) ? Number(line.start_price) : fallbackP;
        const endP = Number.isFinite(Number(line.end_price)) ? Number(line.end_price) : fallbackP;
        if (![startT, endT, startP, endP].every(Number.isFinite) || endT <= startT) return;

        const ls = this._chartInstance.addLineSeries({
          color: '#ef4444',
          lineWidth: 1,
          lineStyle: LightweightCharts.LineStyle.Solid,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          title: '',
          visible: this._linesVisible,
        });
        this._knoxLineSeries.push(ls);
        ls.setData([
          { time: startT, value: startP },
          { time: endT, value: endP },
        ]);
      });

      this._syncPriceLines();

      // 4. Update Header Stats & Source Indicators
      const currPriceEl = document.querySelector('#mcx-chart-curr-price');
      const activeBadge = document.querySelector('#mcx-chart-active-lines-badge');
      const statsEl = document.querySelector('#mcx-chart-indicator-stats');

      const lastCandle = cleanCandles[cleanCandles.length - 1];
      const ltp = data.latest_quote?.ltp || (lastCandle ? lastCandle.close : 0);
      if (currPriceEl && ltp > 0) {
        currPriceEl.textContent = this.formatInstrumentPrice(data.symbol || this._activeCommodity, ltp, false);
      }

      if (statsEl && data.latest_rsi !== undefined && data.latest_momentum !== undefined) {
        const rsiStr = Number(data.latest_rsi).toFixed(1);
        const momVal = Number(data.latest_momentum);
        const momStr = momVal > 0 ? `+${momVal.toFixed(2)}` : momVal.toFixed(2);
        statsEl.textContent = `RSI: ${rsiStr} | Mom: ${momStr}`;
      }

      if (activeBadge) {
        const actCount = data.active_lines_count || 0;
        activeBadge.textContent = `${actCount} Active`;
        activeBadge.classList.toggle('mcx-rays-idle', actCount <= 0);
        activeBadge.style.background = '';
        activeBadge.style.color = '';
      }

      updateSourceIndicators(data);

      if (container.clientWidth > 0) {
        this._resizeChartToContainer(shouldFit);
      } else {
        if (shouldFit) this._pendingFit = true;
        requestAnimationFrame(() => this._resizeChartToContainer(shouldFit));
      }
    };

    try {
      await App.Utils.ensureLightweightCharts();
      if (reqId !== this._chartReqId) return;

      this._ensureChartInit(container);

      // 1. Instant Cache Hit (0ms transition without flicker when switching symbols)
      if (!force && this._chartDataCache[cacheKey]) {
        try {
          applyChartData(this._chartDataCache[cacheKey], isSwitching || !this._hasRenderedCandles);
          setLoadingMessage(null, false);
        } catch (cacheErr) {
          console.warn('Discarding invalid cached MCX chart data:', cacheErr);
          delete this._chartDataCache[cacheKey];
        }
      }

      // 2. Fetch fresh candle data (force=true during continuous live updates)
      const cfg = this._knoxSettings || { bars_back: 200, rsi_period: 14, momentum_period: 20 };
      const chartParams = new URLSearchParams({
        symbol: this._activeCommodity,
        timeframe: this._activeTimeframe,
        force: force ? 'true' : 'false',
        bars_back: cfg.bars_back,
        rsi_period: cfg.rsi_period,
        momentum_period: cfg.momentum_period,
        _t: Date.now(),
      });
      const res = await fetch(`/api/mcx/chart?${chartParams.toString()}`, {
        cache: 'no-store',
        signal: abortCtrl ? abortCtrl.signal : undefined,
      });
      if (loadingDelayTimer) { clearTimeout(loadingDelayTimer); loadingDelayTimer = null; }
      if (reqId !== this._chartReqId) return;
      if (!res.ok) throw new Error(`Chart API returned HTTP ${res.status}`);
      const data = await res.json();
      if (reqId !== this._chartReqId) return;

      this._chartDataCache[cacheKey] = data;
      applyChartData(data, isSwitching || !this._hasRenderedCandles);
      setLoadingMessage(null, false);
      if (!this._siblingsWarmed) {
        setTimeout(() => this._warmSiblingCharts(), 100);
      }
    } catch (err) {
      if (loadingDelayTimer) { clearTimeout(loadingDelayTimer); loadingDelayTimer = null; }
      if (err && err.name === 'AbortError') return;
      if (reqId !== this._chartReqId) return;
      console.error('Failed to render MCX chart:', err);
      if (!this._hasRenderedCandles) {
        setLoadingMessage(
          `<div style="text-align: center; padding: 20px;"><div class="mcx-chart-error-title">Unable to load F&amp;O chart: ${err.message}</div><button type="button" class="btn-subtle" onclick="App.MCX.renderKnoxChart({ force: true })">🔄 Retry Chart</button></div>`,
          true
        );
      } else {
        setLoadingMessage(null, false);
      }
    } finally {
      if (loadingDelayTimer) { clearTimeout(loadingDelayTimer); loadingDelayTimer = null; }
      if (this._chartAbortCtrl === abortCtrl) {
        this._chartFetching = false;
      }
    }
  },

  async sendTestAlert() {
    this.unlockAudio();
    try {
      const res = await fetch('/api/mcx/test-alert', { method: 'POST' });
      if (res.ok) {
        this.pollOverview(false);
      }
    } catch (e) {
      console.error('Test alert error:', e);
    }
  },

  async connectZerodha() {
    const modal = document.querySelector('#modal-zerodha-connect');
    const pill = document.querySelector('#zerodha-modal-status-pill');
    const loginLink = document.querySelector('#btn-zerodha-open-login');
    const maskedEl = document.querySelector('#zerodha-key-masked-badge');
    const feedback = document.querySelector('#zerodha-modal-feedback');
    if (feedback) feedback.style.display = 'none';
    if (modal) modal.style.display = 'flex';
    if (pill) pill.textContent = 'Checking Zerodha status…';

    try {
      const res = await fetch('/api/mcx/zerodha/login-url', { cache: 'no-store' });
      const data = await res.json();
      if (loginLink && data && data.login_url) {
        loginLink.href = data.login_url;
      }
      if (maskedEl) {
        maskedEl.textContent = data && data.api_key_masked ? `Key: ${data.api_key_masked}` : 'Not Set';
      }
      if (pill) {
        if (data && data.authenticated) {
          pill.textContent = `✅ Connected as ${data.user_name || data.user_id || 'Kite User'}`;
        } else if (data && data.token_expired) {
          pill.textContent = '⚠️ Daily Zerodha session expired — sign in or paste token below.';
        } else if (data && data.configured) {
          pill.textContent = '🟡 API Key configured — complete Step 1 login to activate today\'s session.';
        } else {
          pill.textContent = '⚙️ Enter your Kite API Key & Secret in Step 3 below.';
        }
      }
    } catch (e) {
      if (pill) pill.textContent = '⚠️ Could not fetch Zerodha status. You can still paste a token or save API keys below.';
    }
  },

  closeZerodhaModal() {
    const modal = document.querySelector('#modal-zerodha-connect');
    if (modal) modal.style.display = 'none';
  },

  async submitZerodhaToken() {
    const inp = document.querySelector('#zerodha-token-input');
    const btn = document.querySelector('#btn-zerodha-activate-token');
    const raw = inp ? inp.value.trim() : '';
    if (!raw) {
      App.Utils.showStatus('#zerodha-modal-feedback', 'Please paste your redirected callback URL or request_token.', 'error');
      return;
    }
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Activating…';
    }
    try {
      const res = await fetch(`/api/mcx/zerodha/set-token?token_or_url=${encodeURIComponent(raw)}`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      if (inp) inp.value = '';
      App.Utils.showStatus('#zerodha-modal-feedback', '✅ Zerodha session activated! Live feeds enabled.', 'success');
      await this.checkZerodhaStatus(true);
      this._chartDataCache = {};
      if (App.State.activeTab === 'mcx') {
        this.pollOverview(true);
        if (this._chartMode === 'knox') this.renderKnoxChart({ force: true });
      }
    } catch (e) {
      App.Utils.showStatus('#zerodha-modal-feedback', e.message || 'Failed to activate Zerodha token.', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Activate';
      }
    }
  },

  async saveZerodhaCredentials() {
    const keyEl = document.querySelector('#zerodha-api-key-input');
    const secEl = document.querySelector('#zerodha-api-secret-input');
    const btn = document.querySelector('#btn-zerodha-save-keys');
    const api_key = keyEl ? keyEl.value.trim() : '';
    const api_secret = secEl ? secEl.value.trim() : '';
    if (!api_key || !api_secret) {
      App.Utils.showStatus('#zerodha-modal-feedback', 'Enter both Kite API Key and API Secret.', 'error');
      return;
    }
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Saving…';
    }
    try {
      const res = await fetch('/api/mcx/zerodha/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key, api_secret }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      if (keyEl) keyEl.value = '';
      if (secEl) secEl.value = '';
      const loginLink = document.querySelector('#btn-zerodha-open-login');
      const maskedEl = document.querySelector('#zerodha-key-masked-badge');
      if (loginLink && data.login_url) loginLink.href = data.login_url;
      if (maskedEl && data.api_key_masked) maskedEl.textContent = `Key: ${data.api_key_masked}`;
      App.Utils.showStatus('#zerodha-modal-feedback', '✅ API Key & Secret saved! Tap "Open Zerodha Kite Login" above to sign in.', 'success');
      await this.checkZerodhaStatus(true);
    } catch (e) {
      App.Utils.showStatus('#zerodha-modal-feedback', e.message || 'Failed to save API credentials.', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '💾 Save API Key & Secret';
      }
    }
  },
};

// =====================================================================
// 8.9. Mobile PWA, Android Install & iOS Home Screen Helper
// =====================================================================
App.Mobile = {
  _deferredPrompt: null,
  _activeUrl: '',
  _qrLibPromise: null,
  DISMISS_KEY: 'stratlab_pwa_banner_dismissed',

  isIOS() {
    const ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  },

  isAndroid() {
    return /Android/i.test(navigator.userAgent || '');
  },

  isStandalone() {
    return Boolean(
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  },

  init() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((err) => {
        console.debug('Service worker registration skipped:', err);
      });
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this._deferredPrompt = e;
      this.refreshInstallControls();
      this.maybeShowBanner();
    });

    window.addEventListener('appinstalled', () => {
      this._deferredPrompt = null;
      this.dismissBanner(false);
      this.refreshInstallControls();
    });

    // Prompt gently on mobile Safari (iPhone/iPad) since iOS does not emit beforeinstallprompt
    if (this.isIOS() && !this.isStandalone()) {
      setTimeout(() => this.maybeShowBanner(), 1400);
    }

    const modal = document.querySelector('#modal-mobile-app');
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) this.closeModal();
      });
    }
  },

  refreshInstallControls() {
    const ctaBox = document.querySelector('#mobile-install-cta-box');
    const ctaBtn = document.querySelector('#btn-pwa-install-now');
    if (!ctaBox || !ctaBtn) return;

    if (this.isStandalone()) {
      ctaBox.style.display = 'block';
      ctaBtn.disabled = true;
      ctaBtn.innerHTML = '<span>✓ Running in Installed App Mode</span>';
      return;
    }

    if (this._deferredPrompt) {
      ctaBox.style.display = 'block';
      ctaBtn.disabled = false;
      ctaBtn.innerHTML = '<span>📲 Install STRATLAB App Now</span>';
    } else if (this.isIOS()) {
      ctaBox.style.display = 'block';
      ctaBtn.disabled = false;
      ctaBtn.innerHTML = '<span>🍎 iOS: Tap Share (⬆️) → Add to Home Screen</span>';
    } else {
      ctaBox.style.display = 'none';
    }
  },

  maybeShowBanner() {
    if (this.isStandalone()) return;
    try {
      if (localStorage.getItem(this.DISMISS_KEY) === '1') return;
    } catch (e) {}

    const isMobileViewport = window.innerWidth <= 900 || this.isIOS() || this.isAndroid();
    if (!isMobileViewport) return;

    const banner = document.querySelector('#mobile-install-banner');
    const title = document.querySelector('#mobile-banner-title');
    const sub = document.querySelector('#mobile-banner-sub');
    const btn = document.querySelector('#btn-banner-install');
    if (!banner) return;

    if (this._deferredPrompt) {
      if (title) title.textContent = 'Install STRATLAB App';
      if (sub) sub.textContent = 'Add full-screen app to your Android / Home screen';
      if (btn) btn.textContent = 'Install';
      banner.style.display = 'flex';
    } else if (this.isIOS()) {
      if (title) title.textContent = 'Install on iPhone / iPad';
      if (sub) sub.textContent = 'Tap Share (⬆️) → Add to Home Screen in Safari';
      if (btn) btn.textContent = 'How';
      banner.style.display = 'flex';
    }
  },

  dismissBanner(persist = true) {
    const banner = document.querySelector('#mobile-install-banner');
    if (banner) banner.style.display = 'none';
    if (persist) {
      try {
        localStorage.setItem(this.DISMISS_KEY, '1');
      } catch (e) {}
    }
  },

  async handleBannerInstall() {
    if (this._deferredPrompt) {
      await this.triggerInstall();
    } else {
      this.dismissBanner(true);
      this.openModal();
    }
  },

  async triggerInstall() {
    if (this._deferredPrompt) {
      try {
        this._deferredPrompt.prompt();
        const choice = await this._deferredPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          this.dismissBanner(true);
        }
      } catch (err) {
        console.debug('PWA prompt error:', err);
      } finally {
        this._deferredPrompt = null;
        this.refreshInstallControls();
      }
      return;
    }

    const guide = document.querySelector('.mobile-guides-grid');
    if (guide) guide.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },

  _ensureQRCodeLib() {
    if (typeof window.qrcode === 'function') return Promise.resolve(window.qrcode);
    if (this._qrLibPromise) return this._qrLibPromise;

    this._qrLibPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
      s.async = true;
      const timer = setTimeout(() => reject(new Error('QR library timeout')), 4500);
      s.onload = () => {
        clearTimeout(timer);
        if (typeof window.qrcode === 'function') resolve(window.qrcode);
        else reject(new Error('QR global missing'));
      };
      s.onerror = () => {
        clearTimeout(timer);
        reject(new Error('QR script blocked/offline'));
      };
      document.head.appendChild(s);
    }).catch((err) => {
      this._qrLibPromise = null;
      throw err;
    });

    return this._qrLibPromise;
  },

  async renderQRCode(targetUrl) {
    const canvas = document.querySelector('#mobile-qr-canvas');
    const fallback = document.querySelector('#mobile-qr-fallback');
    if (!canvas || !targetUrl) return;

    try {
      const qrFactory = await this._ensureQRCodeLib();
      const qr = qrFactory(0, 'M');
      qr.addData(targetUrl);
      qr.make();

      const count = qr.getModuleCount();
      const size = 168;
      const margin = 10;
      const cell = (size - margin * 2) / count;
      const ctx = canvas.getContext('2d');
      canvas.width = size;
      canvas.height = size;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#0a0a0a';
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          if (qr.isDark(r, c)) {
            ctx.fillRect(
              Math.floor(margin + c * cell),
              Math.floor(margin + r * cell),
              Math.ceil(cell),
              Math.ceil(cell)
            );
          }
        }
      }
      canvas.style.display = 'block';
      if (fallback) fallback.textContent = 'Scan with your Android Camera or iPhone Camera app';
    } catch (err) {
      canvas.style.display = 'none';
      if (fallback) fallback.textContent = 'Copy and open the Phone Access URL above in Chrome (Android) or Safari (iOS).';
    }
  },

  async openModal() {
    const modal = document.querySelector('#modal-mobile-app');
    const urlEl = document.querySelector('#mobile-access-url');
    const lanWrap = document.querySelector('#mobile-lan-urls-wrap');
    const noteEl = document.querySelector('#mobile-remote-note');
    const userMenu = document.querySelector('#user-dropdown-menu');
    if (userMenu) userMenu.style.display = 'none';

    if (!modal) return;
    modal.style.display = 'flex';
    this.refreshInstallControls();

    let bestUrl = window.location.origin;
    try {
      const res = await fetch('/mobile/info', { cache: 'no-store' });
      if (res.ok) {
        const info = await res.json();
        const lanUrls = Array.isArray(info.lan_urls) ? info.lan_urls : [];
        if (info.is_https || !info.is_localhost) {
          bestUrl = info.origin || window.location.origin;
        } else if (lanUrls.length > 0) {
          bestUrl = lanUrls[0];
        }

        if (lanWrap) {
          if (lanUrls.length > 0 && !info.is_https) {
            lanWrap.innerHTML = `Same Wi-Fi IP(s): ${lanUrls.map(u => `<code>${u}</code>`).join(' ')}`;
            lanWrap.style.display = 'flex';
          } else {
            lanWrap.style.display = 'none';
          }
        }

        if (noteEl) {
          if (info.is_https) {
            noteEl.innerHTML = `<strong>HTTPS Active ✓</strong> Works on Android &amp; iPhone over 4G/5G anywhere. Zerodha callback: <code>${info.zerodha_callback_url}</code>`;
          } else {
            noteEl.innerHTML = `<strong>4G/5G Anywhere:</strong> Same-Wi-Fi phones can use the LAN URL above, or run <code>start_mobile_tunnel.bat</code> on your PC for an instant HTTPS link installable on 4G/5G.`;
          }
        }
      }
    } catch (err) {
      console.debug('Mobile info fetch fallback:', err);
    }

    this._activeUrl = bestUrl;
    if (urlEl) urlEl.textContent = bestUrl;
    this.renderQRCode(bestUrl);
  },

  closeModal() {
    const modal = document.querySelector('#modal-mobile-app');
    if (modal) modal.style.display = 'none';
  },

  async copyUrl() {
    const btn = document.querySelector('#btn-copy-mobile-url');
    const val = this._activeUrl || window.location.origin;
    try {
      await navigator.clipboard.writeText(val);
      if (btn) {
        const prev = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = prev; }, 1600);
      }
    } catch (e) {
      window.prompt('Copy this URL for your phone:', val);
    }
  },
};

// =====================================================================
// 9. Application Bootstrapping
// =====================================================================
App.Init = {
  async bootstrap() {
    App.Theme.init();
    App.Mobile.init();
    await App.Auth.init();
    App.Screener.init();
    App.News.init();
    App.Paper.init();
    App.Backtester.init();
    App.Router.init();
    if (App.MCX && App.MCX.initGlobalAlerts) {
      App.MCX.initGlobalAlerts();
    }

    // Load initial market data and metadata concurrently for smooth startup
    const signalsPromise = App.Screener.fetchSignals();
    await Promise.all([
      App.Screener.loadCustomWatchlists(),
      this.loadUniverseSymbols(),
    ]);
    App.Autocomplete.initAll();
    await signalsPromise;
    if (App.MCX && App.MCX.warmupDefaultChart && App.State.activeTab !== 'mcx') {
      setTimeout(() => App.MCX.warmupDefaultChart(), 600);
    }
  },

  async loadUniverseSymbols() {
    try {
      const res = await fetch(`/universe/symbols?_t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const allData = await res.json();
      App.State.universeSymbols = allData;

      // Populate initial news stock select with All symbols
      App.News.populateStockSelect('');

      App.Backtester.populateStockSelect('');
    } catch (err) {
      console.debug('Universe symbols load error:', err);
    }
  },
};


App.Tour = {
  _idx: 0,
  _storageKey: 'stratlab_tour_seen_v1',
  _steps: [
    {
      icon: '📊',
      tab: 'screener',
      tabLabel: 'Open Screener →',
      title: '1. Market Screener',
      desc: 'Discover high-probability setups across NSE stocks automatically.',
      tips: [
        'Filter by Knoxville Divergence, Dual RSI Oversold, or 200 SMA.',
        'Tap any stock row to inspect its chart or jump straight to trading.',
      ],
    },
    {
      icon: '📰',
      tab: 'news',
      tabLabel: 'Open News →',
      title: '2. AI News Terminal',
      desc: 'Stay ahead of catalysts with live headlines and AI-powered synthesis.',
      tips: [
        'Pick any stock or market feed and tap ⚡ Summary or 🎯 Bullets.',
        'Use 💬 Ask AI to question earnings, risks, or price impact.',
      ],
    },
    {
      icon: '💼',
      tab: 'paper',
      tabLabel: 'Open Paper Trading →',
      title: '3. Paper Trading & Option Chain',
      desc: 'Practice equities and F&O risk-free with ₹10,00,000 virtual capital.',
      tips: [
        'Tap + Order and switch between Cash and Options.',
        'Tap any Call/Put strike in the 5-column Option Chain, set Lots, and swipe (on mobile) or click BUY/SELL.',
      ],
    },
    {
      icon: '🧪',
      tab: 'backtest',
      tabLabel: 'Open Strategy Tester →',
      title: '4. Strategy Tester',
      desc: 'Validate setups on historical data before risking real capital.',
      tips: [
        'Choose a symbol and strategy, then tap Run Backtest.',
        'Review Win Rate, Profit Factor, Equity Curve, and individual trades.',
      ],
    },
    {
      icon: '🔥',
      tab: 'mcx',
      tabLabel: 'Open F&O →',
      title: '5. F&O Charts & Broker Link',
      desc: 'Monitor clean 15m, 1h, and 3h divergence charts and connect Zerodha.',
      tips: [
        'Inspect solid red divergence lines without chart clutter.',
        'Use the account menu at the top right to link your Zerodha Kite API.',
      ],
    },
  ],

  open(startIdx = 0) {
    this._idx = Math.max(0, Math.min(startIdx, this._steps.length - 1));
    const modal = document.querySelector('#modal-onboarding-tour');
    if (!modal) return;
    modal.style.display = 'flex';
    modal.onclick = (e) => {
      if (e.target === modal) this.close(true);
    };
    this.render();
  },

  close(markSeen = true) {
    const modal = document.querySelector('#modal-onboarding-tour');
    if (modal) modal.style.display = 'none';
    if (markSeen) {
      try { localStorage.setItem(this._storageKey, '1'); } catch (_) {}
    }
  },

  render() {
    const step = this._steps[this._idx];
    if (!step) return;
    const counter = document.querySelector('#tour-step-counter');
    const icon = document.querySelector('#tour-step-icon');
    const title = document.querySelector('#tour-step-title');
    const desc = document.querySelector('#tour-step-desc');
    const tips = document.querySelector('#tour-step-tips');
    const tryBtn = document.querySelector('#btn-tour-try');
    const dots = document.querySelector('#tour-dots');
    const prevBtn = document.querySelector('#btn-tour-prev');
    const nextBtn = document.querySelector('#btn-tour-next');

    if (counter) counter.textContent = `Step ${this._idx + 1} of ${this._steps.length}`;
    if (icon) icon.textContent = step.icon;
    if (title) title.textContent = step.title;
    if (desc) desc.textContent = step.desc;
    if (tips) tips.innerHTML = step.tips.map(t => `<li>${t}</li>`).join('');
    if (tryBtn) tryBtn.textContent = step.tabLabel;
    if (dots) {
      dots.innerHTML = this._steps.map((_, i) => `<span class="tour-dot ${i === this._idx ? 'active' : ''}"></span>`).join('');
    }
    if (prevBtn) prevBtn.style.visibility = this._idx === 0 ? 'hidden' : 'visible';
    if (nextBtn) nextBtn.textContent = this._idx === this._steps.length - 1 ? 'Done' : 'Next';
  },

  prev() {
    if (this._idx > 0) {
      this._idx -= 1;
      this.render();
    }
  },

  next() {
    if (this._idx < this._steps.length - 1) {
      this._idx += 1;
      this.render();
    } else {
      this.close(true);
    }
  },

  jumpToTab() {
    const step = this._steps[this._idx];
    this.close(true);
    if (step && App.Router) {
      App.Router.switchTab(step.tab);
    }
  },

  maybeAutoStart() {
    try {
      if (!localStorage.getItem(this._storageKey) && localStorage.getItem('stratlab_auth_token')) {
        setTimeout(() => this.open(0), 650);
      }
    } catch (_) {}
  },
};

// Initialize on DOM Ready
document.addEventListener('DOMContentLoaded', () => {
  App.Init.bootstrap();
  App.Tour.maybeAutoStart();
});

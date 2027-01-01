(() => {
  async function get(path) {
    const response = await fetch(path, { signal: AbortSignal.timeout(30000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  const message = (error) => error instanceof Error ? error.message : String(error);
  const component = () => ({
    network: '', dexes: [], dex: '', rows: [], search: '', sort: 'volume24h',
    favourites: [], favouritesOnly: false, limit: 25, selected: 'BTC',
    book: null, error: '', bookError: '', loading: false, paused: false,
    updated: '', asset: 'BTC', comparison: null, comparisonAsset: '',
    comparing: false, compareError: '', generation: 0, bookGeneration: 0,
    timer: null,
    async init() {
      try {
        const config = await get('/api/config');
        this.network = config.network;
        this.dexes = config.dexes;
        try {
          const saved = JSON.parse(localStorage.getItem(this.storageKey()) || '[]');
          if (Array.isArray(saved)) this.favourites = saved.filter((v) => typeof v === 'string');
        } catch { this.favourites = []; }
        await this.refresh();
      } catch (error) { this.error = message(error); }
      this.schedule();
    },
    storageKey() { return 'hyperliquid-alpine-favourites-' + this.network; },
    favouriteKey(coin) { return this.dex + '/' + coin; },
    toggleFavourite(coin) {
      const key = this.favouriteKey(coin);
      this.favourites = this.favourites.includes(key)
        ? this.favourites.filter((v) => v !== key)
        : [...this.favourites, key];
      try { localStorage.setItem(this.storageKey(), JSON.stringify(this.favourites)); } catch { }
    },
    get filtered() {
      const term = this.search.trim().toLowerCase();
      return this.rows
        .filter((r) => r.coin.toLowerCase().includes(term))
        .filter((r) => !this.favouritesOnly || this.favourites.includes(this.favouriteKey(r.coin)))
        .slice()
        .sort((a, b) => (b[this.sort] ?? -Infinity) - (a[this.sort] ?? -Infinity));
    },
    get filteredCount() { return this.filtered.length; },
    get visible() { return this.filtered.slice(0, this.limit); },
    async refresh() {
      const generation = ++this.generation;
      this.loading = true;
      this.error = '';
      try {
        const data = await get('/api/markets?dex=' + encodeURIComponent(this.dex));
        if (generation !== this.generation) return;
        this.rows = data.rows;
        this.updated = new Date(data.generatedAt).toLocaleTimeString('en-GB');
        if (!this.rows.some((r) => r.coin === this.selected)) {
          const first = this.visible[0];
          this.selected = first ? first.coin : '';
          this.book = null;
        }
        if (this.selected) await this.loadBook();
      } catch (error) {
        if (generation === this.generation) this.error = message(error);
      } finally {
        if (generation === this.generation) this.loading = false;
      }
    },
    async loadBook() {
      const generation = ++this.bookGeneration;
      try {
        const data = await get('/api/book?dex=' + encodeURIComponent(this.dex) + '&coin=' + encodeURIComponent(this.selected));
        if (generation !== this.bookGeneration) return;
        this.book = data;
        this.bookError = '';
      } catch (error) {
        if (generation === this.bookGeneration) this.bookError = message(error);
      }
    },
    async select(coin) {
      this.selected = coin;
      this.book = null;
      this.bookError = '';
      await this.loadBook();
    },
    async changeDex() {
      this.rows = [];
      this.book = null;
      this.bookError = '';
      this.selected = '';
      this.limit = 25;
      ++this.bookGeneration;
      await this.refresh();
    },
    async compare() {
      if (this.comparing) return;
      this.comparing = true;
      this.compareError = '';
      const asset = this.asset;
      try {
        this.comparison = await get('/api/tickers?asset=' + encodeURIComponent(asset));
        this.comparisonAsset = asset;
      } catch (error) { this.compareError = message(error); }
      finally { this.comparing = false; }
    },
    status(exchange) {
      const entry = this.comparison?.exchanges.find((e) => e.exchange === exchange);
      return entry ? entry.cache : '';
    },
    schedule() {
      clearTimeout(this.timer);
      this.timer = setTimeout(async () => {
        if (!this.paused && !this.loading && !document.hidden) await this.refresh();
        this.schedule();
      }, 15000);
    },
    togglePause() {
      this.paused = !this.paused;
      if (!this.paused) this.refresh();
    },
    destroy() {
      clearTimeout(this.timer);
      ++this.generation;
      ++this.bookGeneration;
    },
    fmt(v) { return v === null || v === undefined ? 'n/a' : Number(v).toLocaleString('en-GB', { maximumSignificantDigits: 7 }); },
    fixed(v) { return v === null || v === undefined ? 'n/a' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: 2 }); },
    pct(v, digits = 2) { return v === null || v === undefined ? 'n/a' : Number(v).toFixed(digits) + '%'; },
    compact(v) { return v === null || v === undefined ? 'n/a' : Number(v).toLocaleString('en-GB', { notation: 'compact', maximumFractionDigits: 2 }); }
  });
  // Register the component before loading Alpine, which starts automatically.
  document.addEventListener('alpine:init', () => window.Alpine.data('explorer', component));
  const script = document.createElement('script');
  script.src = '/alpine.js';
  document.head.appendChild(script);
})();

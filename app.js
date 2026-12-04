(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const els = {
    form: $("#search-form"),
    q: $("#q"),
    sort: $("#sort"),
    quick: $("#quick"),
    topStats: $("#top-stats"),
    heroHint: $("#hero-hint"),
    resultSummary: $("#result-summary"),
    results: $("#results"),
    empty: $("#empty"),
    pagination: $("#pagination"),
    activeFilters: $("#active-filters"),
    facetCategories: $("#facet-categories"),
    clearFilters: $("#clear-filters"),
    footerHint: $("#footer-hint"),
    modal: $("#modal"),
    modalContent: $("#modal-content"),
    refreshBtn: $("#refresh-data"),
    filtersPanel: $("#filters-panel"),
    filtersSummaryHint: $("#filters-summary-hint"),
  };

  const state = {
    q: "",
    category: "",
    author: "",
    sort: "relevance",
    page: 1,
    limit: 10,
  };

  const SORTS = new Set(["relevance", "title", "author", "pages"]);
  const numberFormat = new Intl.NumberFormat("pt-BR");
  const collator = new Intl.Collator("pt-BR", { sensitivity: "base" });
  const BASE_URL = "https://drivedepobre.com";
  // No GitHub Pages a página define window.BIBLIOTECA_STATIC = true e os
  // dados vêm de data/books.json. No servidor local usamos /api/...
  const STATIC_MODE = window.BIBLIOTECA_STATIC === true;
  const REMOTE_SOURCE = "https://drivedepobre.com";
  let statsData = null;
  let controller = null;
  let requestId = 0;
  let debounceTimer = null;
  let lastFocused = null;
  let staticBooks = null;
  let staticById = new Map();
  let staticMeta = null;
  let staticLoadPromise = null;
  let dataSource = "local"; // "local" | "remote"

  // ---------------------------------------------------------------------
  // utilitários
  // ---------------------------------------------------------------------

  const esc = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char]
    );

  const clip = (text, size) =>
    text && text.length > size ? text.slice(0, size).trimEnd() + "…" : text || "";

  const fmt = (value) => numberFormat.format(Number(value) || 0);

  const isTyping = (element) => {
    if (!element) return false;
    const tag = element.tagName;
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      element.isContentEditable
    );
  };

  async function fetchJSON(url, options = {}) {
    const opts = typeof options === "object" && options !== null ? options : {};
    const signal = opts.signal || (options instanceof AbortSignal ? options : undefined);
    const response = await fetch(url, {
      signal,
      cache: opts.cache || "default",
      headers: Object.assign({ Accept: "application/json" }, opts.headers || {}),
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const message =
        payload && payload.error
          ? payload.error
          : `Falha na consulta (HTTP ${response.status})`;
      throw new Error(message);
    }
    return payload;
  }

  // ---------------------------------------------------------------------
  // busca estática (GitHub Pages)
  // ---------------------------------------------------------------------

  function normalizeText(value) {
    const text = String(value ?? "")
      .normalize("NFD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
    return text ? " " + text + " " : " ";
  }

  function queryTokens(query) {
    const normalized = normalizeText(query).trim();
    if (!normalized) return [];
    const seen = new Set();
    const tokens = [];
    for (const token of normalized.split(/\s+/)) {
      if (!token || seen.has(token)) continue;
      seen.add(token);
      tokens.push(token);
      if (tokens.length >= 16) break;
    }
    return tokens;
  }

  const regexEscape = (value) =>
    String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  function highlightText(text, tokens) {
    const raw = String(text ?? "");
    if (!tokens.length) return esc(raw);
    const ordered = tokens.slice().sort((a, b) => b.length - a.length);
    const pattern = new RegExp("(" + ordered.map(regexEscape).join("|") + ")", "gi");
    let out = "";
    let last = 0;
    let match = null;
    while ((match = pattern.exec(raw)) !== null) {
      if (!match[0]) {
        pattern.lastIndex += 1;
        continue;
      }
      out += esc(raw.slice(last, match.index));
      out += "<mark>" + esc(match[0]) + "</mark>";
      last = match.index + match[0].length;
    }
    out += esc(raw.slice(last));
    return out;
  }

  function snippetHTML(text, tokens) {
    const raw = String(text ?? "").trim();
    if (!raw) return "";
    const lower = raw.toLocaleLowerCase("pt-BR");
    let index = -1;
    for (const token of tokens) {
      const found = lower.indexOf(token);
      if (found >= 0 && (index < 0 || found < index)) index = found;
    }
    let start = index > 0 ? Math.max(0, index - 110) : 0;
    let end = Math.min(raw.length, start + 300);
    if (start > 0) {
      const space = raw.indexOf(" ", start);
      if (space >= 0 && space < index) start = space + 1;
    }
    if (end < raw.length) {
      const space = raw.lastIndexOf(" ", end);
      if (space > start) end = space;
    }
    const part = raw.slice(start, end);
    return (
      (start > 0 ? "…" : "") +
      highlightText(part, tokens) +
      (end < raw.length ? "…" : "")
    );
  }

  function scoreStaticBook(book, tokens) {
    if (!tokens.length) return 0;
    let score = 0;
    for (const token of tokens) {
      const needle = " " + token;
      let hit = false;
      if (book._nTitle.includes(needle)) {
        score += 10;
        hit = true;
      }
      if (book._nAuthor.includes(needle)) {
        score += 8;
        hit = true;
      }
      if (book._nCategory.includes(needle)) {
        score += 3;
        hit = true;
      }
      if (book._nSynopsis.includes(needle)) {
        score += 1;
        hit = true;
      }
      if (!hit) return -1;
    }
    return score;
  }

  function facetCounts(books, valuesOf) {
    const counts = new Map();
    for (const book of books) {
      for (const value of valuesOf(book)) {
        if (!value) continue;
        counts.set(value, (counts.get(value) || 0) + 1);
      }
    }
    return Array.from(counts, ([name, count]) => ({ name, count }))
      .sort(
        (a, b) => b.count - a.count || collator.compare(a.name, b.name)
      )
      .slice(0, 30);
  }

  function sortStatic(entries, sort, hasQuery) {
    entries.sort((a, b) => {
      const left = a.book;
      const right = b.book;
      if (sort === "pages") {
        return (
          (right.pages_num || 0) - (left.pages_num || 0) ||
          collator.compare(left.title, right.title)
        );
      }
      if (sort === "title") return collator.compare(left.title, right.title);
      if (sort === "author") {
        return (
          collator.compare(left.author, right.author) ||
          collator.compare(left.title, right.title)
        );
      }
      if (hasQuery && b.score !== a.score) return b.score - a.score;
      // Sem busca: ordem aleatória (muda a cada carregamento da página).
      if (!hasQuery) {
        const ra = typeof left._rand === "number" ? left._rand : 0;
        const rb = typeof right._rand === "number" ? right._rand : 0;
        if (ra !== rb) return ra - rb;
      }
      return collator.compare(left.title, right.title);
    });
  }

  function staticItem(book, tokens) {
    const synopsis = book.synopsis || "";
    return {
      id: book.id,
      title: book.title,
      title_html: highlightText(book.title, tokens),
      author: book.author,
      author_html: highlightText(book.author, tokens),
      pages: book.pages,
      pages_num: book.pages_num,
      categories: book.categories || [],
      category_text: book.category_slug || "",
      synopsis: synopsis.slice(0, 600),
      snippet_html: snippetHTML(synopsis, tokens),
      cover: book.cover,
      url: book.url || BASE_URL + "/livros/" + book.id,
    };
  }

  function staticSearch(query, category, author, sort, page, limit) {
    const started = performance.now();
    const tokens = queryTokens(query);
    const matched = [];
    for (const book of staticBooks) {
      const score = scoreStaticBook(book, tokens);
      if (score < 0) continue;
      matched.push({ book, score });
    }

    const categoryBase = author
      ? matched.filter((entry) => entry.book.author === author)
      : matched;
    const authorBase = category
      ? matched.filter((entry) => entry.book.categories.includes(category))
      : matched;
    const facets = {
      categories: facetCounts(
        categoryBase.map((entry) => entry.book),
        (book) => book.categories || []
      ),
      authors: facetCounts(
        authorBase.map((entry) => entry.book),
        (book) => (book.author ? [book.author] : [])
      ),
    };

    const filtered = matched.filter(({ book }) => {
      if (category && !book.categories.includes(category)) return false;
      if (author && book.author !== author) return false;
      return true;
    });
    sortStatic(filtered, sort, tokens.length > 0);

    const total = filtered.length;
    const pages = total ? Math.ceil(total / limit) : 0;
    const safePage = pages ? Math.min(Math.max(page, 1), pages) : 1;
    const offset = (safePage - 1) * limit;
    const items = filtered
      .slice(offset, offset + limit)
      .map(({ book }) => staticItem(book, tokens));
    const took = Math.round((performance.now() - started) * 10) / 10;

    return {
      query,
      tokens,
      total,
      page: safePage,
      pages,
      limit,
      sort,
      category,
      author,
      items,
      facets,
      took_ms: took,
    };
  }

  function setStaticStatus(message) {
    if (els.resultSummary) els.resultSummary.textContent = message;
  }

  function bookFromRow(fields, row) {
    const book = {};
    for (let column = 0; column < fields.length; column += 1) {
      book[fields[column]] = row[column];
    }
    book.id = String(book.id || "");
    book.title = String(book.title || "");
    book.author = String(book.author || "");
    book.pages = book.pages || "";
    book.pages_num = Number(book.pages_num) || 0;
    book.categories = Array.isArray(book.categories) ? book.categories : [];
    book.category_slug = String(book.category_slug || "");
    book.synopsis = String(book.synopsis || "");
    book.cover = book.cover || "";
    book.url = book.url || (book.id ? BASE_URL + "/livros/" + book.id : "");
    book.extra = book.extra && typeof book.extra === "object" ? book.extra : {};
    book._nTitle = normalizeText(book.title);
    book._nAuthor = normalizeText(book.author);
    book._nCategory = normalizeText(
      (book.categories || []).join(" ") + " " + (book.category_slug || "")
    );
    book._nSynopsis = normalizeText(book.synopsis || "");
    // Usado para ordem aleatória na tela inicial (antes de pesquisar).
    book._rand = Math.random();
    return book;
  }

  function buildStaticIndex(payload, meta, source) {
    const fields = (payload && payload.fields) || [];
    const rows = (payload && payload.books) || [];
    const books = new Array(rows.length);

    for (let index = 0; index < rows.length; index += 1) {
      books[index] = bookFromRow(fields, rows[index]);
    }

    staticBooks = books;
    staticById = new Map(books.map((book) => [book.id, book]));
    staticMeta = Object.assign({}, meta || {}, {
      ready: true,
      total_books: books.length,
      total_authors: (meta && meta.total_authors) || countDistinct(books, (b) => b.author),
      total_categories: (meta && meta.total_categories) || countDistinctMany(books, (b) => b.categories || []),
      with_synopsis: (meta && meta.with_synopsis) || books.filter((b) => b.synopsis).length,
      lite: payload && payload.lite === true,
      generated_at: (payload && payload.generated_at) || (meta && meta.generated_at) || "",
      built_at: (meta && meta.built_at) || (payload && payload.generated_at) || "",
      source: (meta && meta.source) || (payload && payload.source) || BASE_URL,
    });
    dataSource = source || "local";
  }

  function countDistinct(items, pick) {
    const seen = new Set();
    for (const item of items) {
      const value = (pick(item) || "").trim();
      if (value) seen.add(value);
    }
    return seen.size;
  }

  function countDistinctMany(items, pick) {
    const seen = new Set();
    for (const item of items) {
      for (const value of pick(item) || []) {
        const v = String(value || "").trim();
        if (v) seen.add(v);
      }
    }
    return seen.size;
  }

  async function loadStaticData(options = {}) {
    const force = options.force === true;
    if (staticBooks && !force) return;
    if (staticLoadPromise) return staticLoadPromise;

    staticLoadPromise = (async () => {
      setStaticStatus("Baixando informações do acervo…");
      const meta = await fetchJSON("data/meta.json", { cache: force ? "no-store" : "default" });
      setStaticStatus("Baixando o acervo (a primeira visita pode demorar)…");
      const payload = await fetchJSON("data/books.json", { cache: force ? "no-store" : "default" });
      const fields = (payload && payload.fields) || [];
      const rows = (payload && payload.books) || [];
      const books = new Array(rows.length);

      // build incrementally so we can show progress on large payloads
      for (let index = 0; index < rows.length; index += 1) {
        books[index] = bookFromRow(fields, rows[index]);
        if (index > 0 && index % 2000 === 0) {
          setStaticStatus(`Preparando a busca… ${fmt(index)} de ${fmt(rows.length)}`);
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }

      staticBooks = books;
      staticById = new Map(books.map((book) => [book.id, book]));
      staticMeta = Object.assign({}, meta || {}, {
        ready: true,
        total_books: books.length,
        total_authors: (meta && meta.total_authors) || countDistinct(books, (b) => b.author),
        total_categories: (meta && meta.total_categories) || countDistinctMany(books, (b) => b.categories || []),
        with_synopsis: (meta && meta.with_synopsis) || books.filter((b) => b.synopsis).length,
        lite: payload && payload.lite === true,
        generated_at: (payload && payload.generated_at) || (meta && meta.generated_at) || "",
        built_at: (meta && meta.built_at) || (payload && payload.generated_at) || "",
        source: (meta && meta.source) || (payload && payload.source) || BASE_URL,
      });
      dataSource = "local";
    })().catch((error) => {
      staticLoadPromise = null;
      throw error;
    }).finally(() => {
      // allow later refreshes
      if (staticBooks) staticLoadPromise = null;
    });

    return staticLoadPromise;
  }

  // ---------------------------------------------------------------------
  // URL / estado
  // ---------------------------------------------------------------------

  function readUrl() {
    const params = new URLSearchParams(window.location.search);
    state.q = (params.get("q") || "").trim();
    state.category = (params.get("category") || "").trim();
    state.author = (params.get("author") || "").trim();
    const sort = (params.get("sort") || "relevance").trim();
    state.sort = SORTS.has(sort) ? sort : "relevance";
    const page = parseInt(params.get("page") || "1", 10);
    state.page = Number.isFinite(page) && page > 0 ? page : 1;
  }

  function writeUrl(mode) {
    if (mode === "none") return;
    const params = new URLSearchParams();
    if (state.q) params.set("q", state.q);
    if (state.category) params.set("category", state.category);
    if (state.author) params.set("author", state.author);
    if (state.sort !== "relevance") params.set("sort", state.sort);
    if (state.page > 1) params.set("page", String(state.page));
    const url =
      window.location.pathname +
      (params.toString() ? "?" + params.toString() : "");
    const method = mode === "replace" ? "replaceState" : "pushState";
    window.history[method]({}, "", url);
  }

  // ---------------------------------------------------------------------
  // sugestões rápidas ("Experimente")
  // ---------------------------------------------------------------------

  const QUICK_FALLBACK = [
    "Stephen King",
    "Terror",
    "Romance",
    "Ficção científica",
    "Autoajuda",
    "Fantasia",
    "História",
    "Psicologia",
    "Biografia",
    "Poesia",
    "Filosofia",
    "Aventura",
    "Suspense",
    "Negócios",
  ];

  function pickRandom(items, n) {
    const arr = items.slice();
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr.slice(0, n);
  }

  function renderQuick() {
    if (!els.quick) return;
    const pool = [];

    // Usa dados reais do acervo quando disponíveis para variar as sugestões.
    if (staticBooks && staticBooks.length) {
      // Todas as categorias (não só as top 30) para variar mais.
      const catSet = new Set();
      for (const b of staticBooks) {
        for (const c of b.categories || []) {
          const name = String(c || "").trim();
          if (name) catSet.add(name);
        }
      }
      pool.push(...pickRandom(Array.from(catSet), 14));

      // Autores aleatórios por amostragem de índices aleatórios (muda a cada load).
      const authorSeen = new Set();
      const authors = [];
      const attempts = Math.min(400, staticBooks.length);
      for (let i = 0; i < attempts && authors.length < 20; i += 1) {
        const idx = Math.floor(Math.random() * staticBooks.length);
        const a = String((staticBooks[idx] && staticBooks[idx].author) || "").trim();
        const key = a.toLocaleLowerCase("pt-BR");
        if (!a || authorSeen.has(key)) continue;
        authorSeen.add(key);
        authors.push(a);
      }
      pool.push(...authors);
    }

    // Fallbacks entram, mas com menor peso (embaralhamos o conjunto todo depois).
    for (const v of QUICK_FALLBACK) pool.push(v);

    // Deduplica (case-insensitive).
    const uniq = [];
    const seen = new Set();
    for (const v of pool) {
      const name = String(v || "").trim();
      const key = name.toLocaleLowerCase("pt-BR");
      if (!name || seen.has(key)) continue;
      seen.add(key);
      uniq.push(name);
    }

    // Evita repetir exatamente o mesmo conjunto da última vez (nesta sessão).
    let last = [];
    try {
      last = JSON.parse(sessionStorage.getItem("quick_last") || "[]") || [];
    } catch {
      last = [];
    }
    const lastSet = new Set((last || []).map((x) => String(x).toLocaleLowerCase("pt-BR")));

    let picks = pickRandom(uniq, 5);
    // Se ficou muito igual ao anterior, tenta mais algumas vezes.
    for (let tries = 0; tries < 6; tries += 1) {
      const overlap = picks.filter((p) => lastSet.has(p.toLocaleLowerCase("pt-BR"))).length;
      if (overlap <= 2 || uniq.length <= 5) break;
      picks = pickRandom(uniq, 5);
    }

    try {
      sessionStorage.setItem("quick_last", JSON.stringify(picks));
    } catch {
      // ignora (storage indisponível)
    }

    els.quick.innerHTML =
      '<span class="quick-label">Experimente:</span>' +
      picks
        .map((v) => ` <button type="button" data-q="${esc(v)}">${esc(v)}</button>`)
        .join("");
  }

  // ---------------------------------------------------------------------
  // estatísticas
  // ---------------------------------------------------------------------

  function formatWhen(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  }

  async function loadStats() {
    if (STATIC_MODE) {
      statsData = staticMeta || null;
    } else {
      try {
        statsData = await fetchJSON("/api/stats");
      } catch {
        return;
      }
    }
    if (!statsData || !statsData.ready) {
      els.topStats.textContent = "Índice ainda não gerado";
      els.heroHint.textContent =
        "Rode \u201cpython crawler.py\u201d para criar o índice de livros.";
      return;
    }
    els.topStats.innerHTML =
      `<strong>${fmt(statsData.total_books)}</strong> livros · ` +
      `<strong>${fmt(statsData.total_categories)}</strong> categorias`;

    const when = formatWhen(statsData.built_at || statsData.generated_at);
    const sourceLabel = dataSource === "remote" ? " · fonte: drivedepobre.com" : "";
    els.heroHint.textContent =
      `${fmt(statsData.total_authors)} autores indexados` +
      (when ? ` · índice atualizado em ${when}` : "") +
      sourceLabel;

    if (els.footerHint) {
      els.footerHint.textContent =
        `${fmt(statsData.total_books)} livros e ` +
        `${fmt(statsData.with_synopsis)} sinopses no índice.` +
        (sourceLabel ? " (dados atualizados online)" : "");
    }
  }

  // ---------------------------------------------------------------------
  // busca
  // ---------------------------------------------------------------------

  function skeleton() {
    els.results.innerHTML = Array.from({ length: 4 })
      .map(
        () => `
      <article class="book-card skeleton-card" aria-hidden="true">
        <div class="sk sk-cover"></div>
        <div>
          <div class="sk sk-line w70"></div>
          <div class="sk sk-line w40"></div>
          <div class="sk sk-line w90" style="margin-top:14px"></div>
          <div class="sk sk-line w90"></div>
          <div class="sk sk-line w70"></div>
        </div>
      </article>`
      )
      .join("");
  }

  function setLoading() {
    skeleton();
    els.resultSummary.textContent = "Buscando no acervo…";
    els.empty.hidden = true;
    els.pagination.innerHTML = "";
    renderActiveFilters();
  }

  async function runSearch({ history = "push", scroll = false } = {}) {
    if (STATIC_MODE) {
      setLoading();
      try {
        await loadStaticData();
        const data = staticSearch(
          state.q,
          state.category,
          state.author,
          state.sort,
          state.page,
          state.limit
        );
        state.page = data.page;
        render(data);
        writeUrl(history);
        if (scroll) scrollToResults();
      } catch (error) {
        renderError(error);
      }
      return;
    }

    if (controller) controller.abort();
    controller = new AbortController();
    const current = ++requestId;

    setLoading();

    const params = new URLSearchParams();
    if (state.q) params.set("q", state.q);
    if (state.category) params.set("category", state.category);
    if (state.author) params.set("author", state.author);
    if (state.sort !== "relevance") params.set("sort", state.sort);
    if (state.page > 1) params.set("page", String(state.page));
    params.set("limit", String(state.limit));

    try {
      const data = await fetchJSON(
        "/api/search?" + params.toString(),
        controller.signal
      );
      if (current !== requestId) return;

      if (data.pages > 0 && state.page > data.pages) {
        state.page = data.pages;
        return runSearch({ history: "replace", scroll });
      }

      render(data);
      writeUrl(history);
      if (scroll) scrollToResults();
    } catch (error) {
      if (error.name === "AbortError") return;
      if (current !== requestId) return;
      renderError(error);
    }
  }

  function scrollToResults() {
    const target = $(".workspace");
    if (!target) return;
    const top = target.getBoundingClientRect().top + window.scrollY - 78;
    window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }

  // ---------------------------------------------------------------------
  // renderização
  // ---------------------------------------------------------------------

  function render(data) {
    els.sort.value = state.sort;
    renderFacets(data.facets || {});
    renderActiveFilters();

    if (!data.total) {
      els.results.innerHTML = "";
      els.pagination.innerHTML = "";
      els.empty.hidden = false;
      renderEmpty(data);
      els.resultSummary.textContent = "Nenhum livro encontrado";
      return;
    }

    els.empty.hidden = true;
    els.results.innerHTML = data.items.map(cardHTML).join("");
    els.resultSummary.innerHTML =
      `<strong>${fmt(data.total)}</strong> ` +
      (data.total === 1 ? "livro encontrado" : "livros encontrados") +
      ` <span class="muted">· ${data.took_ms} ms</span>`;

    renderPagination(data);
  }

  function cardHTML(item) {
    const cover = item.cover
      ? `<img src="${esc(item.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
      : `<span class="cover-fallback" aria-hidden="true">📚</span>`;

    const categories = (item.categories || [])
      .map(
        (category) =>
          `<button type="button" class="badge${
            state.category === category ? " is-active" : ""
          }" data-category="${esc(category)}">${esc(category)}</button>`
      )
      .join("");

    const author = item.author
      ? `por <button type="button" class="author-link" data-author="${esc(
          item.author
        )}">${item.author_html || esc(item.author)}</button>`
      : `<span class="muted">Autor não informado</span>`;

    const snippet =
      item.snippet_html ||
      (item.synopsis ? esc(clip(item.synopsis, 240)) : "");

    return `
      <article class="book-card">
        <a class="book-cover" href="${esc(item.url)}" target="_blank" rel="noopener"
           aria-label="Abrir ${esc(item.title)} no Drive de Pobre">${cover}</a>
        <div class="book-info">
          <h2 class="book-title">
            <a href="${esc(item.url)}" target="_blank" rel="noopener">${
              item.title_html || esc(item.title)
            }</a>
          </h2>
          <p class="book-author">${author}</p>
          <div class="book-meta">
            ${categories}
            ${
              item.pages
                ? `<span class="pages">${esc(item.pages)} págs.</span>`
                : ""
            }
          </div>
          ${snippet ? `<p class="book-snippet">${snippet}</p>` : ""}
          <div class="book-actions">
            <a class="btn-open" href="${esc(
              item.url
            )}" target="_blank" rel="noopener">Abrir no site ↗</a>
            <button type="button" class="btn-detail" data-detail="${esc(
              item.id
            )}">Sinopse completa</button>
          </div>
        </div>
      </article>`;
  }

  function renderFacets(facets) {
    renderFacetList(els.facetCategories, facets.categories || [], "category");
  }

  function renderFacetList(container, items, type) {
    const active = state[type];
    const list = items.slice();
    if (active && !list.some((item) => item.name === active)) {
      list.unshift({ name: active, count: 0 });
    }
    if (!list.length) {
      container.innerHTML = '<p class="muted">—</p>';
      return;
    }
    container.innerHTML = list
      .map(
        (item) => `
        <button type="button" class="facet${
          item.name === active ? " is-active" : ""
        }" data-type="${type}" data-value="${esc(item.name)}">
          <span class="facet-name" title="${esc(item.name)}">${esc(
          item.name
        )}</span>
          <span class="count">${fmt(item.count)}</span>
        </button>`
      )
      .join("");
  }

  function renderActiveFilters() {
    const chips = [];
    if (state.category) {
      chips.push(chipHTML("Categoria", state.category, "category"));
    }
    if (state.author) {
      chips.push(chipHTML("Autor", state.author, "author"));
    }
    els.activeFilters.innerHTML = chips.join("");
    const activeCount = chips.length;
    els.clearFilters.hidden = activeCount === 0;
    if (els.filtersSummaryHint) {
      els.filtersSummaryHint.textContent = activeCount ? `${activeCount} ativo(s)` : "";
    }
  }

  function chipHTML(label, value, type) {
    return `<span class="chip">${esc(label)}: ${esc(
      value
    )}<button type="button" data-remove="${type}" aria-label="Remover filtro ${esc(
      label
    )}">×</button></span>`;
  }

  function renderEmpty(data) {
    const hasFilters = state.category || state.author;
    const query = data.query ? ` para “${esc(data.query)}”` : "";
    els.empty.innerHTML = `
      <div class="empty-icon" aria-hidden="true">🔎</div>
      <h2>Nada por aqui${query}</h2>
      <p>${
        hasFilters
          ? "Tente remover os filtros ou buscar por outro termo."
          : "Tente outro termo — o índice inclui título, autor, gênero, categoria e sinopse."
      }</p>
      <div class="quick">
        <button type="button" data-clear-tudo>Todos os livros</button>
      </div>`;
    const button = $("[data-clear-tudo]", els.empty);
    if (button) button.addEventListener("click", clearAll);
  }

  function renderPagination(data) {
    if (data.pages <= 1) {
      els.pagination.innerHTML = "";
      return;
    }
    els.pagination.innerHTML = `
      <button type="button" data-page="1" ${
        data.page <= 1 ? "disabled" : ""
      }>« Primeira</button>
      <button type="button" data-page="${data.page - 1}" ${
        data.page <= 1 ? "disabled" : ""
      }>‹ Anterior</button>
      <span class="page-info">Página <strong>${data.page}</strong> de <strong>${
        data.pages
      }</strong></span>
      <button type="button" data-page="${data.page + 1}" ${
        data.page >= data.pages ? "disabled" : ""
      }>Próxima ›</button>
      <button type="button" data-page="${data.pages}" ${
        data.page >= data.pages ? "disabled" : ""
      }>Última »</button>`;
  }

  function renderError(error) {
    els.results.innerHTML = "";
    els.pagination.innerHTML = "";
    els.empty.hidden = false;
    els.empty.innerHTML = `
      <div class="empty-icon" aria-hidden="true">⚠️</div>
      <h2>Não foi possível buscar</h2>
      <p>${esc(error.message)}</p>
      <div class="quick"><button type="button" data-retry>Tentar de novo</button></div>`;
    const retry = $("[data-retry]", els.empty);
    if (retry) retry.addEventListener("click", () => runSearch({ history: "none" }));
  }

  // ---------------------------------------------------------------------
  // filtros e ações
  // ---------------------------------------------------------------------

  function clearAll() {
    state.q = "";
    state.category = "";
    state.author = "";
    state.sort = "relevance";
    state.page = 1;
    els.q.value = "";
    els.sort.value = "relevance";
    runSearch({ history: "push" });
  }

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    state.q = els.q.value.trim();
    state.page = 1;
    runSearch({ history: "push" });
  });

  els.q.addEventListener("input", () => {
    clearTimeout(debounceTimer);
    const value = els.q.value.trim();
    debounceTimer = setTimeout(() => {
      if (value === state.q) return;
      if (value.length === 1) return;
      state.q = value;
      state.page = 1;
      runSearch({ history: "replace" });
    }, 350);
  });

  els.sort.addEventListener("change", () => {
    state.sort = SORTS.has(els.sort.value) ? els.sort.value : "relevance";
    state.page = 1;
    runSearch({ history: "push" });
  });

  els.quick.addEventListener("click", (event) => {
    const button = event.target.closest("[data-q]");
    if (!button) return;
    state.q = button.dataset.q || "";
    state.category = "";
    state.author = "";
    state.page = 1;
    els.q.value = state.q;
    runSearch({ history: "push" });
  });

  els.clearFilters.addEventListener("click", () => {
    state.category = "";
    state.author = "";
    state.page = 1;
    runSearch({ history: "push" });
  });

  document.addEventListener("click", (event) => {
    const facet = event.target.closest(".facet");
    if (!facet) return;
    const type = facet.dataset.type;
    const value = facet.dataset.value || "";
    if (type !== "category" && type !== "author") return;
    state[type] = state[type] === value ? "" : value;
    state.page = 1;
    runSearch({ history: "push" });
  });

  els.activeFilters.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove]");
    if (!button) return;
    const type = button.dataset.remove;
    if (type !== "category" && type !== "author") return;
    state[type] = "";
    state.page = 1;
    runSearch({ history: "push" });
  });

  els.pagination.addEventListener("click", (event) => {
    const button = event.target.closest("[data-page]");
    if (!button || button.disabled) return;
    const page = Number(button.dataset.page);
    if (!Number.isFinite(page) || page < 1) return;
    state.page = page;
    runSearch({ history: "push", scroll: true });
  });

  els.results.addEventListener("click", (event) => {
    const authorButton = event.target.closest("[data-author]");
    if (authorButton) {
      const value = authorButton.dataset.author || "";
      state.author = state.author === value ? "" : value;
      state.page = 1;
      runSearch({ history: "push" });
      return;
    }
    const categoryButton = event.target.closest("[data-category]");
    if (categoryButton) {
      const value = categoryButton.dataset.category || "";
      state.category = state.category === value ? "" : value;
      state.page = 1;
      runSearch({ history: "push" });
      return;
    }
    const detailButton = event.target.closest("[data-detail]");
    if (detailButton) {
      openDetail(detailButton.dataset.detail);
    }
  });

  // Fallback visual quando a capa do CDN não carrega.
  const coverErrorHandler = (event) => {
    const image = event.target;
    if (!image || image.tagName !== "IMG") return;
    const span = document.createElement("span");
    span.className = "cover-fallback";
    span.setAttribute("aria-hidden", "true");
    span.textContent = "📚";
    image.replaceWith(span);
  };
  els.results.addEventListener("error", coverErrorHandler, true);
  els.modalContent.addEventListener("error", coverErrorHandler, true);

  // ---------------------------------------------------------------------
  // detalhe / modal
  // ---------------------------------------------------------------------

  async function openDetail(bookId) {
    if (!bookId) return;
    lastFocused = document.activeElement;
    els.modal.hidden = false;
    document.body.style.overflow = "hidden";
    els.modalContent.innerHTML = '<p class="muted">Carregando sinopse…</p>';
    const card = $(".modal-card", els.modal);
    if (card) card.focus();

    if (STATIC_MODE) {
      const book = staticById.get(bookId);
      if (book) {
        els.modalContent.innerHTML = detailHTML(book);
      } else {
        els.modalContent.innerHTML = `
          <h2 id="modal-title">Livro não encontrado</h2>
          <p class="muted">Esse livro não está no índice.</p>`;
      }
      return;
    }

    try {
      const book = await fetchJSON("/api/book/" + encodeURIComponent(bookId));
      els.modalContent.innerHTML = detailHTML(book);
    } catch (error) {
      els.modalContent.innerHTML = `
        <h2 id="modal-title">Não foi possível abrir</h2>
        <p class="muted">${esc(error.message)}</p>`;
    }
  }

  function detailHTML(book) {
    const cover = book.cover
      ? `<img src="${esc(book.cover)}" alt="" referrerpolicy="no-referrer">`
      : `<span class="cover-fallback" aria-hidden="true">📚</span>`;
    const categories = (book.categories || [])
      .map((category) => `<span class="badge">${esc(category)}</span>`)
      .join("");
    const extra = Object.entries(book.extra || {})
      .filter(([, value]) => value)
      .map(
        ([key, value]) =>
          `<dt>${esc(key)}</dt><dd>${esc(value)}</dd>`
      )
      .join("");

    return `
      <div class="detail-head">
        <div class="detail-cover">${cover}</div>
        <div>
          <h2 id="modal-title">${esc(book.title)}</h2>
          <p class="detail-author">${
            book.author ? "por " + esc(book.author) : "Autor não informado"
          }</p>
          <div class="book-meta">
            ${categories}
            ${
              book.pages
                ? `<span class="pages">${esc(book.pages)} págs.</span>`
                : ""
            }
          </div>
          <a class="btn-open" href="${esc(
            book.url
          )}" target="_blank" rel="noopener">Abrir no Drive de Pobre ↗</a>
        </div>
      </div>
      <h3 class="detail-section-title">Sinopse</h3>
      <p class="detail-synopsis">${esc(
        book.synopsis ||
          (statsData && statsData.lite
            ? "Sinopse não incluída nesta versão pública. Use “Abrir no Drive de Pobre” para ler no site original."
            : "Sinopse não disponível para este livro.")
      )}</p>
      ${
        extra
          ? `<h3 class="detail-section-title">Informações</h3><dl class="detail-extra">${extra}</dl>`
          : ""
      }`;
  }

  function closeModal() {
    els.modal.hidden = true;
    document.body.style.overflow = "";
    if (lastFocused && typeof lastFocused.focus === "function") {
      lastFocused.focus();
    }
  }

  els.modal.addEventListener("click", (event) => {
    if (event.target.closest("[data-close]")) closeModal();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !els.modal.hidden) {
      closeModal();
      return;
    }
    const isShortcut =
      event.key === "/" ||
      ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k");
    if (isShortcut && !isTyping(event.target)) {
      event.preventDefault();
      els.q.focus();
      els.q.select();
    }
  });

  window.addEventListener("popstate", () => {
    readUrl();
    els.q.value = state.q;
    els.sort.value = state.sort;
    runSearch({ history: "none" });
  });

  // ---------------------------------------------------------------------
  // atualização de dados
  // ---------------------------------------------------------------------

  function setRefreshLoading(loading) {
    if (!els.refreshBtn) return;
    els.refreshBtn.disabled = loading;
    els.refreshBtn.classList.toggle("is-loading", loading);
    const label = $(".btn-refresh-label", els.refreshBtn);
    if (label) label.textContent = loading ? "Atualizando…" : "Atualizar";
  }

  async function fetchRemotePayload() {
    // Tenta endpoints públicos conhecidos. Se o site expuser os dados em JSON,
    // usamos direto; caso contrário, o chamador faz fallback para os dados locais.
    const candidates = [
      REMOTE_SOURCE + "/data/books.json",
      REMOTE_SOURCE + "/api/catalog",
      REMOTE_SOURCE + "/api/books.json",
    ];

    let lastError = null;
    for (const url of candidates) {
      try {
        const payload = await fetchJSON(url, { cache: "no-store" });
        if (payload && Array.isArray(payload.books) && Array.isArray(payload.fields)) {
          return { payload, meta: payload.meta || null, url };
        }
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("Fonte remota indisponível.");
  }

  async function refreshData() {
    if (!STATIC_MODE) {
      // Modo servidor local: apenas refaz a busca e recarrega estatísticas.
      setRefreshLoading(true);
      try {
        await loadStats();
        await runSearch({ history: "none" });
      } finally {
        setRefreshLoading(false);
      }
      return;
    }

    setRefreshLoading(true);
    const hadData = !!(staticBooks && staticBooks.length);
    const previousSummary = els.resultSummary ? els.resultSummary.textContent : "";
    const backup = hadData ? { books: staticBooks, byId: staticById, meta: staticMeta, source: dataSource } : null;
    setStaticStatus("Atualizando dados do acervo…");
    try {
      let usedRemote = false;
      // 1) Tenta puxar dados atualizados do site.
      try {
        setStaticStatus("Buscando dados atualizados no drivedepobre.com…");
        const remote = await fetchRemotePayload();
        buildStaticIndex(remote.payload, remote.meta, "remote");
        usedRemote = true;
      } catch {
        // 2) Fallback: recarrega os JSONs locais com cache busting (pega a
        // versão mais recente publicada no próprio site/app).
        setStaticStatus("Recarregando dados locais atualizados…");
        staticLoadPromise = null;
        const meta = await fetchJSON("data/meta.json", { cache: "no-store" });
        const payload = await fetchJSON("data/books.json", { cache: "no-store" });
        // monta índice (com progresso)
        const fields = (payload && payload.fields) || [];
        const rows = (payload && payload.books) || [];
        const books = new Array(rows.length);
        for (let index = 0; index < rows.length; index += 1) {
          books[index] = bookFromRow(fields, rows[index]);
          if (index > 0 && index % 2000 === 0) {
            setStaticStatus(`Preparando a busca… ${fmt(index)} de ${fmt(rows.length)}`);
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
        staticBooks = books;
        staticById = new Map(books.map((book) => [book.id, book]));
        staticMeta = Object.assign({}, meta || {}, {
          ready: true,
          total_books: books.length,
          total_authors: (meta && meta.total_authors) || countDistinct(books, (b) => b.author),
          total_categories: (meta && meta.total_categories) || countDistinctMany(books, (b) => b.categories || []),
          with_synopsis: (meta && meta.with_synopsis) || books.filter((b) => b.synopsis).length,
          lite: payload && payload.lite === true,
          generated_at: (payload && payload.generated_at) || (meta && meta.generated_at) || "",
          built_at: (meta && meta.built_at) || (payload && payload.generated_at) || "",
          source: (meta && meta.source) || (payload && payload.source) || BASE_URL,
        });
        dataSource = "local";
      }

      await loadStats();
      renderQuick();
      await runSearch({ history: "none" });

      // Feedback discreto no resumo.
      if (els.resultSummary && !/atualizado/.test(els.resultSummary.textContent || "")) {
        const when = formatWhen((staticMeta && (staticMeta.generated_at || staticMeta.built_at)) || "");
        const src = usedRemote ? "do site" : "localmente";
        const note = when ? ` (atualizado ${src} ${when})` : ` (atualizado ${src})`;
        const span = document.createElement("span");
        span.className = "muted";
        span.textContent = note;
        els.resultSummary.appendChild(document.createTextNode(" "));
        els.resultSummary.appendChild(span);
      }
    } catch (error) {
      // Restaura dados anteriores se a atualização falhou.
      if (backup) {
        staticBooks = backup.books;
        staticById = backup.byId;
        staticMeta = backup.meta;
        dataSource = backup.source;
        await loadStats().catch(() => {});
        await runSearch({ history: "none" }).catch(() => {});
        if (els.resultSummary) {
          const span = document.createElement("span");
          span.className = "muted";
          span.textContent = " (não foi possível atualizar agora)";
          els.resultSummary.appendChild(document.createTextNode(" "));
          els.resultSummary.appendChild(span);
        }
      } else {
        if (els.resultSummary && previousSummary) els.resultSummary.textContent = previousSummary;
        renderError(error);
      }
    } finally {
      setRefreshLoading(false);
    }
  }

  // ---------------------------------------------------------------------
  // filtros: aberto no desktop, colapsado no mobile
  // ---------------------------------------------------------------------

  function isDesktopFilters() {
    return window.matchMedia("(min-width: 921px)").matches;
  }

  function syncFiltersDefault() {
    if (!els.filtersPanel) return;
    const desktop = isDesktopFilters();
    // No desktop o painel deve ficar sempre aberto (não colapsável).
    if (desktop) {
      els.filtersPanel.open = true;
      return;
    }
    // No mobile: só aplica o padrão quando o usuário ainda não interagiu.
    if (els.filtersPanel.dataset.userToggled === "true") return;
    els.filtersPanel.open = false;
  }

  function setupFiltersPanel() {
    if (!els.filtersPanel) return;
    // Aplica o padrão antes de escutar toggle para não marcar como interação.
    syncFiltersDefault();
    els.filtersPanel.addEventListener("toggle", () => {
      if (!filtersReady) return;
      if (isDesktopFilters()) {
        // Garante que nunca feche no desktop.
        if (!els.filtersPanel.open) els.filtersPanel.open = true;
        return;
      }
      els.filtersPanel.dataset.userToggled = "true";
    });
    // Reaplica ao cruzar o breakpoint.
    const mq = window.matchMedia("(min-width: 921px)");
    const onChange = () => {
      if (mq.matches) {
        // Sempre aberto no desktop, independente de interação anterior.
        els.filtersPanel.open = true;
      } else {
        // Voltando ao mobile: mantém padrão (colapsado) se não houve interação.
        if (els.filtersPanel.dataset.userToggled !== "true") {
          els.filtersPanel.open = false;
        }
      }
    };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }

  let filtersReady = false;

  // ---------------------------------------------------------------------
  // início
  // ---------------------------------------------------------------------

  readUrl();
  els.q.value = state.q;
  els.sort.value = state.sort;
  setupFiltersPanel();
  // marca pronto após o setup inicial para não tratar o open padrão como clique
  setTimeout(() => { filtersReady = true; }, 0);

  if (els.refreshBtn) {
    els.refreshBtn.addEventListener("click", refreshData);
  }

  if (STATIC_MODE) {
    setLoading();
    (async () => {
      try {
        await loadStaticData();
        await loadStats();
        renderQuick();
        runSearch({ history: "none" });
      } catch (error) {
        renderError(error);
      }
    })();
  } else {
    loadStats();
    renderQuick();
    runSearch({ history: "none" });
  }
})();

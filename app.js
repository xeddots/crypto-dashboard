// XedBoard: prices, watchlist, charts and mood scores
const $ = (selector) => document.querySelector(selector);
const list = $("#list"), statusText = $("#status"), emptyText = $("#empty");
const searchInput = $("#search"), currencySelect = $("#currency");
const allButton = $("#all"), watchButton = $("#watch");
const API = "https://api.coingecko.com/api/v3";
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);

// Live site: ask our Python function. Live Server: call CoinGecko directly.
function apiUrl(path, params) {
  const query = new URLSearchParams(params);
  if (!isLocal) {
    query.set("path", path);
    return `/api/coins?${query}`;
  }
  if (typeof API_KEY !== "undefined") query.set("x_cg_demo_api_key", API_KEY);
  return `${API}/coins/${path}?${query}`;
}

let coins = [];
let loading = true;
let watchOnly = false;
let pauseUntil = 0;
let retryTimer;
let openId = null;
let days = 1;
let watchlist = [];

const TRUSTED_IMAGE_HOSTS = new Set(["coin-images.coingecko.com", "assets.coingecko.com"]);

// Only accept HTTPS images from CoinGecko hosts before injecting into <img src> or CSS url()
function safeImageUrl(raw) {
  if (typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" || !TRUSTED_IMAGE_HOSTS.has(parsed.hostname)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

// Saved stars. Storage can fail or hold bad data, so we guard it.
try {
  const saved = JSON.parse(localStorage.getItem("watchlist"));
  if (Array.isArray(saved)) watchlist = saved.filter((id) => typeof id === "string");
} catch {}

function toggleStar(id) {
  watchlist = watchlist.includes(id) ? watchlist.filter((x) => x !== id) : [...watchlist, id];
  try {
    localStorage.setItem("watchlist", JSON.stringify(watchlist));
  } catch {}
  render();
}

function make(tag, classes, text = "") {
  const element = document.createElement(tag);
  element.className = classes;
  element.textContent = text;
  return element;
}

function button(classes, text, onClick) {
  const element = make("button", classes, text);
  element.type = "button";
  element.addEventListener("click", onClick);
  return element;
}

function money(value, compact = false) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: currencySelect.value.toUpperCase(),
    currencyDisplay: "narrowSymbol",
    ...(compact
      ? { notation: "compact", maximumFractionDigits: 2 }
      : Math.abs(value ?? 0) >= 1
        ? { minimumFractionDigits: value >= 100000 ? 0 : 2, maximumFractionDigits: value >= 100000 ? 0 : 2 }
        : { maximumSignificantDigits: 6 }),
  }).format(value ?? 0);
}

function changeText(coin) {
  const percent = Number((coin.price_change_percentage_24h ?? 0).toFixed(1));
  if (percent === 0) return make("span", "text-muted", "0.0%");
  const colour = percent > 0 ? "text-emerald-400" : "text-red-400";
  return make("span", colour, `${percent > 0 ? "▲" : "▼"} ${Math.abs(percent).toFixed(1)}%`);
}

// Our own 0-100 estimate: 40% 24h change, 30% 7d change, 30% place in today's range
function mood(coin) {
  const clamp = (n) => Math.max(0, Math.min(100, n));
  const range = coin.high_24h - coin.low_24h;
  const position = range > 0 ? clamp(((coin.current_price - coin.low_24h) / range) * 100) : 50;
  const day = clamp(50 + (coin.price_change_percentage_24h ?? 0) * 5);
  const week = clamp(50 + (coin.price_change_percentage_7d_in_currency ?? 0) * 2.5);
  const score = Math.round(day * 0.4 + week * 0.3 + position * 0.3);
  const label = score < 25 ? "Extreme Fear" : score < 45 ? "Fear" : score <= 55 ? "Neutral" : score <= 75 ? "Greed" : "Extreme Greed";
  return { score, label };
}

// One details panel, moved under whichever coin is open
const panel = make("div", "border-t border-line bg-panel p-4");
const stats = make("div", "grid grid-cols-2 gap-4 sm:grid-cols-4");
const frames = make("div", "mt-4 flex gap-2");
const note = make("p", "mt-2 text-sm text-muted");
const chartBox = make("div", "mt-2 h-72 w-full");
panel.append(stats, frames, note, chartBox);

for (const [value, text] of [[1, "1D"], [7, "7D"], [30, "30D"]]) {
  const frame = button("rounded-md border border-line px-3 py-1 text-sm aria-pressed:border-gold aria-pressed:text-gold", text, () => {
    days = value;
    for (const other of frames.children) other.ariaPressed = String(other === frame);
    loadChart();
  });
  frame.ariaPressed = String(value === days);
  frames.append(frame);
}

let chart, series, chartRequest = 0;
const chartCache = new Map();

async function loadChart() {
  if (!openId) return;
  const request = ++chartRequest;
  const params = new URLSearchParams({ vs_currency: currencySelect.value, days });
  const key = `${openId}?${params}`;
  series?.setData([]);
  note.textContent = "Loading chart...";

  try {
    let saved = chartCache.get(key);
    if (!saved || Date.now() - saved.time > 300000) {
      const response = await fetch(apiUrl(`${openId}/ohlc`, params));
      if (!response.ok) throw new Error();
      const payload = await response.json();
      if (!Array.isArray(payload)) throw new Error();
      saved = { time: Date.now(), data: payload };
      chartCache.set(key, saved);
    }
    if (request !== chartRequest) return;
    if (!chart) {
      chart = LightweightCharts.createChart(chartBox, {
        autoSize: true,
        layout: { background: { color: "transparent" }, textColor: "#8a91a6" },
        grid: { vertLines: { visible: false }, horzLines: { color: "rgba(128, 138, 166, 0.2)" } },
        timeScale: { timeVisible: true },
      });
      series = chart.addSeries(LightweightCharts.CandlestickSeries, {
        upColor: "#d4a64a", wickUpColor: "#d4a64a", downColor: "#f87171", wickDownColor: "#f87171", borderVisible: false,
      });
    }
    series.setData(saved.data.map(([time, open, high, low, close]) => ({ time: time / 1000, open, high, low, close })));
    chart.timeScale().fitContent();
    note.textContent = "";
  } catch {
    if (request === chartRequest) note.textContent = "Chart unavailable. Wait a minute, then tap a timeframe.";
  }
}

function fillStats(coin) {
  const { score, label } = mood(coin);
  const items = [
    ["Mood score", `${score} · ${label}`],
    ["Rank", `#${coin.market_cap_rank ?? "-"}`],
    ["Market cap", money(coin.market_cap, true)],
    ["24h volume", money(coin.total_volume, true)],
    ["24h high", money(coin.high_24h)],
    ["24h low", money(coin.low_24h)],
    ["Circulating", `${Math.round(coin.circulating_supply ?? 0).toLocaleString()} ${coin.symbol.toUpperCase()}`],
    ["All-time high", money(coin.ath)],
  ];
  stats.replaceChildren(...items.map(([name, value]) => {
    const item = make("div", "");
    item.append(make("p", "text-xs text-muted", name), make("p", "font-semibold", value));
    return item;
  }));
}

function toggleOpen(id) {
  openId = openId === id ? null : id;
  render();
  document.getElementById(`open-${id}`)?.focus(); // keep the keyboard position
  loadChart();
}

// Card colour for well-known coins. Others get gold.
const tints = {
  btc: "#f7931a", eth: "#627eea", usdt: "#26a17b", bnb: "#f3ba2f", sol: "#9945ff",
  usdc: "#2775ca", xrp: "#5b7a99", doge: "#c2a633", ada: "#3468d1", trx: "#eb0029",
};

function render() {
  list.replaceChildren();
  $("#highlights").replaceChildren();
  emptyText.classList.add("hidden");
  if (loading) {
    for (let i = 0; i < 6; i++) list.append(make("div", "my-2 h-12 animate-pulse rounded-md bg-panel"));
    return;
  }

  const best = (value) => coins.reduce((a, b) => (value(b) > value(a) ? b : a), coins[0]);
  const movers = coins.length
    ? [
        ["Top gainer", best((c) => c.price_change_percentage_24h ?? -Infinity)],
        ["Top loser", best((c) => -(c.price_change_percentage_24h ?? Infinity))],
        ["Highest volume", best((c) => c.total_volume ?? 0)],
      ]
    : [];
  for (const [title, coin] of movers) {
    const card = make("div", "w-44 shrink-0 snap-start rounded-md border border-line bg-panel p-4 sm:w-auto sm:min-w-0");
    const extra = title === "Highest volume" ? make("p", "text-sm text-muted", `Vol ${money(coin.total_volume, true)}`) : changeText(coin);
    card.append(make("p", "text-xs text-gold", title), make("p", "truncate text-sm text-muted", coin.name), make("p", "truncate text-lg font-bold", money(coin.current_price)), extra);
    $("#highlights").append(card);
  }

  const query = searchInput.value.trim().toLowerCase();
  const shown = coins.filter(
    (coin) => (!watchOnly || watchlist.includes(coin.id)) && `${coin.name} ${coin.symbol}`.toLowerCase().includes(query)
  );

  let message = "";
  if (!coins.length) message = "No prices to show yet.";
  else if (watchOnly && !watchlist.length) message = "Your watchlist is empty. Star a coin to add it.";
  else if (!shown.length) message = "No coins match.";
  emptyText.textContent = message;
  emptyText.classList.toggle("hidden", !message);

  const sorters = {
    price: (a, b) => b.current_price - a.current_price,
    gain: (a, b) => (b.price_change_percentage_24h ?? 0) - (a.price_change_percentage_24h ?? 0),
    loss: (a, b) => (a.price_change_percentage_24h ?? 0) - (b.price_change_percentage_24h ?? 0),
  };
  const order = sorters[$("#sort").value]; // no sorter means market cap, the API's order
  if (order) shown.sort(order);

  for (const coin of shown) {
    const item = make("div", "coin");
    const safeLogo = safeImageUrl(coin.image);
    item.style.setProperty("--tint", tints[coin.symbol] ?? "#d4a64a");
    if (safeLogo) item.style.setProperty("--logo", `url("${encodeURI(safeLogo)}")`);
    const row = make("div", "flex flex-wrap items-center gap-x-3 gap-y-2 py-3");

    const saved = watchlist.includes(coin.id);
    const star = button("fav", "", () => toggleStar(coin.id));
    const hint = saved ? "Remove favourite" : "Favourite this";
    star.ariaLabel = `${hint}: ${coin.name}`;
    star.ariaPressed = String(saved);
    star.append(
      make("span", "icon", saved ? "★" : "☆"),
      make("span", "tip", hint),
      make("span", "word", saved ? "Favourited ✓" : "Favourite this")
    );

    const open = button("open flex min-w-0 flex-1 items-center gap-3 text-left", "", () => toggleOpen(coin.id));
    open.ariaExpanded = String(openId === coin.id);
    open.id = `open-${coin.id}`;
    const logo = make("img", "h-7 w-7 shrink-0");
    if (safeLogo) logo.src = safeLogo;
    logo.alt = "";
    const name = make("span", "min-w-0 flex-1");
    name.title = coin.name;
    name.append(make("span", "block truncate font-semibold", coin.name), make("span", "block text-xs text-muted", coin.symbol.toUpperCase()));
    const { score, label } = mood(coin);
    const badge = make("span", "hidden w-36 text-sm text-gold sm:block", `${score} ${label}`);
    const price = make("span", "w-28 shrink-0 text-right sm:w-40");
    price.append(make("span", "block font-semibold", money(coin.current_price)), changeText(coin));
    const isOpen = openId === coin.id;
    const overview = make("span", `overview flex shrink-0 items-center gap-2 rounded-full border border-gold/60 px-3 py-1 text-sm ${isOpen ? "bg-gold text-ink" : "text-gold"}`);
    // Fixed markup only. Never put API data into innerHTML.
    overview.innerHTML = `<span class="hidden sm:inline">Overview</span><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 4v16h16M8 16l4-5 3 3 5-7"/></svg>`;
    open.append(logo, name, badge, overview, price);

    row.append(star, open);
    item.append(row);
    if (openId === coin.id) {
      fillStats(coin);
      item.append(panel);
    }
    list.append(item);
  }
}

async function loadMood() {
  try {
    const response = await fetch("https://api.alternative.me/fng/?limit=1");
    if (!response.ok) throw new Error();
    const { value, value_classification } = (await response.json()).data[0];
    const clamped = Math.max(0, Math.min(100, Number(value) || 0));
    $("#fngValue").textContent = String(clamped);
    $("#fngLabel").textContent = value_classification;
    $("#fngBar").style.width = `${clamped}%`;
  } catch {
    $("#fngLabel").textContent = "Unavailable right now";
  }
}

async function loadCoins() {
  if (Date.now() < pauseUntil) return; // cooling down after an error
  const currency = currencySelect.value;
  const params = new URLSearchParams({ vs_currency: currency, per_page: 100, price_change_percentage: "7d" });

  try {
    const response = await fetch(apiUrl("markets", params));
    if (response.status === 429) throw new Error("Too many requests (rate limit).");
    if (!response.ok) throw new Error(`Request failed (${response.status}).`);
    const data = await response.json();
    if (!Array.isArray(data)) throw new Error("Unexpected response from server.");
    if (currency !== currencySelect.value) return;
    coins = data;
    statusText.textContent = `Updated ${new Date().toLocaleTimeString()}`;
  } catch (error) {
    if (currency !== currencySelect.value) return;
    // fetch throws a TypeError when the request can't get through
    const reason = error instanceof TypeError ? "Network problem or rate limit." : error.message;
    statusText.textContent = `${reason} Retrying in about a minute.`;
    pauseUntil = Date.now() + 60000;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(refresh, 60500);
  }
  loading = false;
  render();
}

function refresh() {
  if (!document.hidden) loadCoins();
}

function setView(onlyWatchlist) {
  watchOnly = onlyWatchlist;
  allButton.ariaPressed = String(!watchOnly);
  watchButton.ariaPressed = String(watchOnly);
  render();
}

allButton.addEventListener("click", () => setView(false));
watchButton.addEventListener("click", () => setView(true));
searchInput.addEventListener("input", render);
const sortMenu = $("#sortMenu");
for (const option of sortMenu.querySelectorAll("[data-sort]")) {
  option.addEventListener("click", () => {
    $("#sort").value = option.dataset.sort;
    $("#sortLabel").textContent = option.textContent;
    sortMenu.open = false;
    render();
  });
}
// Close the menu with Escape or a click outside it
document.addEventListener("click", (event) => {
  if (!sortMenu.contains(event.target)) sortMenu.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") sortMenu.open = false;
});
currencySelect.addEventListener("change", () => {
  coins = [];
  loading = Date.now() >= pauseUntil;
  if (loading) statusText.textContent = "Loading prices...";
  render();
  loadCoins();
  loadChart();
});
document.addEventListener("visibilitychange", refresh);
setInterval(refresh, 60000);

function loadLocalConfig() {
  if (!isLocal) return Promise.resolve();
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = "config.js";
    script.onload = resolve;
    script.onerror = resolve;
    document.head.append(script);
  });
}

render();
loadLocalConfig().then(loadCoins);
loadMood();
setInterval(loadMood, 3600000);

// Dark and light theme, remembered in the browser
const themeButton = $("#theme");
function setTheme(light) {
  document.documentElement.classList.toggle("light", light);
  themeButton.ariaChecked = String(light);
  try {
    localStorage.setItem("theme", light ? "light" : "dark");
  } catch {}
}
themeButton.addEventListener("click", () => setTheme(!document.documentElement.classList.contains("light")));
let savedTheme;
try {
  savedTheme = localStorage.getItem("theme");
} catch {}
setTheme(savedTheme === "light");
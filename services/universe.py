"""Universe loader for NSE indices, F&O list, and custom watchlists."""
from __future__ import annotations

import csv
import json
import re
import threading
import time
from io import StringIO
from pathlib import Path
import requests
from core.config import settings
from core.logging import logger

_PUBLIC_INDICES_CACHE: dict[str, set[str]] = {}
_PUBLIC_INDICES_TS: float = 0.0
_PUBLIC_INDICES_TTL: float = 1800.0
_PUBLIC_INDICES_LOCK = threading.Lock()

INDEX_URLS = {
    "Nifty50": "https://archives.nseindia.com/content/indices/ind_nifty50list.csv",
    "IT": "https://archives.nseindia.com/content/indices/ind_niftyitlist.csv",
    "Bank": "https://archives.nseindia.com/content/indices/ind_niftybanklist.csv",
    "Smallcap": "https://archives.nseindia.com/content/indices/ind_niftysmallcap100list.csv",
}
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; AlgoScanner/2.0)", "Accept": "text/csv,*/*"}


def _symbols_from_csv(text: str) -> set[str]:
    reader = csv.DictReader(StringIO(text.lstrip("\ufeff")))
    if not reader.fieldnames or "Symbol" not in reader.fieldnames:
        raise ValueError("NSE response is not a constituent CSV")
    return {row["Symbol"].strip().upper() for row in reader if row.get("Symbol")}


def _load_fallback() -> dict[str, set[str]]:
    if not settings.FALLBACK_PATH.exists():
        return {}
    try:
        values = json.loads(settings.FALLBACK_PATH.read_text(encoding="utf-8"))
        return {name: {str(s).upper() for s in syms} for name, syms in values.items()}
    except Exception:
        return {}


def _load_symbols_from_file(file_path: Path) -> set[str]:
    if not file_path.exists():
        return set()
    symbols = set()
    for line in file_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or line.startswith("//"):
            continue
        if "#" in line:
            line = line.split("#")[0]
        for token in re.split(r"[\s,]+", line):
            token_clean = token.upper().strip()
            token_clean = re.sub(r"1!$", "", token_clean)
            if token_clean.startswith("BSE:") or token_clean.startswith("NSE:"):
                prefix, sym = token_clean.split(":", 1)
                sym = sym.replace(".NS", "").replace(".BO", "").strip()
                if sym == "BAJAJ_AUTO":
                    sym = "BAJAJ-AUTO"
                if sym and re.match(r"^[A-Z0-9\-&]+$", sym):
                    symbols.add(f"{prefix}:{sym}" if prefix == "BSE" else sym)
            else:
                sym = token_clean.replace(".NS", "").replace(".BO", "").strip()
                if sym == "BAJAJ_AUTO":
                    sym = "BAJAJ-AUTO"
                if sym and re.match(r"^[A-Z0-9\-&]+$", sym):
                    symbols.add(sym)
    return symbols


def load_custom_watchlists(user_id: int = 1) -> dict[str, list[str]]:
    """Load user-imported watchlists from WatchlistRepository."""
    from db.watchlist_repository import WatchlistRepository
    return WatchlistRepository.load_custom_watchlists(user_id=user_id)


def save_custom_watchlist(name: str, symbols: list[str], user_id: int = 1) -> None:
    """Save an imported watchlist for a specific user."""
    from db.watchlist_repository import WatchlistRepository
    WatchlistRepository.save_custom_watchlist(name, symbols, user_id=user_id)


def delete_custom_watchlist(name: str, user_id: int = 1) -> bool:
    """Remove a custom watchlist for a specific user."""
    from db.watchlist_repository import WatchlistRepository
    return WatchlistRepository.delete_custom_watchlist(name, user_id=user_id)


def import_tradingview_watchlist(url: str, custom_name: str | None = None, user_id: int = 1) -> dict:
    """Fetch a public TradingView watchlist URL and extract all constituent tickers."""
    url = url.strip()
    if not url.startswith("http"):
        raise ValueError("Invalid URL. Must start with http:// or https://")

    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    }

    response = requests.get(url, headers=headers, timeout=15)
    response.raise_for_status()
    html_text = response.text

    # Extract title if custom_name is not provided
    name = custom_name.strip() if custom_name and custom_name.strip() else ""
    if not name:
        title_match = re.search(r"<title>(.*?)</title>", html_text, re.IGNORECASE)
        if title_match:
            raw_title = title_match.group(1)
            clean_title = re.sub(r"(\s*—\s*Watchlist.*|\s*—\s*TradingView.*)", "", raw_title).strip()
            if clean_title and clean_title.lower() != "tradingview":
                name = clean_title
        if not name:
            id_match = re.search(r"/watchlists/(\d+)", url)
            name = f"Watchlist_{id_match.group(1)}" if id_match else "Imported Watchlist"

    # Extract tickers
    symbols: list[str] = []
    seen: set[str] = set()

    matches = re.findall(r'"symbol":"(?:NSE:|BSE:)?([A-Za-z0-9_&!]+)"', html_text)
    matches += re.findall(r'(?:NSE|BSE):([A-Za-z0-9_&!]+)', html_text)

    for sym in matches:
        sym_clean = sym.replace("1!", "").strip().upper()
        if sym_clean.startswith("NSE:"):
            sym_clean = sym_clean.replace("NSE:", "")
        if sym_clean == "BAJAJ_AUTO":
            sym_clean = "BAJAJ-AUTO"
        if sym_clean and sym_clean not in seen and len(sym_clean) <= 20:
            seen.add(sym_clean)
            symbols.append(sym_clean)

    if not symbols:
        raise ValueError("Could not find any tickers in the provided TradingView link. Ensure the watchlist is public.")

    save_custom_watchlist(name, symbols, user_id=user_id)
    logger.info(f"Imported TradingView watchlist '{name}' with {len(symbols)} symbols for user {user_id}")

    return {
        "name": name,
        "count": len(symbols),
        "symbols": symbols,
        "url": url,
    }


def _load_public_indices() -> dict[str, set[str]]:
    """Load public index constituents with a 30-minute in-memory cache."""
    global _PUBLIC_INDICES_TS
    now = time.time()
    if _PUBLIC_INDICES_CACHE and (now - _PUBLIC_INDICES_TS) < _PUBLIC_INDICES_TTL:
        return {k: set(v) for k, v in _PUBLIC_INDICES_CACHE.items()}

    with _PUBLIC_INDICES_LOCK:
        now = time.time()
        if _PUBLIC_INDICES_CACHE and (now - _PUBLIC_INDICES_TS) < _PUBLIC_INDICES_TTL:
            return {k: set(v) for k, v in _PUBLIC_INDICES_CACHE.items()}

        fallback = _load_fallback()
        fresh: dict[str, set[str]] = {}
        for index_name, url in INDEX_URLS.items():
            try:
                response = requests.get(url, headers=HEADERS, timeout=5)
                response.raise_for_status()
                symbols = _symbols_from_csv(response.text)
            except Exception:
                symbols = fallback.get(index_name, set())
            fresh[index_name] = set(symbols)

        _PUBLIC_INDICES_CACHE.clear()
        _PUBLIC_INDICES_CACHE.update(fresh)
        _PUBLIC_INDICES_TS = time.time()
        return {k: set(v) for k, v in fresh.items()}


def load_universe(user_id: int | None = None) -> dict[str, set[str]]:
    """Return map of symbol -> set of index/watchlist memberships.

    If user_id is specified, includes that user's private custom watchlists.
    If user_id is None, includes only standard public market index constituents.
    """
    memberships: dict[str, set[str]] = {}

    for index_name, symbols in _load_public_indices().items():
        for s in symbols:
            memberships.setdefault(s, set()).add(index_name)

    # Load user-specific custom watchlists only if a valid user_id is provided
    if user_id is not None:
        custom_lists = load_custom_watchlists(user_id=user_id)
        for list_name, syms in custom_lists.items():
            for s in syms:
                memberships.setdefault(s, set()).add(list_name)

    return memberships


_NSE_EQUITIES_URL = "https://archives.nseindia.com/content/equities/EQUITY_L.csv"
_NSE_MASTER_CACHE: dict[str, str] = {}
_NSE_MASTER_TS: float = 0.0
_NSE_MASTER_FAIL_UNTIL: float = 0.0
_NSE_MASTER_TTL: float = 86400.0 * 7
_NSE_MASTER_LOCK = threading.Lock()

_FNO_NAMES_CACHE: dict[str, str] | None = None
_SEARCH_CACHE: dict[str, tuple[float, list[dict]]] = {}
_SEARCH_TTL: float = 300.0
_SEARCH_LOCK = threading.Lock()


def _load_fno_names() -> dict[str, str]:
    """Return symbol -> human-readable name derived from pre-resolved F&O slug map."""
    global _FNO_NAMES_CACHE
    if _FNO_NAMES_CACHE is not None:
        return _FNO_NAMES_CACHE
    names: dict[str, str] = {}
    slug_path = settings.BASE_DIR / "config" / "groww_fno_slugs.json"
    if slug_path.exists():
        try:
            raw = json.loads(slug_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for sym, slug in raw.items():
                    s_clean = str(sym).strip().upper()
                    pretty = re.sub(r"-\d+$", "", str(slug or "")).replace("-", " ").title().strip()
                    if s_clean:
                        names[s_clean] = pretty
        except Exception:
            pass
    _FNO_NAMES_CACHE = names
    return names


def _parse_nse_equity_csv(text: str) -> dict[str, str]:
    """Parse NSE EQUITY_L.csv into {symbol: company_name}."""
    reader = csv.DictReader(StringIO(text.lstrip("\ufeff")))
    if not reader.fieldnames:
        return {}
    cols = {c.strip().upper(): c for c in reader.fieldnames if c}
    sym_col = cols.get("SYMBOL")
    name_col = cols.get("NAME OF COMPANY") or cols.get("COMPANY NAME") or cols.get("NAME")
    if not sym_col:
        return {}
    out: dict[str, str] = {}
    for row in reader:
        sym = str(row.get(sym_col) or "").strip().upper()
        if not sym or not re.match(r"^[A-Z0-9\-&]+$", sym):
            continue
        name = str(row.get(name_col) or "").strip() if name_col else ""
        out[sym] = name
    return out


def _load_nse_master() -> dict[str, str]:
    """Load complete NSE listed equity directory from disk cache or NSE archive CSV."""
    global _NSE_MASTER_TS, _NSE_MASTER_FAIL_UNTIL
    now = time.time()
    if _NSE_MASTER_CACHE and (now - _NSE_MASTER_TS) < _NSE_MASTER_TTL:
        return _NSE_MASTER_CACHE

    cache_file = settings.BASE_DIR / "config" / "nse_equities_cache.json"
    with _NSE_MASTER_LOCK:
        now = time.time()
        if _NSE_MASTER_CACHE and (now - _NSE_MASTER_TS) < _NSE_MASTER_TTL:
            return _NSE_MASTER_CACHE

        if cache_file.exists():
            try:
                mtime = float(cache_file.stat().st_mtime)
                data = json.loads(cache_file.read_text(encoding="utf-8"))
                if isinstance(data, dict) and data:
                    _NSE_MASTER_CACHE.clear()
                    _NSE_MASTER_CACHE.update({str(k).upper(): str(v) for k, v in data.items()})
                    _NSE_MASTER_TS = mtime
                    if (now - mtime) < _NSE_MASTER_TTL:
                        return _NSE_MASTER_CACHE
            except Exception:
                pass

        if now >= _NSE_MASTER_FAIL_UNTIL:
            try:
                resp = requests.get(_NSE_EQUITIES_URL, headers=HEADERS, timeout=3.5)
                resp.raise_for_status()
                parsed = _parse_nse_equity_csv(resp.text)
                if parsed:
                    _NSE_MASTER_CACHE.clear()
                    _NSE_MASTER_CACHE.update(parsed)
                    _NSE_MASTER_TS = time.time()
                    try:
                        cache_file.parent.mkdir(parents=True, exist_ok=True)
                        cache_file.write_text(json.dumps(parsed), encoding="utf-8")
                    except Exception:
                        pass
                    return _NSE_MASTER_CACHE
            except Exception as exc:
                _NSE_MASTER_FAIL_UNTIL = time.time() + 300.0
                logger.debug(f"NSE master equity list fetch skipped/unavailable: {exc}")

        return _NSE_MASTER_CACHE


def _build_search_item(
    symbol: str,
    name: str = "",
    membership: list[str] | None = None,
    exchange: str = "NSE",
) -> dict:
    mem = list(membership) if membership else [exchange]
    return {
        "symbol": symbol,
        "name": name,
        "exchange": exchange,
        "membership": mem,
    }


def _fetch_remote_stock_matches(query: str, limit: int = 20) -> list[dict]:
    """Query Groww and Yahoo Finance stock search endpoints for tickers outside local caches."""
    q_norm = query.strip().upper()
    if len(q_norm) < 2:
        return []

    now = time.time()
    with _SEARCH_LOCK:
        cached = _SEARCH_CACHE.get(q_norm)
        if cached and (now - cached[0]) < _SEARCH_TTL:
            return list(cached[1])

    results: list[dict] = []
    seen_syms: set[str] = set()

    # 1. Groww Stocks Search API (fast lookup across all NSE + BSE equities by ticker or name)
    try:
        url = f"https://groww.in/v1/api/search/v1/entity?app=false&entity_type=Stocks&query={requests.utils.quote(query.strip())}"
        resp = requests.get(
            url,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Accept": "application/json",
            },
            timeout=2.5,
        )
        if resp.status_code == 200:
            content = resp.json().get("content") or []
            for item in content:
                nse_code = str(item.get("nse_scrip_code") or "").strip().upper()
                bse_code = str(item.get("bse_scrip_code") or "").strip().upper()
                title = str(item.get("title") or item.get("company_name") or item.get("displayName") or "").strip()
                if nse_code:
                    sym = nse_code
                    exch = "NSE"
                elif bse_code:
                    sym = f"BSE:{bse_code}" if not bse_code.startswith("BSE:") else bse_code
                    exch = "BSE"
                else:
                    continue
                if sym not in seen_syms:
                    seen_syms.add(sym)
                    results.append(_build_search_item(sym, name=title, membership=[exch], exchange=exch))
    except Exception as exc:
        logger.debug(f"Groww stock search unavailable for '{query}': {exc}")

    # 2. Yahoo Finance search fallback (fills Indian equities + global tickers if Groww returned few hits)
    if len(results) < 5:
        try:
            y_url = (
                "https://query1.finance.yahoo.com/v1/finance/search"
                f"?q={requests.utils.quote(query.strip())}&quotesCount={max(limit, 12)}&newsCount=0"
            )
            resp = requests.get(
                y_url,
                headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
                timeout=2.5,
            )
            if resp.status_code == 200:
                quotes = resp.json().get("quotes") or []
                # Prefer Indian listings first (.NS, .BO), then other equities/ETFs
                ordered = sorted(
                    quotes,
                    key=lambda x: (
                        0 if str(x.get("symbol", "")).endswith(".NS")
                        else (1 if str(x.get("symbol", "")).endswith(".BO") else 2)
                    ),
                )
                for q_item in ordered:
                    if q_item.get("quoteType") not in ("EQUITY", "ETF", "INDEX", None):
                        continue
                    raw_sym = str(q_item.get("symbol") or "").strip().upper()
                    if not raw_sym:
                        continue
                    title = str(q_item.get("shortname") or q_item.get("longname") or "").strip()
                    if raw_sym.endswith(".NS"):
                        sym = raw_sym[:-3]
                        exch = "NSE"
                    elif raw_sym.endswith(".BO"):
                        sym = f"BSE:{raw_sym[:-3]}"
                        exch = "BSE"
                    else:
                        sym = raw_sym
                        exch = str(q_item.get("exchDisp") or q_item.get("exchange") or "MARKET").strip()
                    if sym not in seen_syms:
                        seen_syms.add(sym)
                        results.append(_build_search_item(sym, name=title, membership=[exch], exchange=exch))
        except Exception as exc:
            logger.debug(f"Yahoo stock search unavailable for '{query}': {exc}")

    with _SEARCH_LOCK:
        _SEARCH_CACHE[q_norm] = (time.time(), results[:limit])
    return results[:limit]


def search_market_symbols(
    query: str = "",
    user_id: int | None = None,
    limit: int = 25,
) -> list[dict]:
    """Search across watchlist, indices, full NSE directory, and live NSE/BSE/global market feeds."""
    q_raw = (query or "").strip()
    q_upper = q_raw.upper()
    q_clean = re.sub(r"^(?:NSE:|BSE:)", "", q_upper)
    q_clean = re.sub(r"\.(?:NS|BO)$", "", q_clean)

    universe = load_universe(user_id=user_id)
    fno_names = _load_fno_names()
    nse_master = _load_nse_master()

    from services.market_data import MarketDataProvider
    cached_ohlc = MarketDataProvider._CACHE.get("ohlc_data") or {}

    all_symbols: dict[str, dict] = {}
    for sym, mem in universe.items():
        s_u = sym.strip().upper()
        exch = "BSE" if s_u.startswith("BSE:") else "NSE"
        all_symbols[s_u] = _build_search_item(
            s_u,
            name=nse_master.get(s_u) or fno_names.get(s_u, ""),
            membership=sorted(mem),
            exchange=exch,
        )

    for sym in fno_names:
        if sym not in all_symbols and sym not in ("NIFTY50",):
            all_symbols[sym] = _build_search_item(sym, name=fno_names[sym], membership=["F&O", "NSE"], exchange="NSE")

    for sym, comp_name in nse_master.items():
        if sym not in all_symbols:
            all_symbols[sym] = _build_search_item(sym, name=comp_name, membership=["NSE"], exchange="NSE")

    for sym in cached_ohlc.keys():
        s_u = str(sym).strip().upper()
        if s_u and s_u not in all_symbols:
            all_symbols[s_u] = _build_search_item(s_u, name=nse_master.get(s_u, ""), membership=["NSE"], exchange="NSE")

    try:
        from services.upstox_feed import UpstoxPublicFeed
        for mcx_it in UpstoxPublicFeed.get_instance().get_mcx_catalog():
            m_sym = mcx_it["symbol"]
            all_symbols[m_sym] = _build_search_item(
                m_sym,
                name=f"{mcx_it['name']} (MCX Lot {mcx_it['lot_size']})",
                membership=["MCX", "COMMODITY", "F&O"],
                exchange="MCX",
            )
    except Exception:
        pass

    if not q_clean:
        items = sorted(
            all_symbols.values(),
            key=lambda it: (0 if it["symbol"] in universe else 1, it["symbol"]),
        )
        return items[:limit]

    def _score_local(it: dict) -> tuple[int, int, str] | None:
        sym = it["symbol"].upper()
        bare = re.sub(r"^(?:NSE:|BSE:)", "", sym)
        name = (it.get("name") or "").upper()
        mem_str = " ".join(it.get("membership") or []).upper()
        in_univ = 0 if sym in universe else 1
        if bare == q_clean or sym == q_upper:
            return (0, in_univ, sym)
        if bare.startswith(q_clean) or sym.startswith(q_upper):
            return (1, in_univ, sym)
        if q_clean in bare or q_upper in sym:
            return (2, in_univ, sym)
        if name and q_clean in name:
            idx = name.find(q_clean)
            rank = 3 if (idx == 0 or name[idx - 1] == " ") else 4
            return (rank, in_univ, sym)
        if q_clean in mem_str:
            return (5, in_univ, sym)
        return None

    scored_local = []
    for item in all_symbols.values():
        sc = _score_local(item)
        if sc is not None:
            scored_local.append((sc, item))
    scored_local.sort(key=lambda pair: pair[0])

    merged: list[dict] = [item for _, item in scored_local[:limit]]
    seen = {it["symbol"].upper() for it in merged}

    # Supplement with live remote market search when local results are incomplete
    if len(q_clean) >= 2 and (len(merged) < min(limit, 10) or not any(it["symbol"].upper() in (q_upper, q_clean) for it in merged)):
        for r_item in _fetch_remote_stock_matches(q_raw, limit=limit):
            r_sym = r_item["symbol"].upper()
            if r_sym not in seen:
                seen.add(r_sym)
                merged.append(r_item)
            if len(merged) >= limit:
                break

    return merged[:limit]


"""Unauthenticated Upstox Public Market Data Feed for MCX Commodities & NSE Indices.

Uses Upstox's public instrument master (`MCX.json.gz`) and public v3 historical
+ intraday candle endpoints (no account, API key, or OAuth token required).
"""
from __future__ import annotations

import datetime
import gzip
import json
from pathlib import Path
import threading
import time
import urllib.parse
from typing import Any

import pandas as pd
import requests
from requests.adapters import HTTPAdapter

from core.logging import logger


UPSTOX_MCX_MASTER_URL = "https://assets.upstox.com/market-quote/instruments/exchange/MCX.json.gz"
UPSTOX_V3_BASE = "https://api.upstox.com/v3/historical-candle"
MCX_MASTER_DISK_CACHE = Path(__file__).resolve().parent.parent / "config" / "upstox_mcx_instruments.json.gz"

_INDEX_KEYS = {
    "NIFTY50": "NSE_INDEX|Nifty 50",
    "BANKNIFTY": "NSE_INDEX|Nifty Bank",
}

_IST_TZ = datetime.timezone(datetime.timedelta(hours=5, minutes=30))

MCX_PAPER_CATALOG: dict[str, dict[str, Any]] = {
    "CRUDEOIL": {"name": "Crude Oil", "lot_size": 100, "has_options": True},
    "CRUDEOILM": {"name": "Crude Oil Mini", "lot_size": 10, "has_options": True},
    "GOLD": {"name": "Gold", "lot_size": 100, "has_options": True},
    "GOLDM": {"name": "Gold Mini", "lot_size": 10, "has_options": True},
    "GOLDTEN": {"name": "Gold Ten (10g)", "lot_size": 1, "has_options": False},
    "SILVER": {"name": "Silver", "lot_size": 30, "has_options": True},
    "SILVERM": {"name": "Silver Mini", "lot_size": 5, "has_options": True},
    "SILVERMIC": {"name": "Silver Micro", "lot_size": 1, "has_options": False},
    "NATURALGAS": {"name": "Natural Gas", "lot_size": 1250, "has_options": True},
    "NATGASMINI": {"name": "Natural Gas Mini", "lot_size": 250, "has_options": False},
    "COPPER": {"name": "Copper", "lot_size": 2500, "has_options": True},
    "ZINC": {"name": "Zinc", "lot_size": 5000, "has_options": True},
    "ZINCMINI": {"name": "Zinc Mini", "lot_size": 1000, "has_options": False},
    "ALUMINIUM": {"name": "Aluminium", "lot_size": 5000, "has_options": False},
    "ALUMINI": {"name": "Aluminium Mini", "lot_size": 1000, "has_options": False},
    "LEAD": {"name": "Lead", "lot_size": 5000, "has_options": False},
    "LEADMINI": {"name": "Lead Mini", "lot_size": 1000, "has_options": False},
    "NICKEL": {"name": "Nickel", "lot_size": 1500, "has_options": False},
}


class UpstoxPublicFeed:
    """Thread-safe singleton client for Upstox public MCX/NSE intraday & historical candles."""

    _instance: UpstoxPublicFeed | None = None
    _singleton_lock = threading.Lock()

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._session = requests.Session()
        adapter = HTTPAdapter(pool_connections=32, pool_maxsize=32)
        self._session.mount("https://", adapter)
        self._session.mount("http://", adapter)
        self._session.headers.update({
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "application/json",
        })
        self._mcx_instruments: list[dict[str, Any]] = []
        self._mcx_loaded_at: float = 0.0
        self._mcx_ttl: float = 6 * 3600.0  # Refresh instrument master every 6 hours
        self._daily_lock = threading.Lock()
        self._daily_cache: dict[str, tuple[float, list[list[Any]]]] = {}
        self._daily_ttl: float = 300.0
        self._mcx_oc_cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._mcx_oc_ttl: float = 5.0

    @staticmethod
    def normalize_mcx_symbol(symbol: str) -> str:
        """Normalize MCX inputs such as 'MCX:CRUDEOIL1!', 'GOLD FUT', or 'SILVER' to bare symbol."""
        raw = str(symbol or "").strip().upper()
        if raw.startswith("MCX:"):
            raw = raw[4:].strip()
        if raw.endswith("1!"):
            raw = raw[:-2].strip()
        if " FUT" in raw:
            raw = raw.split(" FUT", 1)[0].strip()
        return raw

    @classmethod
    def is_mcx_symbol(cls, symbol: str) -> bool:
        """Return True if symbol represents an MCX commodity instrument."""
        raw = str(symbol or "").strip().upper()
        if raw.startswith("MCX:"):
            return True
        clean = cls.normalize_mcx_symbol(raw)
        if not clean:
            return False
        if clean in MCX_PAPER_CATALOG:
            return True
        inst = cls._instance
        if inst and inst._mcx_instruments:
            return any(x.get("asset_symbol") == clean for x in inst._mcx_instruments)
        return False

    @classmethod
    def get_instance(cls) -> UpstoxPublicFeed:
        with cls._singleton_lock:
            if cls._instance is None:
                cls._instance = UpstoxPublicFeed()
            return cls._instance

    def _get_mcx_instruments(self) -> list[dict[str, Any]]:
        now = time.time()
        if self._mcx_instruments and (now - self._mcx_loaded_at) < self._mcx_ttl:
            return self._mcx_instruments

        with self._lock:
            now = time.time()
            if self._mcx_instruments and (now - self._mcx_loaded_at) < self._mcx_ttl:
                return self._mcx_instruments

            if MCX_MASTER_DISK_CACHE.exists():
                try:
                    age = now - MCX_MASTER_DISK_CACHE.stat().st_mtime
                    if age < self._mcx_ttl:
                        parsed = json.loads(gzip.decompress(MCX_MASTER_DISK_CACHE.read_bytes()))
                        if isinstance(parsed, list) and parsed:
                            self._mcx_instruments = parsed
                            self._mcx_loaded_at = now
                            return self._mcx_instruments
                except Exception as exc:
                    logger.debug(f"Upstox MCX disk cache read error: {exc}")

            try:
                resp = self._session.get(UPSTOX_MCX_MASTER_URL, timeout=12)
                resp.raise_for_status()
                raw_bytes = resp.content
                parsed = json.loads(gzip.decompress(raw_bytes))
                if isinstance(parsed, list) and parsed:
                    self._mcx_instruments = parsed
                    self._mcx_loaded_at = now
                    try:
                        MCX_MASTER_DISK_CACHE.parent.mkdir(parents=True, exist_ok=True)
                        MCX_MASTER_DISK_CACHE.write_bytes(raw_bytes)
                    except Exception as save_exc:
                        logger.debug(f"Upstox MCX disk cache write error: {save_exc}")
                    logger.info(f"Loaded {len(parsed)} MCX instruments from Upstox public master.")
                    return self._mcx_instruments
            except Exception as exc:
                logger.debug(f"Upstox MCX master fetch error: {exc}")
                if MCX_MASTER_DISK_CACHE.exists():
                    try:
                        parsed = json.loads(gzip.decompress(MCX_MASTER_DISK_CACHE.read_bytes()))
                        if isinstance(parsed, list) and parsed:
                            self._mcx_instruments = parsed
                            self._mcx_loaded_at = now
                            return self._mcx_instruments
                    except Exception:
                        pass
            return self._mcx_instruments

    def get_candidate_instrument_keys(self, sym_key: str) -> list[str]:
        """Return ordered Upstox instrument_key candidates (active contract first)."""
        clean = sym_key.strip().upper()
        if clean in _INDEX_KEYS:
            return [_INDEX_KEYS[clean]]

        instruments = self._get_mcx_instruments()
        now_ms = int((time.time() - 3600) * 1000)
        prefix = f"{clean} FUT"
        matches = [
            x
            for x in instruments
            if x.get("asset_symbol") == clean
            and x.get("instrument_type") == "FUT"
            and str(x.get("trading_symbol", "")).startswith(prefix)
            and int(x.get("expiry") or 0) >= now_ms
        ]
        matches.sort(key=lambda x: int(x.get("expiry") or 0))
        return [m["instrument_key"] for m in matches[:2] if m.get("instrument_key")]

    def _fetch_daily_bars(self, inst_key: str) -> list[list[Any]]:
        """Return cached recent daily candles (oldest -> newest) for prev_close and offline fallback."""
        now = time.time()
        with self._daily_lock:
            cached = self._daily_cache.get(inst_key)
            if cached and (now - cached[0]) < self._daily_ttl:
                return cached[1]

        today = datetime.date.today()
        from_date = (today - datetime.timedelta(days=14)).isoformat()
        to_date = (today + datetime.timedelta(days=2)).isoformat()
        encoded_key = urllib.parse.quote(inst_key, safe="")
        daily_url = f"{UPSTOX_V3_BASE}/{encoded_key}/days/1/{to_date}/{from_date}"
        try:
            resp = self._session.get(daily_url, timeout=4.5)
            if resp.status_code == 200:
                bars = resp.json().get("data", {}).get("candles", [])
                if bars:
                    ordered = sorted(bars, key=lambda c: str(c[0]))
                    with self._daily_lock:
                        self._daily_cache[inst_key] = (now, ordered)
                    return ordered
        except Exception as exc:
            logger.debug(f"Upstox daily fetch error ({inst_key}): {exc}")
        return cached[1] if cached else []

    def fetch_live_quote(self, sym_key: str) -> dict[str, Any] | None:
        """Fetch near-real-time quote using Upstox 1-minute intraday candles + cached prior day close."""
        clean = sym_key.strip().upper()
        candidates = self.get_candidate_instrument_keys(clean)
        for inst_key in candidates:
            encoded_key = urllib.parse.quote(inst_key, safe="")
            intra_url = f"{UPSTOX_V3_BASE}/intraday/{encoded_key}/minutes/1"
            daily_bars = self._fetch_daily_bars(inst_key)

            intra_bars: list[list[Any]] = []
            try:
                r_intra = self._session.get(intra_url, timeout=4.5)
                if r_intra.status_code == 200:
                    intra_bars = r_intra.json().get("data", {}).get("candles", []) or []
            except Exception as exc:
                logger.debug(f"Upstox 1m intraday quote error ({inst_key}): {exc}")

            if intra_bars:
                ordered = sorted(intra_bars, key=lambda c: str(c[0]))
                latest = ordered[-1]
                first = ordered[0]
                latest_date = str(latest[0])[:10]
                prior_daily = [b for b in daily_bars if str(b[0])[:10] < latest_date]
                prev_close = float(prior_daily[-1][4]) if prior_daily else float(first[1])

                ltp = round(float(latest[4]), 2)
                opn = round(float(first[1]), 2)
                high = round(max(float(b[2]) for b in ordered), 2)
                low = round(min(float(b[3]) for b in ordered), 2)
                vol = int(sum(float(b[5] or 0.0) for b in ordered))
                chg_pts = round(ltp - prev_close, 2)
                chg_pct = round((chg_pts / prev_close) * 100.0, 2) if prev_close > 0 else 0.0
                return {
                    "ltp": ltp,
                    "open": opn,
                    "high": high,
                    "low": low,
                    "volume": vol,
                    "change_pts": chg_pts,
                    "change_pct": chg_pct,
                    "timestamp": time.time(),
                    "is_static_fallback": False,
                }

            if daily_bars:
                last_day = daily_bars[-1]
                prev_day = daily_bars[-2] if len(daily_bars) >= 2 else last_day
                prev_close = float(prev_day[4])
                ltp = round(float(last_day[4]), 2)
                opn = round(float(last_day[1]), 2)
                high = round(float(last_day[2]), 2)
                low = round(float(last_day[3]), 2)
                vol = int(float(last_day[5] or 0.0))
                chg_pts = round(ltp - prev_close, 2)
                chg_pct = round((chg_pts / prev_close) * 100.0, 2) if prev_close > 0 else 0.0
                return {
                    "ltp": ltp,
                    "open": opn,
                    "high": high,
                    "low": low,
                    "volume": vol,
                    "change_pts": chg_pts,
                    "change_pct": chg_pct,
                    "timestamp": time.time(),
                    "is_static_fallback": False,
                }
        return None

    @staticmethod
    def _exp_ms_to_ist_date(exp_ms: int) -> str:
        return datetime.datetime.fromtimestamp(int(exp_ms) / 1000.0, tz=_IST_TZ).strftime("%Y-%m-%d")

    @staticmethod
    def _extract_multiplier(inst: dict[str, Any], default: int = 1) -> int:
        mult = inst.get("qty_multiplier") or inst.get("lot_size") or default
        try:
            return max(1, int(round(float(mult))))
        except Exception:
            return max(1, int(default))

    def get_mcx_catalog(self) -> list[dict[str, Any]]:
        """Return tradeable MCX commodity metadata (symbol, name, multiplier, has_options)."""
        catalog: dict[str, dict[str, Any]] = {
            sym: {
                "symbol": sym,
                "name": meta["name"],
                "lot_size": int(meta["lot_size"]),
                "has_options": bool(meta.get("has_options", False)),
                "exchange": "MCX",
            }
            for sym, meta in MCX_PAPER_CATALOG.items()
        }
        try:
            insts = self._get_mcx_instruments()
            now_ms = int((time.time() - 3600) * 1000)
            active_futs: dict[str, list[dict[str, Any]]] = {}
            opt_syms: set[str] = set()
            for x in insts:
                asym = str(x.get("asset_symbol") or "").strip().upper()
                if not asym or int(x.get("expiry") or 0) < now_ms:
                    continue
                itype = x.get("instrument_type")
                if itype == "FUT" and str(x.get("trading_symbol") or "").startswith(f"{asym} FUT"):
                    active_futs.setdefault(asym, []).append(x)
                elif itype in ("CE", "PE"):
                    opt_syms.add(asym)

            for asym, futs in active_futs.items():
                futs.sort(key=lambda x: int(x.get("expiry") or 0))
                front = futs[0]
                mult = self._extract_multiplier(front, catalog.get(asym, {}).get("lot_size", 1))
                pretty_name = catalog.get(asym, {}).get("name") or str(front.get("name") or asym).title()
                catalog[asym] = {
                    "symbol": asym,
                    "name": pretty_name,
                    "lot_size": mult,
                    "has_options": asym in opt_syms or catalog.get(asym, {}).get("has_options", False),
                    "exchange": "MCX",
                }
        except Exception as exc:
            logger.debug(f"MCX catalog build fallback: {exc}")
        return sorted(catalog.values(), key=lambda it: (0 if it["symbol"] in MCX_PAPER_CATALOG else 1, it["symbol"]))

    def get_mcx_future_spec(self, sym_key: str, expiry_date: str | None = None) -> dict[str, Any]:
        """Return active MCX futures contract details (lot multiplier, expiry, trading_symbol)."""
        clean = self.normalize_mcx_symbol(sym_key)
        cat_meta = MCX_PAPER_CATALOG.get(clean, {})
        default_lot = int(cat_meta.get("lot_size") or 1)
        display_name = cat_meta.get("name") or clean
        today = datetime.datetime.now(tz=_IST_TZ).date()

        try:
            insts = self._get_mcx_instruments()
            now_ms = int((time.time() - 3600) * 1000)
            prefix = f"{clean} FUT"
            matches = [
                x
                for x in insts
                if x.get("asset_symbol") == clean
                and x.get("instrument_type") == "FUT"
                and str(x.get("trading_symbol", "")).startswith(prefix)
                and int(x.get("expiry") or 0) >= now_ms
            ]
            matches.sort(key=lambda x: int(x.get("expiry") or 0))
            if matches:
                expiries: list[dict[str, Any]] = []
                seen_dates: set[str] = set()
                selected = matches[0]
                clean_exp = (expiry_date or "").strip()
                for m in matches:
                    exp_str = self._exp_ms_to_ist_date(int(m["expiry"]))
                    if clean_exp and exp_str == clean_exp:
                        selected = m
                    if exp_str not in seen_dates:
                        seen_dates.add(exp_str)
                        exp_d = datetime.date.fromisoformat(exp_str)
                        dte = max(0.5, float((exp_d - today).days))
                        expiries.append({
                            "date": exp_str,
                            "days_to_expiry": dte,
                            "trading_symbol": m.get("trading_symbol"),
                            "label": f"{exp_d.strftime('%d %b %Y')} ({int(dte)}d)" if dte >= 1 else f"{exp_d.strftime('%d %b %Y')} (Today)",
                            "type": "Futures",
                            "is_current": len(expiries) == 0,
                        })

                sel_exp = self._exp_ms_to_ist_date(int(selected["expiry"]))
                sel_dte = max(0.5, float((datetime.date.fromisoformat(sel_exp) - today).days))
                return {
                    "symbol": clean,
                    "name": display_name,
                    "exchange": "MCX",
                    "trading_symbol": selected.get("trading_symbol") or f"{clean} FUT",
                    "instrument_key": selected.get("instrument_key"),
                    "expiry_date": sel_exp,
                    "days_to_expiry": sel_dte,
                    "lot_size": self._extract_multiplier(selected, default_lot),
                    "expiries": expiries[:4],
                }
        except Exception as exc:
            logger.debug(f"MCX future spec error for {clean}: {exc}")

        fallback_exp = (today + datetime.timedelta(days=15)).isoformat()
        return {
            "symbol": clean,
            "name": display_name,
            "exchange": "MCX",
            "trading_symbol": f"{clean} FUT",
            "instrument_key": None,
            "expiry_date": fallback_exp,
            "days_to_expiry": 15.0,
            "lot_size": default_lot,
            "expiries": [{
                "date": fallback_exp,
                "days_to_expiry": 15.0,
                "trading_symbol": f"{clean} FUT",
                "label": f"{fallback_exp} (15d)",
                "type": "Futures",
                "is_current": True,
            }],
        }

    def _fetch_option_leg_quote(self, inst_key: str) -> dict[str, Any]:
        """Pull latest intraday 1m (or recent 1d) price, change%, and OI for an MCX option leg."""
        encoded = urllib.parse.quote(inst_key, safe="")
        intra_url = f"{UPSTOX_V3_BASE}/intraday/{encoded}/minutes/1"
        bars: list[list[Any]] = []
        try:
            r = self._session.get(intra_url, timeout=4.0)
            if r.status_code == 200:
                bars = r.json().get("data", {}).get("candles", []) or []
        except Exception:
            pass

        if bars:
            ordered = sorted(bars, key=lambda c: str(c[0]))
            latest = ordered[-1]
            first = ordered[0]
            opn = float(first[1] or 0.0)
            ltp = round(float(latest[4] or 0.0), 2)
            chg_pct = round(((ltp - opn) / opn) * 100.0, 2) if opn > 0 else 0.0
            oi = int(float(latest[6])) if len(latest) > 6 and latest[6] is not None else 0
            return {"ltp": ltp, "change_pct": chg_pct, "oi": oi, "is_live": ltp > 0}

        daily = self._fetch_daily_bars(inst_key)
        if daily:
            last_d = daily[-1]
            prev_d = daily[-2] if len(daily) >= 2 else last_d
            prev_c = float(prev_d[4] or 0.0)
            ltp = round(float(last_d[4] or 0.0), 2)
            chg_pct = round(((ltp - prev_c) / prev_c) * 100.0, 2) if prev_c > 0 else 0.0
            oi = int(float(last_d[6])) if len(last_d) > 6 and last_d[6] is not None else 0
            return {"ltp": ltp, "change_pct": chg_pct, "oi": oi, "is_live": ltp > 0}

        return {"ltp": 0.0, "change_pct": 0.0, "oi": 0, "is_live": False}

    def get_mcx_option_expiries(self, sym_key: str) -> list[dict[str, Any]]:
        """Return active MCX option expiries purely from the cached Upstox instrument master."""
        clean = self.normalize_mcx_symbol(sym_key)
        insts = self._get_mcx_instruments()
        now_ms = int((time.time() - 3600) * 1000)
        opts = [
            x
            for x in insts
            if x.get("asset_symbol") == clean
            and x.get("instrument_type") in ("CE", "PE")
            and int(x.get("expiry") or 0) >= now_ms
        ]
        if not opts:
            return []

        today = datetime.datetime.now(tz=_IST_TZ).date()
        exp_dates = sorted({self._exp_ms_to_ist_date(int(o["expiry"])) for o in opts})
        expiries: list[dict[str, Any]] = []
        for idx_e, exp_str in enumerate(exp_dates[:4]):
            exp_d = datetime.date.fromisoformat(exp_str)
            dte = max(0.5, float((exp_d - today).days))
            tag = "Current" if idx_e == 0 else "Next"
            expiries.append({
                "date": exp_str,
                "days_to_expiry": dte,
                "label": f"{exp_d.strftime('%d %b %Y')} ({int(dte)}d - {tag})",
                "type": tag,
                "is_current": idx_e == 0,
            })
        return expiries

    def get_mcx_option_strikes(
        self,
        sym_key: str,
        spot_price: float | None = None,
        expiry_date: str | None = None,
    ) -> dict[str, Any]:
        """Build real Upstox MCX option chain around ATM with parallel 1m premium + OI quotes."""
        from concurrent.futures import ThreadPoolExecutor
        from services.options_pricing import OptionsPricingService

        clean = self.normalize_mcx_symbol(sym_key)
        fut_spec = self.get_mcx_future_spec(clean)
        lot_size = fut_spec["lot_size"]

        if spot_price is None or spot_price <= 0:
            q = self.fetch_live_quote(clean)
            spot_price = float(q["ltp"]) if q and q.get("ltp") else 0.0

        insts = self._get_mcx_instruments()
        now_ms = int((time.time() - 3600) * 1000)
        opts = [
            x
            for x in insts
            if x.get("asset_symbol") == clean
            and x.get("instrument_type") in ("CE", "PE")
            and int(x.get("expiry") or 0) >= now_ms
        ]
        if not opts:
            raise ValueError(f"No active MCX options found for {clean}")

        expiries = self.get_mcx_option_expiries(clean)
        sorted_exp_dates = [e["date"] for e in expiries]
        exp_set = set(sorted_exp_dates)

        clean_exp = (expiry_date or "").strip().lower()
        target_exp = sorted_exp_dates[0]
        if clean_exp and clean_exp not in ("weekly", "current", "current_weekly"):
            if clean_exp in ("next_weekly", "next", "monthly") and len(sorted_exp_dates) > 1:
                target_exp = sorted_exp_dates[1]
            elif expiry_date.strip() in exp_set:
                target_exp = expiry_date.strip()

        cache_k = f"{clean}_{target_exp}"
        now = time.time()
        cached_oc = self._mcx_oc_cache.get(cache_k)
        if cached_oc and (now - cached_oc[0]) < self._mcx_oc_ttl:
            return dict(cached_oc[1])

        target_opts = [o for o in opts if self._exp_ms_to_ist_date(int(o["expiry"])) == target_exp]
        if target_opts:
            lot_size = self._extract_multiplier(target_opts[0], lot_size)

        unique_strikes = sorted({float(o["strike_price"]) for o in target_opts if o.get("strike_price") is not None})
        if not unique_strikes:
            raise ValueError(f"No MCX option strikes available for {clean} ({target_exp})")

        if spot_price <= 0:
            spot_price = unique_strikes[len(unique_strikes) // 2]

        atm_strike = min(unique_strikes, key=lambda s: abs(s - spot_price))
        atm_idx = unique_strikes.index(atm_strike)
        sel_strikes = unique_strikes[max(0, atm_idx - 5) : atm_idx + 6]

        leg_map: dict[tuple[float, str], dict[str, Any]] = {}
        fetch_keys: list[str] = []
        for o in target_opts:
            st_val = float(o["strike_price"])
            if st_val in sel_strikes:
                pair = (st_val, str(o["instrument_type"]))
                leg_map[pair] = o
                if o.get("instrument_key"):
                    fetch_keys.append(o["instrument_key"])

        leg_quotes: dict[str, dict[str, Any]] = {}
        if fetch_keys:
            with ThreadPoolExecutor(max_workers=min(24, len(fetch_keys))) as pool:
                for k, q_res in zip(fetch_keys, pool.map(self._fetch_option_leg_quote, fetch_keys)):
                    leg_quotes[k] = q_res

        target_dte = next((e["days_to_expiry"] for e in expiries if e["date"] == target_exp), 7.0)
        strikes_out: list[dict[str, Any]] = []
        for st_val in sel_strikes:
            ce_leg = leg_map.get((st_val, "CE"))
            pe_leg = leg_map.get((st_val, "PE"))
            ce_q = leg_quotes.get(ce_leg["instrument_key"], {}) if ce_leg else {}
            pe_q = leg_quotes.get(pe_leg["instrument_key"], {}) if pe_leg else {}

            ce_prem = float(ce_q.get("ltp") or 0.0)
            pe_prem = float(pe_q.get("ltp") or 0.0)
            ce_bsm = OptionsPricingService.calculate_bsm_price(spot_price, st_val, target_dte, symbol=clean, option_type="CE")
            pe_bsm = OptionsPricingService.calculate_bsm_price(spot_price, st_val, target_dte, symbol=clean, option_type="PE")
            if ce_prem <= 0:
                ce_prem = round(float(ce_bsm["premium"]), 2)
            if pe_prem <= 0:
                pe_prem = round(float(pe_bsm["premium"]), 2)

            ce_tag = "ATM" if st_val == atm_strike else ("ITM" if st_val < atm_strike else "OTM")
            pe_tag = "ATM" if st_val == atm_strike else ("ITM" if st_val > atm_strike else "OTM")
            strikes_out.append({
                "strike": st_val,
                "ce_premium": round(ce_prem, 2),
                "pe_premium": round(pe_prem, 2),
                "ce_change_pct": float(ce_q.get("change_pct") or 0.0),
                "pe_change_pct": float(pe_q.get("change_pct") or 0.0),
                "ce_tag": ce_tag,
                "pe_tag": pe_tag,
                "is_atm": st_val == atm_strike,
                "ce_oi": int(ce_q.get("oi") or 0),
                "pe_oi": int(pe_q.get("oi") or 0),
                "ce_delta": ce_bsm["delta"],
                "pe_delta": pe_bsm["delta"],
            })

        result = {
            "symbol": clean,
            "exchange": "MCX",
            "spot_price": round(spot_price, 2),
            "atm_strike": atm_strike,
            "lot_size": lot_size,
            "expiries": expiries,
            "strikes": strikes_out,
            "days_to_expiry": target_dte,
            "source": "Upstox Live MCX Options Feed",
        }
        self._mcx_oc_cache[cache_k] = (now, result)
        return dict(result)

    def get_mcx_option_quote(
        self,
        sym_key: str,
        strike: float,
        option_type: str,
        expiry_date: str | None = None,
    ) -> dict[str, Any]:
        """Fetch live option premium for a specific MCX CE/PE contract (falls back cleanly to BSM if untraded)."""
        from services.options_pricing import OptionsPricingService

        clean = self.normalize_mcx_symbol(sym_key)
        opt_t = str(option_type or "CE").strip().upper()
        spot_q = self.fetch_live_quote(clean)
        spot = float(spot_q["ltp"]) if spot_q and spot_q.get("ltp") else 0.0
        fut_spec = self.get_mcx_future_spec(clean)
        lot_size = fut_spec["lot_size"]

        insts = self._get_mcx_instruments()
        now_ms = int((time.time() - 3600) * 1000)
        matching = [
            x
            for x in insts
            if x.get("asset_symbol") == clean
            and x.get("instrument_type") == opt_t
            and int(x.get("expiry") or 0) >= now_ms
        ]
        matching.sort(key=lambda x: int(x.get("expiry") or 0))
        if not matching:
            raise ValueError(f"No MCX {opt_t} option contracts found for {clean}")

        clean_exp = (expiry_date or "").strip()
        if clean_exp and clean_exp.lower() not in ("weekly", "next_weekly", "monthly", "current", "next"):
            exp_filtered = [x for x in matching if self._exp_ms_to_ist_date(int(x["expiry"])) == clean_exp]
            if exp_filtered:
                matching = exp_filtered
        else:
            first_exp = self._exp_ms_to_ist_date(int(matching[0]["expiry"]))
            matching = [x for x in matching if self._exp_ms_to_ist_date(int(x["expiry"])) == first_exp]

        selected = min(matching, key=lambda x: abs(float(x.get("strike_price") or 0.0) - float(strike)))
        lot_size = self._extract_multiplier(selected, lot_size)
        resolved_exp = self._exp_ms_to_ist_date(int(selected["expiry"]))
        today = datetime.datetime.now(tz=_IST_TZ).date()
        dte = max(0.5, float((datetime.date.fromisoformat(resolved_exp) - today).days))

        q_res = self._fetch_option_leg_quote(selected["instrument_key"]) if selected.get("instrument_key") else {"ltp": 0.0, "is_live": False}
        prem = float(q_res.get("ltp") or 0.0)
        source = "Upstox Live MCX Options Feed"
        if prem <= 0:
            bsm_spot = spot if spot > 0 else float(selected.get("strike_price") or strike)
            prem = round(float(OptionsPricingService.calculate_bsm_price(bsm_spot, float(selected["strike_price"]), dte, symbol=clean, option_type=opt_t)["premium"]), 2)
            source = "MCX BSM Estimate (Illiquid Strike)"

        return {
            "source": source,
            "tradingsymbol": selected.get("trading_symbol") or f"{clean} {int(strike)} {opt_t}",
            "ltp": round(prem, 2),
            "lot_size": lot_size,
            "spot_price": spot,
            "strike_price": float(selected.get("strike_price") or strike),
            "expiry_date": resolved_exp,
            "oi": int(q_res.get("oi") or 0),
        }

    @staticmethod
    def _parse_candles(raw_candles: list[list[Any]]) -> pd.DataFrame:
        if not raw_candles:
            return pd.DataFrame()
        rows = []
        idx = []
        for item in raw_candles:
            if not isinstance(item, (list, tuple)) or len(item) < 5:
                continue
            ts = pd.to_datetime(item[0], errors="coerce")
            if pd.isna(ts):
                continue
            idx.append(ts)
            rows.append({
                "Open": float(item[1]),
                "High": float(item[2]),
                "Low": float(item[3]),
                "Close": float(item[4]),
                "Volume": float(item[5]) if len(item) > 5 and item[5] is not None else 0.0,
            })
        if not rows:
            return pd.DataFrame()
        df = pd.DataFrame(rows, index=pd.DatetimeIndex(idx))
        return df.sort_index()

    def fetch_candles(self, sym_key: str, timeframe: str) -> pd.DataFrame:
        """Fetch merged chunked historical + live intraday candles concurrently from Upstox v3 public API."""
        from concurrent.futures import ThreadPoolExecutor

        clean = sym_key.strip().upper()
        today = datetime.date.today()

        # Keep each Upstox v3 historical call below its ~840-bar / 90-day caps so the latest
        # trading session is never truncated when total requested bars exceed one page.
        if timeframe == "15m":
            unit, interval = "minutes", 15
            windows = (
                ((today - datetime.timedelta(days=11)).isoformat(), (today + datetime.timedelta(days=2)).isoformat()),
                ((today - datetime.timedelta(days=23)).isoformat(), (today - datetime.timedelta(days=12)).isoformat()),
            )
        else:
            # 1h and 3h both fetch 1-hour bars (3h is resampled by caller)
            unit, interval = "hours", 1
            windows = (
                ((today - datetime.timedelta(days=45)).isoformat(), (today + datetime.timedelta(days=2)).isoformat()),
                ((today - datetime.timedelta(days=88)).isoformat(), (today - datetime.timedelta(days=46)).isoformat()),
            )

        candidates = self.get_candidate_instrument_keys(clean)
        for inst_key in candidates:
            encoded_key = urllib.parse.quote(inst_key, safe="")
            hist_urls = [
                f"{UPSTOX_V3_BASE}/{encoded_key}/{unit}/{interval}/{to_date}/{from_date}"
                for from_date, to_date in windows
            ]
            intra_url = f"{UPSTOX_V3_BASE}/intraday/{encoded_key}/{unit}/{interval}"

            def _pull(url: str, tout: float) -> pd.DataFrame:
                try:
                    resp = self._session.get(url, timeout=tout)
                    if resp.status_code == 200:
                        raw_c = resp.json().get("data", {}).get("candles", [])
                        return self._parse_candles(raw_c)
                except Exception as exc:
                    logger.debug(f"Upstox candle fetch error ({inst_key} -> {url}): {exc}")
                return pd.DataFrame()

            with ThreadPoolExecutor(max_workers=len(hist_urls) + 1) as pool:
                hist_futures = [pool.submit(_pull, u, 5.0) for u in hist_urls]
                f_intra = pool.submit(_pull, intra_url, 4.0)
                frames = [fut.result() for fut in hist_futures] + [f_intra.result()]

            non_empty = [df for df in frames if not df.empty]
            if non_empty:
                merged = pd.concat(non_empty)
                merged = merged[~merged.index.duplicated(keep="last")].sort_index()
                if len(merged) >= 20:
                    return merged

        return pd.DataFrame()

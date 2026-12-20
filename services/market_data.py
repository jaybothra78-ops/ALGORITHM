"""Market data provider with caching, ticker mapping, and data normalization."""
from __future__ import annotations

import datetime
import os
import threading
import time
import uuid
import warnings
from typing import Any
import pandas as pd
import yfinance as yf
from core.config import settings
from core.logging import logger

IST_TZ = datetime.timezone(datetime.timedelta(hours=5, minutes=30))


class MarketDataProvider:
    """Thread-safe cached provider for equity and futures OHLC market data."""

    _CACHE: dict[str, Any] = {
        "ohlc_data": {},
        "ohlc_timestamp": 0.0,
        "version": 0,
    }
    _INTRADAY_CACHE: dict[str, Any] = {
        "ohlc_data": {},
        "ohlc_timestamp": 0.0,
        "version": 0,
    }
    _DISK_LOCK = threading.Lock()
    _FETCH_LOCK = threading.Lock()
    _INTRADAY_LOCK = threading.Lock()
    _FAILED_TICKERS: dict[str, float] = {}
    _INTRADAY_FAILED_TICKERS: dict[str, float] = {}
    _SYMBOL_TIMESTAMPS: dict[str, float] = {}
    _INTRADAY_TIMESTAMPS: dict[str, float] = {}
    _SHORT_HISTORY_TIMESTAMPS: dict[tuple[str, str], float] = {}
    _FAILED_COOLDOWN_SECONDS = 900.0
    _STALE_RETRY_COOLDOWN_SECONDS = 900.0
    _SHORT_HISTORY_COOLDOWN_SECONDS = 21600.0
    _LIVE_MARKET_REFRESH_SECONDS = 900.0

    @staticmethod
    def _ist_now() -> datetime.datetime:
        return datetime.datetime.now(IST_TZ)

    @classmethod
    def _expected_latest_market_date(cls, now_ist: datetime.datetime | None = None) -> datetime.date:
        """Return the latest NSE trading day date expected to have daily/intraday data."""
        dt = now_ist or cls._ist_now()
        wd = dt.weekday()
        if wd < 5:
            if (dt.hour, dt.minute) >= (9, 20):
                return dt.date()
            back = 3 if wd == 0 else 1
            return dt.date() - datetime.timedelta(days=back)
        return dt.date() - datetime.timedelta(days=wd - 4)

    @classmethod
    def _is_nse_market_hours(cls, now_ist: datetime.datetime | None = None) -> bool:
        """Return True during active NSE regular session hours (09:15-15:50 IST, Mon-Fri)."""
        dt = now_ist or cls._ist_now()
        if dt.weekday() >= 5:
            return False
        hhmm = (dt.hour, dt.minute)
        return (9, 15) <= hhmm <= (15, 50)

    @staticmethod
    def _last_bar_date_ist(df: pd.DataFrame | None) -> datetime.date | None:
        """Extract the latest bar's calendar date in IST."""
        if df is None or df.empty:
            return None
        try:
            last_ts = pd.Timestamp(df.index[-1])
            if last_ts.tzinfo is not None:
                return last_ts.tz_convert(IST_TZ).date()
            return last_ts.date()
        except Exception:
            return None

    @classmethod
    def _symbol_needs_refresh(
        cls,
        sym: str,
        cached: dict[str, pd.DataFrame],
        timestamps: dict[str, float],
        failed: dict[str, float],
        now: float,
        min_required_bars: int,
        expected_date: datetime.date,
        is_market_hours: bool,
        force_refresh: bool,
        period_cooldown_ts: float = 0.0,
    ) -> bool:
        """Determine whether a symbol must be fetched or refreshed from remote market feeds."""
        if sym.upper() in cls.INVALID_SYMBOLS:
            return False
        if force_refresh:
            return True
        if (now - failed.get(sym, 0.0)) < cls._FAILED_COOLDOWN_SECONDS:
            return False

        df = cached.get(sym)
        if df is None or df.empty:
            return True

        last_fetch_ts = timestamps.get(sym, 0.0)
        last_bar_date = cls._last_bar_date_ist(df)

        if len(df) < min_required_bars:
            if (
                len(df) >= min(settings.MIN_OHLC_ROWS, min_required_bars)
                and last_bar_date is not None
                and last_bar_date >= expected_date
                and (now - period_cooldown_ts) < cls._SHORT_HISTORY_COOLDOWN_SECONDS
                and (not is_market_hours or (now - last_fetch_ts) < cls._LIVE_MARKET_REFRESH_SECONDS)
            ):
                return False
            return True

        if (now - last_fetch_ts) < cls._STALE_RETRY_COOLDOWN_SECONDS:
            return False

        if last_bar_date is None or last_bar_date < expected_date:
            return True

        if is_market_hours and (now - last_fetch_ts) >= cls._LIVE_MARKET_REFRESH_SECONDS:
            return True

        return False

    @classmethod
    def get_cache_version(cls) -> int:
        """Return monotonically increasing version counter for daily OHLC cache."""
        return int(cls._CACHE.get("version", 0))

    @classmethod
    def get_latest_cached_bar_date(cls, symbols: list[str] | None = None) -> str | None:
        """Return the most recent bar date (YYYY-MM-DD) present in the daily cache."""
        cached: dict[str, pd.DataFrame] = cls._CACHE.get("ohlc_data", {})
        if not cached:
            return None
        target_syms = symbols if symbols else list(cached.keys())
        dates = [cls._last_bar_date_ist(cached[s]) for s in target_syms if s in cached]
        valid = [d for d in dates if d is not None]
        return max(valid).isoformat() if valid else None

    @staticmethod
    def _merge_refreshed_ohlc(old_df: pd.DataFrame | None, new_df: pd.DataFrame) -> pd.DataFrame:
        """Preserve deeper historical bars when a shorter-period refresh overlaps cleanly."""
        if old_df is None or old_df.empty or new_df.empty:
            return new_df
        try:
            if old_df.index[0] >= new_df.index[0]:
                return new_df
            first_new_ts = new_df.index[0]
            if first_new_ts in old_df.index:
                old_c = float(old_df.loc[first_new_ts, "Close"])
                new_c = float(new_df.iloc[0]["Close"])
                if old_c > 0 and abs(old_c - new_c) / old_c > 0.02:
                    return new_df
            older = old_df[old_df.index < first_new_ts]
            if older.empty:
                return new_df
            merged = pd.concat([older[["Open", "High", "Low", "Close"]], new_df[["Open", "High", "Low", "Close"]]])
            return merged[~merged.index.duplicated(keep="last")].sort_index()
        except Exception:
            return new_df

    @classmethod
    def _download_yf_batch(
        cls,
        ticker_map: dict[str, str],
        period: str,
        interval: str,
        req_timeout: int,
        label: str,
    ) -> dict[str, pd.DataFrame]:
        """Download multiple Yahoo Finance tickers concurrently with bounded wait."""
        from concurrent.futures import ThreadPoolExecutor, as_completed

        raw_by_sym: dict[str, pd.DataFrame] = {}
        if not ticker_map:
            return raw_by_sym

        workers = min(12, max(1, len(ticker_map)))
        batch_timeout = max(30, min(150, len(ticker_map) * 2))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            fut_map = {
                pool.submit(cls._download_single_ticker_yf, ticker, period, interval, req_timeout): sym
                for ticker, sym in ticker_map.items()
            }
            try:
                for fut in as_completed(fut_map, timeout=batch_timeout):
                    sym = fut_map[fut]
                    try:
                        df = fut.result(timeout=1)
                        if df is not None and not df.empty:
                            raw_by_sym[sym] = df
                    except Exception as exc:
                        logger.debug(f"Failed {label} fetch for {sym}: {exc}")
            except TimeoutError:
                logger.warning(
                    f"Yahoo Finance {label} batch fetch hit timeout with {len(raw_by_sym)}/{len(ticker_map)} symbols completed."
                )
        return raw_by_sym

    @staticmethod
    def _download_single_ticker_yf(ticker: str, period: str, interval: str = "1d", timeout: int = 15) -> pd.DataFrame:
        """Fetch single-ticker OHLC via yf.Ticker().history() (thread-safe; avoids yf.download global state)."""
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            return yf.Ticker(ticker).history(
                period=period,
                interval=interval,
                auto_adjust=False,
                timeout=timeout,
            )

    @staticmethod
    def normalize_ticker(symbol: str) -> str:
        """Convert exchange-prefixed or bare symbol to Yahoo Finance ticker format."""
        s = symbol.strip().upper()
        if s.startswith("BSE:"):
            return s.replace("BSE:", "") + ".BO"
        if s.startswith("NSE:"):
            return s.replace("NSE:", "") + ".NS"
        if s.endswith(".BO") or s.endswith(".NS"):
            return s
        return f"{s}.NS"

    @staticmethod
    def normalize_ohlc(data: pd.DataFrame, min_rows: int = settings.MIN_OHLC_ROWS) -> pd.DataFrame:
        """Validate, strip timezone to naive IST dates, deduplicate, and enforce OHLC invariants."""
        if data.empty:
            raise ValueError("No data returned")

        if isinstance(data.columns, pd.MultiIndex):
            data = data.copy()
            data.columns = data.columns.get_level_values(0)

        clean_index = pd.to_datetime(data.index)
        if clean_index.tz is not None:
            clean_index = clean_index.tz_convert("Asia/Kolkata").tz_localize(None)

        def _get_col_values(name: str):
            if name not in data.columns:
                raise ValueError(f"Missing {name} column")
            col = data[name]
            if isinstance(col, pd.DataFrame):
                col = col.iloc[:, 0]
            return pd.to_numeric(pd.Series(col).squeeze(), errors="coerce").to_numpy(dtype=float)

        result = pd.DataFrame(
            {
                "Open": _get_col_values("Open"),
                "High": _get_col_values("High"),
                "Low": _get_col_values("Low"),
                "Close": _get_col_values("Close"),
            },
            index=clean_index,
        )
        result = result.dropna()
        result = result[(result["Open"] > 0) & (result["High"] > 0) & (result["Low"] > 0) & (result["Close"] > 0)]
        result = result[~result.index.duplicated(keep="last")].sort_index()
        if not result.empty:
            result["High"] = result[["Open", "High", "Close"]].max(axis=1)
            result["Low"] = result[["Open", "Low", "Close"]].min(axis=1)
        if len(result) < min_rows:
            raise ValueError(f"Only {len(result)} bars returned; minimum {min_rows} required")
        return result

    INVALID_SYMBOLS: set[str] = {
        "NIFTY", "BANKNIFTY", "SENSEX", "INDIAVIX", "CNX500", "CNXMIDCAP", 
        "CNXSMALLCAP", "RUDRAECO", "RAJESH", "KUBERJI", "ASMTEC", 
        "GUJGASLTD", "ANTHEM", "ACUTAAS"
    }


    @classmethod
    def _load_disk_cache_file(
        cls,
        target_path,
        cache_dict: dict[str, Any],
        timestamps: dict[str, float],
        label: str,
    ) -> bool:
        """Load a pickled OHLC cache from disk and seed per-symbol timestamps from file mtime."""
        import pickle
        if not target_path.exists():
            return False
        try:
            file_mtime = float(target_path.stat().st_mtime)
            with open(target_path, "rb") as f:
                data = pickle.load(f)
            if isinstance(data, dict) and data:
                cache_dict["ohlc_data"] = data
                cache_dict["ohlc_timestamp"] = file_mtime
                cache_dict["version"] = int(cache_dict.get("version", 0)) + 1
                for sym in data.keys():
                    timestamps.setdefault(sym, file_mtime)
                logger.info(f"Loaded {len(data)} cached {label} symbols from disk ({target_path.name}).")
                return True
        except Exception as exc:
            logger.warning(f"Could not load {label} disk cache: {exc}")
        return False

    @classmethod
    def load_disk_cache(cls) -> bool:
        """Load OHLC cache from disk if available."""
        return cls._load_disk_cache_file(
            settings.DISK_CACHE_PATH, cls._CACHE, cls._SYMBOL_TIMESTAMPS, "daily"
        )

    @classmethod
    def _save_pickle_atomic(cls, target_path, data: dict[str, pd.DataFrame], label: str) -> None:
        """Persist a pickle cache safely across concurrent threads on Windows."""
        import pickle
        tmp_path = target_path.with_name(
            f"{target_path.stem}.{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex[:6]}.tmp"
        )
        with cls._DISK_LOCK:
            try:
                target_path.parent.mkdir(parents=True, exist_ok=True)
                with open(tmp_path, "wb") as f:
                    pickle.dump(data, f, protocol=pickle.HIGHEST_PROTOCOL)
                os.replace(tmp_path, target_path)
                logger.debug(f"Saved {len(data)} symbols atomically to {label} ({target_path.name}).")
            except Exception as exc:
                logger.warning(f"Could not save {label}: {exc}")
            finally:
                try:
                    if tmp_path.exists():
                        tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass

    @classmethod
    def save_disk_cache(cls, data: dict[str, pd.DataFrame]) -> None:
        """Save memory cache to disk atomically for instant restart recovery."""
        cls._save_pickle_atomic(settings.DISK_CACHE_PATH, data, "disk cache")


    PERIOD_MIN_BARS: dict[str, int] = {
        "1mo": 20,
        "3mo": 60,
        "6mo": 120,
        "1y": 240,
        "2y": 480,
        "3y": 720,
        "5y": 1200,
        "10y": 2400,
        "max": 2400,
    }

    @classmethod
    def get_universe_ohlc(
        cls, symbols: list[str], period: str = "1y", force_refresh: bool = False
    ) -> dict[str, pd.DataFrame]:
        """Fetch or return fresh OHLC history for the requested universe and time period."""
        now = time.time()
        p_clean = period.lower().strip() or "1y"
        min_required_bars = cls.PERIOD_MIN_BARS.get(p_clean, 240)
        expected_date = cls._expected_latest_market_date()
        is_market_hours = cls._is_nse_market_hours()

        # Ensure disk cache is loaded if in-memory is empty
        if not cls._CACHE.get("ohlc_data"):
            cls.load_disk_cache()

        cached: dict[str, pd.DataFrame] = cls._CACHE.get("ohlc_data", {})

        # Identify symbols missing, short, or behind expected latest trading day
        target_symbols = symbols if symbols else list(cached.keys())
        stale_or_missing = [
            s for s in target_symbols
            if cls._symbol_needs_refresh(
                s,
                cached,
                cls._SYMBOL_TIMESTAMPS,
                cls._FAILED_TICKERS,
                now,
                min_required_bars,
                expected_date,
                is_market_hours,
                force_refresh,
                cls._SHORT_HISTORY_TIMESTAMPS.get((s, p_clean), 0.0),
            )
        ]

        if not stale_or_missing and cached:
            if symbols:
                return {s: cached[s] for s in symbols if s in cached}
            return cached

        if not stale_or_missing and not symbols:
            return cached

        # Serialize remote fetches across threads to avoid duplicate parallel downloads
        with cls._FETCH_LOCK:
            now = time.time()
            cached = cls._CACHE.get("ohlc_data", {})
            expected_date = cls._expected_latest_market_date()
            is_market_hours = cls._is_nse_market_hours()

            if force_refresh:
                for s in target_symbols:
                    cls._FAILED_TICKERS.pop(s, None)
                    cls._SHORT_HISTORY_TIMESTAMPS.pop((s, p_clean), None)

            valid_symbols = [
                s for s in target_symbols
                if cls._symbol_needs_refresh(
                    s,
                    cached,
                    cls._SYMBOL_TIMESTAMPS,
                    cls._FAILED_TICKERS,
                    now,
                    min_required_bars,
                    expected_date,
                    is_market_hours,
                    force_refresh,
                    cls._SHORT_HISTORY_TIMESTAMPS.get((s, p_clean), 0.0),
                )
            ]

            if not valid_symbols:
                if symbols:
                    return {s: cached[s] for s in symbols if s in cached}
                return cached

            ticker_map = {cls.normalize_ticker(s): s for s in valid_symbols}
            dl_period = (
                p_clean
                if p_clean in cls.PERIOD_MIN_BARS and cls.PERIOD_MIN_BARS[p_clean] >= 240
                else settings.DATA_PERIOD
            )
            effective_min_rows = min(settings.MIN_OHLC_ROWS, min_required_bars)
            req_timeout = min(int(settings.YFINANCE_TIMEOUT or 15), 20)

            logger.info(
                f"Fetching market data for {len(ticker_map)} tickers ({dl_period}, expected>={expected_date}) from Yahoo Finance..."
            )
            new_results: dict[str, pd.DataFrame] = {}
            try:
                raw_by_sym = cls._download_yf_batch(
                    ticker_map, dl_period, settings.DATA_INTERVAL, req_timeout, "daily"
                )
                for sym, df in raw_by_sym.items():
                    try:
                        norm_df = cls.normalize_ohlc(df, min_rows=effective_min_rows)
                        new_results[sym] = cls._merge_refreshed_ohlc(cached.get(sym), norm_df)
                    except Exception as exc:
                        logger.debug(f"Failed to normalize {sym}: {exc}")

                if "ohlc_data" not in cls._CACHE:
                    cls._CACHE["ohlc_data"] = {}
                done_ts = time.time()
                if new_results:
                    cls._CACHE["ohlc_data"].update(new_results)
                    cls._CACHE["ohlc_timestamp"] = done_ts
                    cls._CACHE["version"] = int(cls._CACHE.get("version", 0)) + 1
                    cls.save_disk_cache(cls._CACHE["ohlc_data"])
                for s in valid_symbols:
                    if s in new_results:
                        cls._FAILED_TICKERS.pop(s, None)
                        cls._SYMBOL_TIMESTAMPS[s] = done_ts
                        if len(new_results[s]) < min_required_bars:
                            cls._SHORT_HISTORY_TIMESTAMPS[(s, p_clean)] = done_ts
                        else:
                            cls._SHORT_HISTORY_TIMESTAMPS.pop((s, p_clean), None)
                    else:
                        cls._FAILED_TICKERS[s] = done_ts
                logger.info(
                    f"Market data cache updated with {len(new_results)} fresh symbols (total {len(cls._CACHE['ohlc_data'])})."
                )
            except Exception as exc:
                done_ts = time.time()
                for s in valid_symbols:
                    cls._FAILED_TICKERS[s] = done_ts
                logger.error(f"Failed to download OHLC data: {exc}")

        cached = cls._CACHE.get("ohlc_data", {})
        if symbols:
            return {s: cached[s] for s in symbols if s in cached}
        return cached

    @classmethod
    def load_intraday_disk_cache(cls) -> bool:
        """Load 30m intraday OHLC cache from disk if available."""
        return cls._load_disk_cache_file(
            settings.DISK_INTRADAY_30M_CACHE_PATH,
            cls._INTRADAY_CACHE,
            cls._INTRADAY_TIMESTAMPS,
            "30m intraday",
        )

    @classmethod
    def save_intraday_disk_cache(cls, data: dict[str, pd.DataFrame]) -> None:
        """Save 30m intraday cache to disk atomically."""
        cls._save_pickle_atomic(settings.DISK_INTRADAY_30M_CACHE_PATH, data, "intraday disk cache")

    @classmethod
    def get_intraday_30m_data(
        cls, symbols: list[str], period: str = "60d", force_refresh: bool = False
    ) -> dict[str, pd.DataFrame]:
        """Fetch or return fresh 30-minute OHLC candles starting cleanly at 09:15 AM IST."""
        now = time.time()
        p_clean = period.lower().strip() or "60d"
        expected_date = cls._expected_latest_market_date()
        is_market_hours = cls._is_nse_market_hours()

        if not cls._INTRADAY_CACHE.get("ohlc_data"):
            cls.load_intraday_disk_cache()

        cached: dict[str, pd.DataFrame] = cls._INTRADAY_CACHE.get("ohlc_data", {})
        target_symbols = symbols if symbols else list(cached.keys())

        missing_or_stale = [
            s for s in target_symbols
            if cls._symbol_needs_refresh(
                s,
                cached,
                cls._INTRADAY_TIMESTAMPS,
                cls._INTRADAY_FAILED_TICKERS,
                now,
                10,
                expected_date,
                is_market_hours,
                force_refresh,
            )
        ]

        if not missing_or_stale and cached:
            if symbols:
                return {s: cached[s] for s in symbols if s in cached}
            return cached

        if not missing_or_stale and not symbols:
            return cached

        with cls._INTRADAY_LOCK:
            now = time.time()
            cached = cls._INTRADAY_CACHE.get("ohlc_data", {})
            expected_date = cls._expected_latest_market_date()
            is_market_hours = cls._is_nse_market_hours()

            if force_refresh:
                for s in target_symbols:
                    cls._INTRADAY_FAILED_TICKERS.pop(s, None)

            valid_symbols = [
                s for s in target_symbols
                if cls._symbol_needs_refresh(
                    s,
                    cached,
                    cls._INTRADAY_TIMESTAMPS,
                    cls._INTRADAY_FAILED_TICKERS,
                    now,
                    10,
                    expected_date,
                    is_market_hours,
                    force_refresh,
                )
            ]

            if not valid_symbols:
                if symbols:
                    return {s: cached[s] for s in symbols if s in cached}
                return cached

            ticker_map = {cls.normalize_ticker(s): s for s in valid_symbols}
            req_timeout = min(int(settings.YFINANCE_TIMEOUT or 15), 20)

            logger.info(
                f"Fetching 30m intraday data for {len(ticker_map)} tickers ({p_clean}, expected>={expected_date}) from Yahoo Finance..."
            )
            try:
                raw_by_sym = cls._download_yf_batch(
                    ticker_map, p_clean, "15m", req_timeout, "30m intraday"
                )

                new_results: dict[str, pd.DataFrame] = {}
                for sym, raw_df in raw_by_sym.items():
                    try:
                        df = raw_df.copy()
                        if isinstance(df.columns, pd.MultiIndex):
                            df.columns = df.columns.get_level_values(0)

                        if df.empty or len(df) < 4:
                            continue

                        if df.index.tz is None:
                            df.index = df.index.tz_localize("UTC").tz_convert("Asia/Kolkata")
                        else:
                            df.index = df.index.tz_convert("Asia/Kolkata")

                        df30 = df.resample("30min", offset="15min").agg({
                            "Open": "first",
                            "High": "max",
                            "Low": "min",
                            "Close": "last",
                            "Volume": "sum",
                        }).dropna()

                        df30 = df30.dropna(subset=["Open", "High", "Low", "Close"])
                        if len(df30) >= 3:
                            new_results[sym] = df30
                    except Exception as exc:
                        logger.debug(f"Failed to process 30m intraday for {sym}: {exc}")
                        continue

                if "ohlc_data" not in cls._INTRADAY_CACHE:
                    cls._INTRADAY_CACHE["ohlc_data"] = {}
                done_ts = time.time()
                if new_results:
                    cls._INTRADAY_CACHE["ohlc_data"].update(new_results)
                    cls._INTRADAY_CACHE["ohlc_timestamp"] = done_ts
                    cls._INTRADAY_CACHE["version"] = int(cls._INTRADAY_CACHE.get("version", 0)) + 1
                    cls.save_intraday_disk_cache(cls._INTRADAY_CACHE["ohlc_data"])
                for s in valid_symbols:
                    if s in new_results:
                        cls._INTRADAY_FAILED_TICKERS.pop(s, None)
                        cls._INTRADAY_TIMESTAMPS[s] = done_ts
                    else:
                        cls._INTRADAY_FAILED_TICKERS[s] = done_ts
                logger.info(
                    f"Intraday 30m cache updated with {len(new_results)} fresh symbols (total {len(cls._INTRADAY_CACHE['ohlc_data'])})."
                )
            except Exception as exc:
                done_ts = time.time()
                for s in valid_symbols:
                    cls._INTRADAY_FAILED_TICKERS[s] = done_ts
                logger.error(f"Failed to download 30m intraday data: {exc}")

        cached = cls._INTRADAY_CACHE.get("ohlc_data", {})
        if symbols:
            return {s: cached[s] for s in symbols if s in cached}
        return cached



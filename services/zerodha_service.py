"""
Zerodha Kite Connect Service
Handles official real-time and historical OHLC data for MCX Commodities & NSE/BSE Equities.
"""
from __future__ import annotations

import os
import datetime
import threading
import time
from pathlib import Path
from typing import Any
from dotenv import load_dotenv
import pandas as pd
from kiteconnect import KiteConnect

from core.logging import logger

BASE_DIR = Path(__file__).resolve().parent.parent
ENV_PATH = BASE_DIR / ".env"
DEFAULT_KITE_KEY = "cngpaqcoo7jn60hw"
DEFAULT_KITE_SECRET = "ow4im30vh8j5hjy35hn0ppba2sztjcec"

if ENV_PATH.exists():
    load_dotenv(dotenv_path=ENV_PATH, override=True)
else:
    load_dotenv(override=True)


class ZerodhaKiteService:
    """Manages Zerodha Kite Connect session, instrument lookup, and historical candle data."""

    _instance: ZerodhaKiteService | None = None
    _instance_lock = threading.Lock()

    def __init__(self, api_key: str | None = None, api_secret: str | None = None):
        self._lock = threading.Lock()
        self._inst_dl_lock = threading.Lock()
        self._instruments_cache: dict[str, tuple[datetime.date, list[dict[str, Any]]]] = {}
        self._instruments_error_until: dict[str, float] = {}
        self._instruments_error_msg: dict[str, str] = {}
        self._profile_check_cache: tuple[float, bool, str | None, str | None, str | None] | None = None
        self._last_env_mtime: float | None = None
        self._auth_backoff_until: float = 0.0
        self._last_auth_error: str | None = None
        self.api_key = ""
        self.api_secret = ""
        self.access_token = ""
        self.kite = None
        self.refresh_credentials(api_key=api_key, api_secret=api_secret)

    def is_auth_backoff_active(self) -> bool:
        """Return True during temporary cooldown after an expired/invalid Kite token error."""
        return time.time() < self._auth_backoff_until

    def get_auth_error(self) -> str | None:
        return self._last_auth_error

    @staticmethod
    def _is_auth_exception(exc: Exception) -> bool:
        msg = str(exc).lower()
        return any(
            k in msg
            for k in (
                "incorrect",
                "api_key",
                "access_token",
                "token is invalid",
                "token expired",
                "unauthorized",
                "permission",
            )
        )

    def refresh_credentials(self, api_key: str | None = None, api_secret: str | None = None):
        """Reload credentials from .env (only when file mtime changed) or explicit parameters."""
        with self._lock:
            env_mtime = ENV_PATH.stat().st_mtime if ENV_PATH.exists() else None
            if self._last_env_mtime is None or env_mtime != self._last_env_mtime:
                if ENV_PATH.exists():
                    load_dotenv(dotenv_path=ENV_PATH, override=True)
                else:
                    load_dotenv(override=True)
                self._last_env_mtime = env_mtime

            new_key = api_key or os.getenv("KITE_API_KEY", "").strip() or DEFAULT_KITE_KEY
            new_secret = api_secret or os.getenv("KITE_API_SECRET", "").strip() or DEFAULT_KITE_SECRET
            new_token = os.getenv("KITE_ACCESS_TOKEN", "").strip()

            if new_key != self.api_key or new_token != self.access_token or self.kite is None:
                self.api_key = new_key
                self.api_secret = new_secret
                self.access_token = new_token
                self._profile_check_cache = None
                self._auth_backoff_until = 0.0
                self._last_auth_error = None
                if self.api_key:
                    kite_client = KiteConnect(api_key=self.api_key)
                    if self.access_token:
                        kite_client.set_access_token(self.access_token)
                    self.kite = kite_client
                else:
                    self.kite = None
            else:
                self.api_secret = new_secret

    def verify_session(self, ttl: float = 300.0) -> tuple[bool, str | None, str | None, str | None]:
        """Verify whether the current Kite access_token is actually valid (cached briefly)."""
        if not (self.access_token and self.kite):
            return False, None, None, "No access token configured"

        if self.is_auth_backoff_active():
            return False, None, None, self._last_auth_error or "Zerodha session token expired or invalid"

        now_ts = time.time()
        with self._lock:
            cached = self._profile_check_cache
            if cached and (now_ts - cached[0]) < ttl:
                return cached[1], cached[2], cached[3], cached[4]

        try:
            prof = self.kite.profile()
            user_name = prof.get("user_shortname") or prof.get("user_name")
            user_id = prof.get("user_id")
            result = (True, user_name, user_id, None)
            with self._lock:
                self._auth_backoff_until = 0.0
                self._last_auth_error = None
        except Exception as exc:
            err_msg = str(exc)
            result = (False, None, None, err_msg)
            if self._is_auth_exception(exc):
                with self._lock:
                    self._auth_backoff_until = now_ts + 21600.0
                    self._last_auth_error = err_msg

        with self._lock:
            self._profile_check_cache = (now_ts, *result)
        return result

    @classmethod
    def get_instance(cls) -> ZerodhaKiteService:
        with cls._instance_lock:
            if cls._instance is None:
                cls._instance = ZerodhaKiteService()
            else:
                cls._instance.refresh_credentials()
            return cls._instance

    def get_login_url(self) -> str:
        """Generate the Zerodha login URL to authenticate each morning."""
        self.refresh_credentials()
        if not self.kite:
            raise ValueError("KITE_API_KEY is not set.")
        return self.kite.login_url()

    def _upsert_env_vars(self, updates: dict[str, str]) -> None:
        """Persist updated key/value pairs safely to .env."""
        env_path = ENV_PATH if ENV_PATH.exists() else Path(".env")
        lines = env_path.read_text(encoding="utf-8").splitlines() if env_path.exists() else []
        keys = set(updates.keys())
        new_lines = [l for l in lines if not any(l.startswith(f"{k}=") for k in keys)]
        for k, v in updates.items():
            new_lines.append(f'{k}="{v}"')
        env_path.write_text("\n".join(new_lines) + "\n", encoding="utf-8")

    def save_credentials(self, api_key: str, api_secret: str) -> None:
        """Save user's Kite API key and secret from UI/mobile, persist to .env, and reset client."""
        clean_key = (api_key or "").strip()
        clean_secret = (api_secret or "").strip()
        if not clean_key or not clean_secret:
            raise ValueError("Both KITE_API_KEY and KITE_API_SECRET are required.")

        os.environ["KITE_API_KEY"] = clean_key
        os.environ["KITE_API_SECRET"] = clean_secret
        os.environ["KITE_ACCESS_TOKEN"] = ""
        self._upsert_env_vars({
            "KITE_API_KEY": clean_key,
            "KITE_API_SECRET": clean_secret,
            "KITE_ACCESS_TOKEN": "",
        })
        with self._lock:
            self.api_key = clean_key
            self.api_secret = clean_secret
            self.access_token = ""
            self.kite = KiteConnect(api_key=clean_key)
            self._instruments_cache.clear()
            self._instruments_error_until.clear()
            self._instruments_error_msg.clear()
            self._profile_check_cache = None
            self._auth_backoff_until = 0.0
            self._last_auth_error = None
            self._last_env_mtime = ENV_PATH.stat().st_mtime if ENV_PATH.exists() else None
        logger.info("Zerodha Kite API credentials saved to .env")

    def generate_session(self, request_token: str) -> str:
        """Exchange morning request_token for an access_token and persist to .env."""
        if not self.kite or not self.api_secret:
            raise ValueError("KITE_API_KEY and KITE_API_SECRET must be configured.")
        data = self.kite.generate_session(request_token, api_secret=self.api_secret)
        self.access_token = data["access_token"]
        self.kite.set_access_token(self.access_token)
        os.environ["KITE_ACCESS_TOKEN"] = self.access_token
        with self._lock:
            self._instruments_error_until.clear()
            self._instruments_error_msg.clear()
            self._profile_check_cache = None
            self._auth_backoff_until = 0.0
            self._last_auth_error = None
            self._last_env_mtime = None

        self._upsert_env_vars({"KITE_ACCESS_TOKEN": self.access_token})
        logger.info("Zerodha Kite session generated and saved to .env")
        return self.access_token

    def get_instruments(self, exchange: str = "MCX") -> list[dict[str, Any]]:
        """Fetch and cache instruments list for an exchange (thread-safe, daily TTL)."""
        today = datetime.date.today()
        with self._lock:
            cached = self._instruments_cache.get(exchange)
            if cached and cached[0] == today:
                return cached[1]
            if not self.kite:
                raise ValueError("KiteConnect is not initialized.")
            if not self.access_token or self.is_auth_backoff_active():
                raise RuntimeError(self._last_auth_error or "Zerodha session token expired or invalid")
            now_ts = time.time()
            if now_ts < self._instruments_error_until.get(exchange, 0.0):
                raise RuntimeError(self._instruments_error_msg.get(exchange, "Instrument fetch cooldown active"))

        with self._inst_dl_lock:
            with self._lock:
                cached = self._instruments_cache.get(exchange)
                if cached and cached[0] == today:
                    return cached[1]
            try:
                logger.info(f"Downloading {exchange} instruments from Zerodha...")
                instruments = self.kite.instruments(exchange)
                with self._lock:
                    self._instruments_cache[exchange] = (today, instruments)
                    self._instruments_error_until.pop(exchange, None)
                    self._instruments_error_msg.pop(exchange, None)
                return instruments
            except Exception as exc:
                with self._lock:
                    self._instruments_error_until[exchange] = time.time() + 15.0
                    self._instruments_error_msg[exchange] = str(exc)
                raise

    def get_active_future_candidates(self, name: str = "CRUDEOIL", exchange: str = "MCX") -> list[dict[str, Any]]:
        """Return active monthly future contracts sorted by nearest expiry first."""
        instruments = self.get_instruments(exchange)
        now = datetime.datetime.now().date()

        matches = []
        for inst in instruments:
            if inst.get("name") == name and inst.get("instrument_type") == "FUT":
                raw_expiry = inst.get("expiry")
                if not raw_expiry:
                    continue
                if isinstance(raw_expiry, datetime.datetime):
                    exp_date = raw_expiry.date()
                elif isinstance(raw_expiry, datetime.date):
                    exp_date = raw_expiry
                else:
                    try:
                        exp_date = pd.to_datetime(raw_expiry).date()
                    except Exception:
                        continue
                if exp_date >= now:
                    matches.append((exp_date, inst.get("tradingsymbol", ""), inst))

        if not matches:
            raise ValueError(f"No active future contracts found for {name} on {exchange}")

        matches.sort(key=lambda x: (x[0], x[1]))
        return [m[2] for m in matches]

    def find_active_future(self, name: str = "CRUDEOIL", exchange: str = "MCX") -> dict[str, Any]:
        """Find the nearest active monthly future contract (e.g. CRUDEOIL current month)."""
        active = self.get_active_future_candidates(name=name, exchange=exchange)[0]
        logger.info(f"Active {name} Future found: {active['tradingsymbol']} (Token: {active['instrument_token']}) Expiry: {active['expiry']}")
        return active

    def get_historical_candles(
        self,
        instrument_token: int,
        interval: str = "minute",
        days_back: int = 5,
    ) -> pd.DataFrame:
        """Fetch historical candle data from Zerodha Kite.
        Intervals: minute (1m), 5minute (5m), 15minute (15m), 30minute, 60minute, day
        """
        if not self.kite:
            raise ValueError("KiteConnect client is not initialized.")
        if self.is_auth_backoff_active():
            raise RuntimeError(self._last_auth_error or "Zerodha session token expired or invalid")

        to_date = datetime.datetime.now()
        from_date = to_date - datetime.timedelta(days=days_back)

        try:
            records = self.kite.historical_data(
                instrument_token=instrument_token,
                from_date=from_date,
                to_date=to_date,
                interval=interval,
                continuous=False,
                oi=False,
            )
        except Exception as exc:
            if self._is_auth_exception(exc):
                with self._lock:
                    self._auth_backoff_until = time.time() + 21600.0
                    self._last_auth_error = str(exc)
            raise

        if not records:
            return pd.DataFrame()

        df = pd.DataFrame(records)
        df["date"] = pd.to_datetime(df["date"])
        df.set_index("date", inplace=True)
        col_map = {"open": "Open", "high": "High", "low": "Low", "close": "Close", "volume": "Volume"}
        df.rename(columns=col_map, inplace=True)
        return df[["Open", "High", "Low", "Close", "Volume"]]

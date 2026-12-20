"""Application configuration and settings."""
from __future__ import annotations

from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Central application settings loaded from environment or defaults."""

    # Project paths
    BASE_DIR: Path = Path(__file__).resolve().parent.parent
    DATABASE_PATH: Path = BASE_DIR / "scanner.db"
    WATCHLIST_PATH: Path = BASE_DIR / "config" / "watchlist.txt"
    FNO_PATH: Path = BASE_DIR / "config" / "fno_watchlist.txt"
    FALLBACK_PATH: Path = BASE_DIR / "config" / "universe_fallback.json"
    CUSTOM_WATCHLISTS_PATH: Path = BASE_DIR / "config" / "custom_watchlists.json"
    USERS_SEED_PATH: Path = BASE_DIR / "config" / "users_seed.json"
    DISK_CACHE_PATH: Path = BASE_DIR / "config" / "ohlc_cache.pkl"
    DISK_INTRADAY_30M_CACHE_PATH: Path = BASE_DIR / "config" / "intraday_30m_cache.pkl"

    # OAuth / Google Authentication
    GOOGLE_CLIENT_ID: str = "1062149042763-0iqrhshqv5a5b125hkrh5h486n1aiob5.apps.googleusercontent.com"

    # Zerodha Kite Connect
    KITE_API_KEY: str = ""
    KITE_API_SECRET: str = ""
    KITE_ACCESS_TOKEN: str = ""

    # Market data settings
    DATA_PERIOD: str = "1y"
    DATA_INTERVAL: str = "1d"
    CACHE_TTL_SECONDS: float = 14400.0  # 4 hours in-memory & disk cache
    YFINANCE_TIMEOUT: int = 30
    MIN_OHLC_ROWS: int = 80

    # Indicator defaults
    RSI_LENGTH: int = 14
    RSI_MA_LENGTH: int = 14
    RSI_OVERBOUGHT: float = 70.0
    RSI_OVERSOLD: float = 30.0

    # RB Knoxville defaults
    KNOX_LOOKBACK: int = 200
    KNOX_MOM_PERIOD: int = 20
    KNOX_RSI_PERIOD: int = 14

    # Server settings
    SERVER_HOST: str = "0.0.0.0"
    SERVER_PORT: int = 8000
    PORT: int = 8000
    LOG_LEVEL: str = "INFO"

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")


settings = Settings()


def is_port_available(port: int) -> bool:
    """Return True if port can be bound cleanly on localhost and 0.0.0.0 (catches WinError 10013/10048)."""
    import socket
    for host in ("0.0.0.0", "127.0.0.1"):
        for reuse in (0, 1):
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            try:
                if reuse:
                    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                sock.bind((host, port))
            except OSError:
                return False
            finally:
                sock.close()
    return True


def resolve_local_port(preferred_port: int) -> int:
    """Return preferred_port if bindable, otherwise the first available fallback local port."""
    candidates = [preferred_port, *range(8001, 8021), 8080, 8500]
    seen: set[int] = set()
    for candidate in candidates:
        if candidate in seen or candidate <= 0:
            continue
        seen.add(candidate)
        if is_port_available(candidate):
            return candidate
    return preferred_port

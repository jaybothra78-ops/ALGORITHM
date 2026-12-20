"""Unit and API tests for MCX Knoxville chart data and equity OHLC sanitization."""
from __future__ import annotations

import math
from unittest.mock import patch

import numpy as np
import pandas as pd
from fastapi.testclient import TestClient

from main import app
from services.mcx_scanner import MCXKnoxvilleScanner


def test_mcx_chart_data_invariants_all_symbols_timeframes():
    """Every MCX symbol/timeframe returns sorted unique candles and strictly forward lines."""
    scanner = MCXKnoxvilleScanner.get_instance()
    overview = scanner.get_overview()
    for sym in ("CRUDEOIL", "GOLD", "SILVER"):
        assert list(overview["commodities"][sym]["timeframes"].keys()) == ["15m", "1h", "3h"]
        for tf in ("15m", "1h", "3h"):
            data = scanner.get_chart_data(sym, tf)
            candles = data["candles"]
            assert len(candles) >= 20

            times = [c["time"] for c in candles]
            assert times == sorted(times)
            assert len(times) == len(set(times))

            for c in candles:
                assert all(math.isfinite(c[k]) for k in ("open", "high", "low", "close"))
                assert c["low"] <= c["open"] <= c["high"]
                assert c["low"] <= c["close"] <= c["high"]

            candle_time_set = set(times)
            marker_times = [m["time"] for m in data["markers"]]
            assert marker_times == sorted(marker_times)
            assert len(marker_times) == len(set(marker_times))
            assert all(t in candle_time_set for t in marker_times)

            for line in data["lines"]:
                assert math.isfinite(line["price"])
                assert line["end_time"] > line["start_time"], f"Line {line['id']} must have end_time > start_time"


def test_mcx_last_candle_signal_extends_ray_forward():
    """A signal on the final candle must still produce end_time > start_time for LightweightCharts."""
    scanner = MCXKnoxvilleScanner.get_instance()
    df = scanner._generate_calibrated_candles("CRUDEOIL", "15m")
    clean_df = scanner._sanitize_ohlc_df(df)

    fake_signals = pd.DataFrame(
        {
            "rsi": np.full(len(clean_df), 50.0),
            "momentum": np.zeros(len(clean_df)),
            "buy_signal": np.zeros(len(clean_df), dtype=bool),
            "sell_signal": np.zeros(len(clean_df), dtype=bool),
        },
        index=clean_df.index,
    )
    fake_signals.iloc[-1, fake_signals.columns.get_loc("sell_signal")] = True

    with patch.object(scanner, "fetch_data", return_value=clean_df), \
         patch("services.mcx_scanner.rb_knox_divergence", return_value=fake_signals):
        data = scanner.get_chart_data("CRUDEOIL", "15m")

    assert len(data["lines"]) == 1
    line = data["lines"][0]
    assert line["is_active"] is True
    assert line["end_time"] > line["start_time"]


def test_mcx_sanitize_ohlc_handles_nans_duplicates_and_multiindex():
    """Sanitizer drops NaNs/Infs, deduplicates timestamps, flattens MultiIndex, and sorts ascending."""
    idx = pd.to_datetime(
        [
            "2026-11-28 10:15:00+05:30",
            "2026-11-28 10:00:00+05:30",
            "2026-11-28 10:15:00+05:30",
            "2026-11-28 10:30:00+05:30",
        ]
    )
    cols = pd.MultiIndex.from_tuples(
        [("Open", "CL=F"), ("High", "CL=F"), ("Low", "CL=F"), ("Close", "CL=F")]
    )
    dirty = pd.DataFrame(
        [
            [7900.0, 7920.0, 7890.0, 7910.0],
            [7880.0, 7910.0, 7870.0, 7895.0],
            [7905.0, 7930.0, 7895.0, 7925.0],
            [7925.0, np.nan, 7915.0, 7930.0],
        ],
        index=idx,
        columns=cols,
    )

    cleaned = MCXKnoxvilleScanner._sanitize_ohlc_df(dirty)
    assert len(cleaned) == 2
    assert list(cleaned.columns) == ["Open", "High", "Low", "Close"]
    assert cleaned.index.is_monotonic_increasing
    assert cleaned["Close"].iloc[-1] == 7925.0


def test_mcx_chart_api_endpoint():
    """GET /api/mcx/chart returns 200 for 15m/1h/3h and 400 for removed/invalid timeframes."""
    with TestClient(app) as client:
        for tf in ("15m", "1h", "3h"):
            res = client.get(f"/api/mcx/chart?symbol=CRUDEOIL&timeframe={tf}&force=true")
            assert res.status_code == 200
            payload = res.json()
            assert payload["symbol"] == "CRUDEOIL"
            assert payload["timeframe"] == tf
            assert payload["tv_widget_symbol"] == "TVC:USOIL"
            assert payload["source"] in ("zerodha", "upstox", "groww", "calibrated")
            assert "zerodha_authenticated" in payload
            assert "fetched_at" in payload
            assert len(payload["candles"]) >= 20
            assert all(l["end_time"] > l["start_time"] for l in payload["lines"])

        bad_sym = client.get("/api/mcx/chart?symbol=COPPER&timeframe=15m")
        assert bad_sym.status_code == 400

        for removed_or_invalid_tf in ("1m", "5m", "30m"):
            bad_tf = client.get(f"/api/mcx/chart?symbol=GOLD&timeframe={removed_or_invalid_tf}")
            assert bad_tf.status_code == 400


def test_mcx_zerodha_source_not_rescaled():
    """When Zerodha returns MCX INR candles, _fetch_data_with_source preserves exact INR prices and reports zerodha."""
    scanner = MCXKnoxvilleScanner.get_instance()
    scanner.clear_candle_cache()

    dates = pd.date_range("2026-11-28 09:00:00+05:30", periods=40, freq="15min")
    kite_df = pd.DataFrame(
        {
            "Open": np.linspace(6100.0, 6150.0, 40),
            "High": np.linspace(6110.0, 6160.0, 40),
            "Low": np.linspace(6090.0, 6140.0, 40),
            "Close": np.linspace(6105.0, 6155.0, 40),
            "Volume": np.full(40, 1000),
        },
        index=dates,
    )

    class _FakeKiteService:
        def find_active_future(self, name="CRUDEOIL", exchange="MCX"):
            return {"instrument_token": 123456}

        def get_historical_candles(self, instrument_token, interval="minute", days_back=4):
            return kite_df

    with patch.dict("os.environ", {"KITE_API_KEY": "k", "KITE_ACCESS_TOKEN": "t"}), \
         patch("services.zerodha_service.ZerodhaKiteService.get_instance", return_value=_FakeKiteService()):
        df, src = scanner._fetch_data_with_source("CRUDEOIL", "15m", force=True)

    assert src == "zerodha"
    assert len(df) == 40
    assert math.isclose(float(df["Close"].iloc[-1]), 6155.0, rel_tol=1e-6)
    scanner.clear_candle_cache()


def test_equity_ohlc_endpoint_deduplicates_dates():
    """GET /market/ohlc/{symbol} deduplicates timestamps and omits NaN rows."""
    idx = pd.to_datetime(["2026-11-26", "2026-11-25", "2026-11-26", "2026-11-27"])
    mock_df = pd.DataFrame(
        {
            "Open": [100.0, 98.0, 101.0, 102.0],
            "High": [105.0, 100.0, 106.0, np.nan],
            "Low": [99.0, 97.0, 100.0, 101.0],
            "Close": [103.0, 99.0, 104.0, 103.0],
        },
        index=idx,
    )
    with patch("services.market_data.MarketDataProvider.get_universe_ohlc", return_value={"INFY": mock_df}):
        with TestClient(app) as client:
            res = client.get("/market/ohlc/INFY?period=1y")
            assert res.status_code == 200
            candles = res.json()
            assert [c["time"] for c in candles] == ["2026-11-25", "2026-11-26"]


def test_resolve_local_port_skips_blocked_ports():
    """resolve_local_port skips ports raising WinError 10013/10048 and picks the first bindable port."""
    from core.config import resolve_local_port

    with patch("core.config.is_port_available", side_effect=lambda p: p >= 8002):
        assert resolve_local_port(8000) == 8002

    with patch("core.config.is_port_available", return_value=True):
        assert resolve_local_port(8000) == 8000


def test_zerodha_login_url_reports_expired_token():
    from services.zerodha_service import ZerodhaKiteService

    service = ZerodhaKiteService.get_instance()
    with (
        patch.object(service, "access_token", "stale_expired_token"),
        patch.object(
            service,
            "verify_session",
            return_value=(False, None, None, "Incorrect `api_key` or `access_token`."),
        ),
    ):
        with TestClient(app) as client:
            res = client.get("/api/mcx/zerodha/login-url")

    assert res.status_code == 200
    body = res.json()
    assert body["authenticated"] is False
    assert body["token_expired"] is True
    assert "Incorrect" in (body.get("auth_error") or "")


def test_market_data_detects_stale_cached_date():
    """Stale cached bars behind expected trading date trigger refresh once cooldown elapses."""
    import datetime
    import time
    from services.market_data import MarketDataProvider

    stale_dates = pd.date_range("2026-01-01", periods=250, freq="B")
    # Ends on 2026-12-16 -> check against expected 2026-12-18 with old fetch timestamp
    df = pd.DataFrame(
        {
            "Open": np.full(len(stale_dates), 100.0),
            "High": np.full(len(stale_dates), 105.0),
            "Low": np.full(len(stale_dates), 95.0),
            "Close": np.full(len(stale_dates), 102.0),
        },
        index=stale_dates,
    )
    last_bar_date = MarketDataProvider._last_bar_date_ist(df)
    assert last_bar_date is not None

    now = time.time()
    cached = {"RELIANCE": df}
    old_ts = {"RELIANCE": now - 7200.0}
    fresh_ts = {"RELIANCE": now - 60.0}

    assert MarketDataProvider._symbol_needs_refresh(
        "RELIANCE",
        cached,
        old_ts,
        {},
        now,
        240,
        last_bar_date + datetime.timedelta(days=2),
        is_market_hours=False,
        force_refresh=False,
    ) is True

    # Up-to-date bar date outside market hours should NOT trigger redundant refetch
    assert MarketDataProvider._symbol_needs_refresh(
        "RELIANCE",
        cached,
        old_ts,
        {},
        now,
        240,
        last_bar_date,
        is_market_hours=False,
        force_refresh=False,
    ) is False

    # Recently checked symbol should respect cooldown even if bar date is behind (e.g. holiday)
    assert MarketDataProvider._symbol_needs_refresh(
        "RELIANCE",
        cached,
        fresh_ts,
        {},
        now,
        240,
        last_bar_date + datetime.timedelta(days=2),
        is_market_hours=False,
        force_refresh=False,
    ) is False


def test_scanner_run_daily_scan_clears_lookback_cache_and_forces_refresh():
    """run_daily_scan forces fresh market data fetch and clears _LOOKBACK_CACHE."""
    from services.scanner import ScannerEngine

    ScannerEngine._LOOKBACK_CACHE["stale_key"] = ("old", 0.0, 0, None)
    with patch("services.scanner.load_universe", return_value={"INFY": {"Nifty50"}}), \
         patch("services.market_data.MarketDataProvider.get_universe_ohlc", return_value={}) as mock_get:
        ScannerEngine.run_daily_scan(strategy_name="RSI", force_refresh=True)

    mock_get.assert_called_once_with(["INFY"], force_refresh=True)
    assert "stale_key" not in ScannerEngine._LOOKBACK_CACHE


def test_normalize_ohlc_handles_tz_aware_yfinance_index():
    """normalize_ohlc must not wipe values to NaN when yfinance returns tz-aware IST dates."""
    from services.market_data import MarketDataProvider

    idx = pd.date_range("2026-01-01", periods=100, freq="B", tz="Asia/Kolkata")
    df = pd.DataFrame(
        {
            "Open": np.linspace(1300.0, 1400.0, 100),
            "High": np.linspace(1310.0, 1410.0, 100),
            "Low": np.linspace(1290.0, 1390.0, 100),
            "Close": np.linspace(1305.0, 1405.0, 100),
            "Volume": np.full(100, 100000),
        },
        index=idx,
    )

    norm = MarketDataProvider.normalize_ohlc(df, min_rows=80)
    assert len(norm) == 100
    assert norm.index.tz is None
    assert float(norm["Close"].iloc[-1]) == 1405.0


def test_mcx_3h_resampling_from_hourly_zerodha_bars():
    """3h MCX candles fetch 60minute Kite bars and aggregate OHLC in 3-hour IST buckets."""
    scanner = MCXKnoxvilleScanner.get_instance()
    scanner.clear_candle_cache()

    dates = pd.date_range("2026-11-10 09:00:00+05:30", periods=90, freq="1h")
    opens = np.arange(6100.0, 6190.0, 1.0)
    highs = opens + 12.0
    lows = opens - 8.0
    closes = opens + 3.0
    # Make bar index 1 dominate High and bar index 0 dominate Low in first 3h bucket [09:00..11:59]
    highs[1] = 6250.0
    lows[0] = 6020.0
    kite_df = pd.DataFrame(
        {
            "Open": opens,
            "High": highs,
            "Low": lows,
            "Close": closes,
            "Volume": np.full(90, 500),
        },
        index=dates,
    )

    seen_calls: list[dict[str, object]] = []

    class _FakeKiteService:
        def get_active_future_candidates(self, name="CRUDEOIL", exchange="MCX"):
            return [{"instrument_token": 123456}]

        def get_historical_candles(self, instrument_token, interval="60minute", days_back=60):
            seen_calls.append({"interval": interval, "days_back": days_back})
            return kite_df

    with patch.dict("os.environ", {"KITE_API_KEY": "k", "KITE_ACCESS_TOKEN": "t"}), \
         patch("services.zerodha_service.ZerodhaKiteService.get_instance", return_value=_FakeKiteService()):
        df, src = scanner._fetch_data_with_source("CRUDEOIL", "3h", force=True)

    assert src == "zerodha"
    assert seen_calls and seen_calls[0]["interval"] == "60minute"
    assert len(df) == 30
    assert math.isclose(float(df["Open"].iloc[0]), 6100.0, rel_tol=1e-6)
    assert math.isclose(float(df["High"].iloc[0]), 6250.0, rel_tol=1e-6)
    assert math.isclose(float(df["Low"].iloc[0]), 6020.0, rel_tol=1e-6)
    assert math.isclose(float(df["Close"].iloc[0]), float(closes[2]), rel_tol=1e-6)
    scanner.clear_candle_cache()


def test_mcx_upstox_3h_resamples_real_mcx_hourly():
    """Upstox public feed for 3h fetches 1h MCX bars and resamples to 3h IST bars."""
    scanner = MCXKnoxvilleScanner.get_instance()
    scanner.clear_candle_cache()

    dates = pd.date_range("2026-11-10 09:00:00+05:30", periods=90, freq="1h")
    up_df = pd.DataFrame(
        {
            "Open": np.linspace(7200.0, 7300.0, 90),
            "High": np.linspace(7210.0, 7310.0, 90),
            "Low": np.linspace(7190.0, 7290.0, 90),
            "Close": np.linspace(7205.0, 7305.0, 90),
            "Volume": np.full(90, 500.0),
        },
        index=dates,
    )

    with patch.dict("os.environ", {"KITE_API_KEY": "", "KITE_ACCESS_TOKEN": ""}), \
         patch("services.upstox_feed.UpstoxPublicFeed.fetch_candles", return_value=up_df):
        df, src = scanner._fetch_data_with_source("CRUDEOIL", "3h", force=True)

    assert src == "upstox"
    assert len(df) == 30
    assert math.isclose(float(df["Close"].iloc[-1]), 7305.0, rel_tol=1e-6)
    scanner.clear_candle_cache()


def test_mcx_knox_settings_defaults_and_api():
    """MCX defaults to RB Knox div (Bars Back=200, RSI=14, Momentum=20) with >=300 fallback bars."""
    scanner = MCXKnoxvilleScanner.get_instance()
    scanner.update_knox_settings(bars_back=200, rsi_period=14, momentum_period=20)
    try:
        assert scanner.get_knox_settings() == {
            "bars_back": 200,
            "rsi_period": 14,
            "momentum_period": 20,
        }

        calibrated = scanner._generate_calibrated_candles("CRUDEOIL", "15m")
        assert len(calibrated) >= 300

        with TestClient(app) as client:
            cfg_res = client.get("/api/mcx/settings")
            assert cfg_res.status_code == 200
            assert cfg_res.json() == {"bars_back": 200, "rsi_period": 14, "momentum_period": 20}

            ov_res = client.get("/api/mcx/overview")
            assert ov_res.status_code == 200
            assert ov_res.json()["knox_settings"] == {"bars_back": 200, "rsi_period": 14, "momentum_period": 20}

            chart_res = client.get("/api/mcx/chart?symbol=CRUDEOIL&timeframe=15m")
            assert chart_res.status_code == 200
            assert chart_res.json()["knox_settings"] == {"bars_back": 200, "rsi_period": 14, "momentum_period": 20}

            upd_res = client.post(
                "/api/mcx/settings",
                json={"bars_back": 150, "rsi_period": 10, "momentum_period": 18},
            )
            assert upd_res.status_code == 200
            assert upd_res.json()["knox_settings"] == {
                "bars_back": 150,
                "rsi_period": 10,
                "momentum_period": 18,
            }
    finally:
        scanner.update_knox_settings(bars_back=200, rsi_period=14, momentum_period=20)


def test_mcx_cache_and_zerodha_auth_backoff():
    """Verify MCX eval deduplication and Zerodha auth-error cooldown prevent redundant retries."""
    from services.zerodha_service import ZerodhaKiteService

    svc = ZerodhaKiteService(api_key="test_key", api_secret="test_secret")
    svc.access_token = "expired_token"
    kite_calls = {"hist": 0}

    class _BadTokenKite:
        def historical_data(self, **kwargs):
            kite_calls["hist"] += 1
            raise RuntimeError("Incorrect `api_key` or `access_token`.")

    svc.kite = _BadTokenKite()
    svc._auth_backoff_until = 0.0

    try:
        svc.get_historical_candles(12345, interval="15minute", days_back=5)
        assert False, "Expected auth error"
    except RuntimeError:
        pass

    assert svc.is_auth_backoff_active() is True
    assert kite_calls["hist"] == 1

    # Subsequent calls while backoff is active short-circuit without calling Kite HTTP again
    try:
        svc.get_historical_candles(12345, interval="15minute", days_back=5)
        assert False, "Expected cached auth backoff RuntimeError"
    except RuntimeError:
        pass
    assert kite_calls["hist"] == 1

    # _evaluate_symbol_tf_df skips recomputing rb_knox_divergence on unchanged candles/settings
    scanner = MCXKnoxvilleScanner.get_instance()
    scanner.clear_candle_cache()
    df = scanner._generate_calibrated_candles("CRUDEOIL", "15m")
    cfg = {"bars_back": 200, "rsi_period": 14, "momentum_period": 20}
    with patch("services.mcx_scanner.rb_knox_divergence", wraps=__import__("services.indicators", fromlist=["rb_knox_divergence"]).rb_knox_divergence) as spy_knox:
        scanner._evaluate_symbol_tf_df("CRUDEOIL", "15m", df, cfg)
        scanner._evaluate_symbol_tf_df("CRUDEOIL", "15m", df, cfg)
        assert spy_knox.call_count == 1
        scanner._evaluate_symbol_tf_df("CRUDEOIL", "15m", df, {"bars_back": 150, "rsi_period": 14, "momentum_period": 20})
        assert spy_knox.call_count == 2
    scanner.clear_candle_cache()


def test_mcx_chart_hydrates_overview_and_ist_timestamps():
    """get_chart_data and get_overview immediately sync IST candle_time, RSI, Momentum, and active rays."""
    scanner = MCXKnoxvilleScanner.get_instance()
    scanner.clear_candle_cache()
    scanner.update_knox_settings(bars_back=200, rsi_period=14, momentum_period=20)

    df = scanner._generate_calibrated_candles("GOLD", "1h")
    clean_df = scanner._sanitize_ohlc_df(df)

    # Reset GOLD 1h live slot to simulate cold state before chart/overview hydration
    scanner._live_state["GOLD"]["timeframes"]["1h"].update({
        "status": "SCANNING",
        "signal": "NEUTRAL",
        "rsi": 50.0,
        "momentum": 0.0,
        "candle_time": None,
        "active_lines_count": 0,
    })

    with patch.object(scanner, "fetch_data", return_value=clean_df):
        chart_payload = scanner.get_chart_data("GOLD", "1h")

    assert chart_payload["candle_time"].endswith("IST")
    assert "latest_rsi" in chart_payload and "latest_momentum" in chart_payload
    ov_tf = scanner.get_overview()["commodities"]["GOLD"]["timeframes"]["1h"]
    assert ov_tf["status"] == "OK"
    assert ov_tf["candle_time"] == chart_payload["candle_time"]
    assert ov_tf["rsi"] == chart_payload["latest_rsi"]
    assert ov_tf["momentum"] == chart_payload["latest_momentum"]
    assert ov_tf["active_lines_count"] == chart_payload["active_lines_count"]
    scanner.clear_candle_cache()


def test_mcx_overview_hydrates_cached_timeframes():
    """get_overview hydrates unevaluated matrix slots immediately from _candle_cache."""
    import time as _time

    scanner = MCXKnoxvilleScanner.get_instance()
    scanner.clear_candle_cache()
    df = scanner._sanitize_ohlc_df(scanner._generate_calibrated_candles("SILVER", "3h"))
    with scanner._cache_lock:
        scanner._candle_cache["SILVER_3h"] = (_time.time(), df, "calibrated")
        scanner._last_source_by_key["SILVER_3h"] = "calibrated"
    scanner._live_state["SILVER"]["timeframes"]["3h"].update({
        "status": "SCANNING",
        "candle_time": None,
        "rsi": 50.0,
        "momentum": 0.0,
    })

    ov = scanner.get_overview()
    tf_st = ov["commodities"]["SILVER"]["timeframes"]["3h"]
    assert tf_st["status"] == "OK"
    assert tf_st["candle_time"] and tf_st["candle_time"].endswith("IST")
    scanner.clear_candle_cache()


def test_mcx_includes_nifty50_and_banknifty_endpoints():
    """Overview, aliases, and /chart support NIFTY50 & BANKNIFTY without USD rescaling."""
    scanner = MCXKnoxvilleScanner.get_instance()
    scanner.clear_candle_cache()

    dates = pd.date_range("2026-12-01 09:15:00+05:30", periods=45, freq="15min")
    idx_df = pd.DataFrame(
        {
            "Open": np.linspace(25800.0, 25920.0, 45),
            "High": np.linspace(25820.0, 25950.0, 45),
            "Low": np.linspace(25780.0, 25900.0, 45),
            "Close": np.linspace(25810.0, 25930.0, 45),
        },
        index=dates,
    )

    class _FakeIdxTicker:
        def __init__(self, symbol):
            self.symbol = symbol

        def history(self, **kwargs):
            return idx_df

    with patch.dict("os.environ", {"KITE_API_KEY": "", "KITE_ACCESS_TOKEN": ""}), \
         patch.object(scanner, "_fetch_groww_index_candles", return_value=None), \
         patch("services.upstox_feed.UpstoxPublicFeed.fetch_candles", return_value=idx_df):
        df_fetched, src = scanner._fetch_data_with_source("NIFTY50", "15m", force=True)

    assert src == "upstox"
    assert len(df_fetched) == 45
    assert math.isclose(float(df_fetched["Close"].iloc[-1]), 25930.0, rel_tol=1e-6)

    with TestClient(app) as client:
        ov = client.get("/api/mcx/overview").json()
        for sym in ("CRUDEOIL", "GOLD", "SILVER", "NIFTY50", "BANKNIFTY"):
            assert sym in ov["commodities"]

        r_nifty = client.get("/api/mcx/chart?symbol=NIFTY50&timeframe=15m")
        assert r_nifty.status_code == 200
        assert r_nifty.json()["tv_symbol"] == "NSE:NIFTY"
        assert r_nifty.json()["exchange"] == "NSE"

        r_alias = client.get("/api/mcx/chart?symbol=NIFTY&timeframe=1h")
        assert r_alias.status_code == 200
        assert r_alias.json()["symbol"] == "NIFTY50"

        r_bnk = client.get("/api/mcx/chart?symbol=BANKNIFTY&timeframe=3h")
        assert r_bnk.status_code == 200
        assert r_bnk.json()["tv_symbol"] == "NSE:BANKNIFTY"
        assert r_bnk.json()["exchange"] == "NSE"

    scanner.clear_candle_cache()


def test_mcx_clean_red_diagonal_lines_and_declustering():
    """Chart overlays emit zero label markers, solid red color (#ef4444), diagonal start/end prices, and decluster consecutive bars."""
    scanner = MCXKnoxvilleScanner.get_instance()
    df = scanner._sanitize_ohlc_df(scanner._generate_calibrated_candles("CRUDEOIL", "15m"))

    fake_signals = pd.DataFrame(
        {
            "rsi": np.full(len(df), 50.0),
            "momentum": np.zeros(len(df)),
            "buy_signal": np.zeros(len(df), dtype=bool),
            "sell_signal": np.zeros(len(df), dtype=bool),
        },
        index=df.index,
    )
    # Mark earlier overbought/oversold anchors plus 3 adjacent sell signals + 2 adjacent buy signals
    n = len(df)
    fake_signals.iloc[n - 25, fake_signals.columns.get_loc("rsi")] = 76.0
    fake_signals.iloc[n - 25, fake_signals.columns.get_loc("momentum")] = 25.0
    fake_signals.iloc[n - 18 : n - 15, fake_signals.columns.get_loc("sell_signal")] = True
    fake_signals.iloc[n - 18 : n - 15, fake_signals.columns.get_loc("momentum")] = 8.0

    fake_signals.iloc[n - 30, fake_signals.columns.get_loc("rsi")] = 24.0
    fake_signals.iloc[n - 30, fake_signals.columns.get_loc("momentum")] = -22.0
    fake_signals.iloc[n - 6 : n - 4, fake_signals.columns.get_loc("buy_signal")] = True
    fake_signals.iloc[n - 6 : n - 4, fake_signals.columns.get_loc("momentum")] = -5.0

    candles, markers, lines, active_count = scanner._build_chart_overlays(df, fake_signals, "15m", look_back=200)
    assert len(candles) == n
    assert markers == []
    # Two separate adjacent clusters collapse to 1 line per cluster
    assert len(lines) == 2
    assert active_count == 0
    for line in lines:
        assert line["color"] == "#ef4444"
        assert line["end_time"] > line["start_time"]
        assert math.isfinite(line["start_price"])
        assert math.isfinite(line["end_price"])
        assert math.isfinite(line["price"])


def test_zerodha_credentials_endpoint_masks_and_updates_login_url():
    """POST /api/mcx/zerodha/credentials saves API key/secret via service and login-url exposes masked key."""
    from services.zerodha_service import ZerodhaKiteService

    svc = ZerodhaKiteService.get_instance()
    orig_key, orig_secret, orig_token = svc.api_key, svc.api_secret, svc.access_token

    with patch.object(svc, "_upsert_env_vars") as mock_upsert, \
         patch.dict("os.environ", {}, clear=False):
        with TestClient(app) as client:
            res = client.post(
                "/api/mcx/zerodha/credentials",
                json={"api_key": "abcd1234wxyz", "api_secret": "secret_5678_val"},
            )
            assert res.status_code == 200
            payload = res.json()
            assert payload["status"] == "success"
            assert payload["configured"] is True
            assert payload["api_key_masked"] == "abcd••••wxyz"
            assert "abcd1234wxyz" in payload["login_url"]
            assert mock_upsert.called

            st = client.get("/api/mcx/zerodha/login-url")
            assert st.status_code == 200
            assert st.json()["api_key_masked"] == "abcd••••wxyz"
            assert st.json()["has_secret"] is True

    # Restore original in-memory credentials after test
    svc.api_key = orig_key
    svc.api_secret = orig_secret
    svc.access_token = orig_token
    svc.refresh_credentials()


def test_upstox_live_quote_and_future_to_date():
    """UpstoxPublicFeed computes change against prior daily close and queries future to_date."""
    import datetime
    from unittest.mock import MagicMock
    from services.upstox_feed import UpstoxPublicFeed

    feed = UpstoxPublicFeed()
    requested_urls: list[str] = []

    def _fake_get(url, timeout=8):
        requested_urls.append(url)
        resp = MagicMock()
        resp.status_code = 200
        if "/days/1/" in url:
            resp.json.return_value = {
                "data": {
                    "candles": [
                        ["2026-12-17T00:00:00+05:30", 7280.0, 7570.0, 7280.0, 7505.0, 12363, 6472],
                        ["2026-12-16T00:00:00+05:30", 7055.0, 7265.0, 7012.0, 7245.0, 32452, 12557],
                    ]
                }
            }
        elif "/intraday/" in url and "/minutes/1" in url:
            resp.json.return_value = {
                "data": {
                    "candles": [
                        ["2026-12-18T21:56:00+05:30", 7524.0, 7534.0, 7524.0, 7534.0, 16, 5907],
                        ["2026-12-18T09:00:00+05:30", 7485.0, 7500.0, 7480.0, 7490.0, 22, 5800],
                    ]
                }
            }
        else:
            resp.json.return_value = {"data": {"candles": []}}
        return resp

    with patch.object(feed, "get_candidate_instrument_keys", return_value=["MCX_FO|576264"]), \
         patch.object(feed._session, "get", side_effect=_fake_get):
        q = feed.fetch_live_quote("CRUDEOIL")

    assert q is not None
    assert q["ltp"] == 7534.0
    assert q["open"] == 7485.0
    assert q["high"] == 7534.0
    assert q["low"] == 7480.0
    assert q["volume"] == 38
    assert math.isclose(q["change_pts"], 29.0, rel_tol=1e-6)
    expected_to_date = (datetime.date.today() + datetime.timedelta(days=2)).isoformat()
    assert any(expected_to_date in u for u in requested_urls)


def test_fetch_live_quotes_refreshes_existing_mcx_from_upstox():
    """fetch_live_quotes continuously refreshes cached MCX symbols via Upstox even when TV returns 403."""
    from unittest.mock import MagicMock
    from services.upstox_feed import UpstoxPublicFeed

    scanner = MCXKnoxvilleScanner.get_instance()
    orig_cache = dict(scanner._quotes_cache)
    try:
        # Simulate non-fallback cached startup quote that must still refresh cleanly
        scanner._quotes_cache["CRUDEOIL"] = {
            "ltp": 7239.0,
            "change_pct": 0.0,
            "change_pts": 0.0,
            "high": 7250.0,
            "low": 7200.0,
            "open": 7210.0,
            "volume": 100,
            "timestamp": 1.0,
            "is_static_fallback": False,
        }

        def _fake_post(url, **kwargs):
            r = MagicMock()
            r.status_code = 403
            return r

        def _fake_get(url, **kwargs):
            r = MagicMock()
            r.status_code = 404
            return r

        def _fake_upstox_quote(sym_k):
            prices = {"CRUDEOIL": 7534.0, "GOLD": 125405.0, "SILVER": 150445.0, "NIFTY50": 25728.55, "BANKNIFTY": 63909.6}
            val = prices[sym_k]
            return {
                "ltp": val,
                "open": val - 10.0,
                "high": val + 10.0,
                "low": val - 15.0,
                "volume": 500,
                "change_pts": 12.0,
                "change_pct": 0.15,
                "timestamp": 9999999999.0,
                "is_static_fallback": False,
            }

        with patch.object(scanner._session, "post", side_effect=_fake_post), \
             patch.object(scanner._session, "get", side_effect=_fake_get), \
             patch.object(UpstoxPublicFeed, "fetch_live_quote", side_effect=_fake_upstox_quote):
            quotes = scanner.fetch_live_quotes(force=True)

        assert quotes["CRUDEOIL"]["ltp"] == 7534.0
        assert quotes["GOLD"]["ltp"] == 125405.0
        assert quotes["SILVER"]["ltp"] == 150445.0
    finally:
        scanner._quotes_cache = orig_cache


def test_mcx_closed_bar_not_corrupted_by_newer_quote():
    """Closed historical candles must never be overwritten by a newer session's live quote."""
    idx = pd.to_datetime(["2026-12-17T23:30:00+05:30", "2026-12-17T23:45:00+05:30"], utc=True)
    df = pd.DataFrame(
        {
            "Open": [126950.0, 127086.0],
            "High": [127162.0, 127164.0],
            "Low": [126939.0, 127060.0],
            "Close": [127100.0, 127126.0],
        },
        index=idx,
    )

    # Later session quote must NOT turn the Dec 17 closed 23:45 bar into a synthetic 1,364pt drop
    later_now = pd.Timestamp("2026-12-19T00:15:00+05:30").tz_convert("UTC")
    applied_stale = MCXKnoxvilleScanner._apply_live_quote_to_last_bar(
        df,
        "15m",
        {"ltp": 125800.0, "timestamp": later_now.timestamp(), "is_static_fallback": False},
        source="upstox",
        now_utc=later_now,
    )
    assert applied_stale is False
    assert df.iloc[-1]["Close"] == 127126.0
    assert df.iloc[-1]["Low"] == 127060.0

    # Active in-progress bar inside the 15m window SHOULD align smoothly
    active_now = pd.Timestamp("2026-12-17T23:52:00+05:30").tz_convert("UTC")
    applied_live = MCXKnoxvilleScanner._apply_live_quote_to_last_bar(
        df,
        "15m",
        {"ltp": 127210.0, "timestamp": active_now.timestamp(), "is_static_fallback": False},
        source="upstox",
        now_utc=active_now,
    )
    assert applied_live is True
    assert df.iloc[-1]["Close"] == 127210.0
    assert df.iloc[-1]["High"] == 127210.0


def test_upstox_fetch_candles_chunks_recent_and_prior_windows():
    """UpstoxPublicFeed splits 15m fetches across chunked windows so latest bars are never truncated."""
    import datetime
    from unittest.mock import MagicMock
    from services.upstox_feed import UpstoxPublicFeed

    feed = UpstoxPublicFeed()
    seen_urls: list[str] = []
    today = datetime.date.today()

    def _fake_get(url, timeout=5):
        seen_urls.append(url)
        r = MagicMock()
        r.status_code = 200
        if "/intraday/" in url:
            r.json.return_value = {"data": {"candles": []}}
        elif (today - datetime.timedelta(days=11)).isoformat() in url:
            # Recent chunk (12 candles Dec 18)
            r.json.return_value = {
                "data": {
                    "candles": [
                        [f"2026-12-18T{10 + i // 4:02d}:{(i % 4) * 15:02d}:00+05:30", 125800.0, 125900.0, 125750.0, 125820.0, 50, 1000]
                        for i in range(12)
                    ]
                }
            }
        else:
            # Prior chunk (12 candles Dec 10)
            r.json.return_value = {
                "data": {
                    "candles": [
                        [f"2026-12-10T{10 + i // 4:02d}:{(i % 4) * 15:02d}:00+05:30", 126000.0, 126100.0, 125950.0, 126020.0, 50, 1000]
                        for i in range(12)
                    ]
                }
            }
        return r

    with patch.object(feed, "get_candidate_instrument_keys", return_value=["MCX_FO|559933"]), \
         patch.object(feed._session, "get", side_effect=_fake_get):
        df = feed.fetch_candles("GOLD", "15m")

    assert len(df) == 24
    assert df.index.max().tz_convert("Asia/Kolkata").strftime("%Y-%m-%d") == "2026-12-18"
    assert len([u for u in seen_urls if "/historical-candle/" in u and "/intraday/" not in u]) == 2



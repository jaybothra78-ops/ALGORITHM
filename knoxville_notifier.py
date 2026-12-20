"""
Knoxville Divergence Live Scanner & Phone (Telegram) Notifier
Monitors 1m, 5m, and 15m charts and sends real-time push alerts to your phone.
"""
import os
import sys
import time
import argparse
import datetime
from pathlib import Path
import numpy as np
import pandas as pd
import requests

# Try importing from local project if available, otherwise fallback to standalone
try:
    from services.indicators import rb_knox_divergence
except ImportError:
    def calculate_rsi(series: pd.Series, length: int = 14) -> pd.Series:
        delta = series.diff()
        gain = delta.clip(lower=0)
        loss = -delta.clip(upper=0)
        avg_gain = gain.ewm(alpha=1.0 / length, min_periods=length, adjust=False).mean()
        avg_loss = loss.ewm(alpha=1.0 / length, min_periods=length, adjust=False).mean()
        rs = avg_gain / avg_loss.replace(0, np.nan)
        rsi = 100.0 - (100.0 / (1.0 + rs))
        return rsi.fillna(50.0)

    def rb_knox_divergence(
        ohlc: pd.DataFrame,
        look_back: int = 200,
        mom_period: int = 20,
        rsi_period: int = 14,
        rsi_ob: float = 70.0,
        rsi_os: float = 30.0,
    ) -> pd.DataFrame:
        close = ohlc["Close"]
        high = ohlc["High"]
        low = ohlc["Low"]

        momentum = close.diff(mom_period)
        rsi = calculate_rsi(close, length=rsi_period)

        n = len(ohlc)
        buy_signal = np.zeros(n, dtype=bool)
        sell_signal = np.zeros(n, dtype=bool)

        high_arr = high.to_numpy(dtype=float, copy=False)
        low_arr = low.to_numpy(dtype=float, copy=False)
        mom_arr = momentum.to_numpy(dtype=float, copy=False)
        rsi_arr = rsi.to_numpy(dtype=float, copy=False)

        start_idx = max(mom_period + 5, 20)
        for i in range(start_idx, n):
            w_start = max(0, i - look_back)
            w_end = i - 1
            if w_end <= w_start:
                continue

            # 1. Bearish Knoxville Divergence
            ob_indices = np.where((rsi_arr[w_start:w_end] >= rsi_ob) & (~np.isnan(mom_arr[w_start:w_end])))[0] + w_start
            if len(ob_indices) > 0:
                past_ob_high = np.nanmax(high_arr[ob_indices])
                past_ob_mom = np.nanmax(mom_arr[ob_indices])
                if high_arr[i] > past_ob_high and mom_arr[i] < past_ob_mom:
                    recent_high_max = np.nanmax(high_arr[max(0, i - mom_period):i])
                    if high_arr[i] >= recent_high_max:
                        sell_signal[i] = True

            # 2. Bullish Knoxville Divergence
            os_indices = np.where((rsi_arr[w_start:w_end] <= rsi_os) & (~np.isnan(mom_arr[w_start:w_end])))[0] + w_start
            if len(os_indices) > 0:
                past_os_low = np.nanmin(low_arr[os_indices])
                past_os_mom = np.nanmin(mom_arr[os_indices])
                if low_arr[i] < past_os_low and mom_arr[i] > past_os_mom:
                    recent_low_min = np.nanmin(low_arr[max(0, i - mom_period):i])
                    if low_arr[i] <= recent_low_min:
                        buy_signal[i] = True

        return pd.DataFrame(
            {
                "rsi": rsi,
                "momentum": momentum,
                "buy_signal": buy_signal,
                "sell_signal": sell_signal,
            },
            index=ohlc.index,
        )

# Load environment variables
def load_env_file():
    env_path = Path(".env")
    if env_path.exists():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                os.environ[k.strip()] = v.strip().strip('"').strip("'")

load_env_file()

def prompt_telegram_setup_if_missing():
    """Prompt user interactively if credentials aren't set yet."""
    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.getenv("TELEGRAM_CHAT_ID", "").strip()

    if not token or not chat_id:
        print("\n" + "=" * 60)
        print("📱 TELEGRAM PHONE SETUP (One-Time Setup)")
        print("=" * 60)
        print("1. Open Telegram on your phone and search for: @BotFather")
        print("2. Send /newbot -> follow prompts -> copy the API Token.")
        print("3. Search for @userinfobot on Telegram -> send /start -> copy your numeric Id.")
        print("4. IMPORTANT: Open your new bot and click 'START' so it can message you.")
        print("=" * 60)
        
        t_input = input("Enter your Bot Token (or press Enter to skip): ").strip()
        c_input = input("Enter your Chat ID   (or press Enter to skip): ").strip()

        if t_input and c_input:
            env_path = Path(".env")
            content = env_path.read_text(encoding="utf-8") if env_path.exists() else ""
            with open(".env", "a", encoding="utf-8") as f:
                if not content.endswith("\n") and content:
                    f.write("\n")
                f.write(f'TELEGRAM_BOT_TOKEN="{t_input}"\n')
                f.write(f'TELEGRAM_CHAT_ID="{c_input}"\n')
            os.environ["TELEGRAM_BOT_TOKEN"] = t_input
            os.environ["TELEGRAM_CHAT_ID"] = c_input
            print("\n[SAVED] Credentials saved to .env!\n")
            test_telegram()


TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
TELEGRAM_CHAT_ID = os.getenv("TELEGRAM_CHAT_ID", "")
DEFAULT_SYMBOLS = [s.strip() for s in os.getenv("KNOX_SYMBOLS", "CL=F").split(",") if s.strip()]
DEFAULT_TIMEFRAMES = [t.strip() for t in os.getenv("KNOX_TIMEFRAMES", "1m,5m,15m").split(",") if t.strip()]

PERIOD_MAP = {
    "1m": "1d",
    "5m": "5d",
    "15m": "5d",
    "30m": "1mo",
    "1h": "1mo",
    "1d": "1y",
}


def send_telegram_message(message: str, parse_mode: str = "HTML") -> bool:
    """Send alert message to Telegram bot."""
    token = os.getenv("TELEGRAM_BOT_TOKEN") or TELEGRAM_BOT_TOKEN
    chat_id = os.getenv("TELEGRAM_CHAT_ID") or TELEGRAM_CHAT_ID

    if not token or not chat_id:
        print("[WARNING] Telegram credentials not set. Alert printed to console only.")
        return False

    url = f"https://api.telegram.org/bot{token}/sendMessage"
    payload = {
        "chat_id": chat_id,
        "text": message,
        "parse_mode": parse_mode,
        "disable_web_page_preview": True,
    }

    try:
        resp = requests.post(url, json=payload, timeout=10)
        data = resp.json()
        if data.get("ok"):
            return True
        else:
            print(f"[ERROR] Telegram API error: {data.get('description')}")
            return False
    except Exception as e:
        print(f"[ERROR] Failed to send Telegram message: {e}")
        return False


def play_sound():
    """Play alert sound on Windows."""
    try:
        import winsound
        winsound.Beep(1000, 400)
        winsound.Beep(1500, 300)
    except Exception:
        pass


def fetch_ohlc(symbol: str, timeframe: str) -> pd.DataFrame:
    """Download OHLC data via Zerodha Kite Connect (if available) or yfinance fallback."""
    # Check if Zerodha Kite is configured and authenticated
    kite_key = os.getenv("KITE_API_KEY", "").strip()
    kite_token = os.getenv("KITE_ACCESS_TOKEN", "").strip()
    
    if kite_key and kite_token and (symbol.upper().startswith("MCX:") or symbol.upper() in ("CRUDEOIL", "CL=F", "NATURALGAS", "GOLD", "SILVER", "NIFTY", "BANKNIFTY")):
        try:
            from services.zerodha_service import ZerodhaKiteService
            service = ZerodhaKiteService.get_instance()
            
            # Map timeframe to Kite interval
            interval_map = {"1m": "minute", "5m": "5minute", "15m": "15minute", "30m": "30minute", "1h": "60minute", "1d": "day"}
            kite_interval = interval_map.get(timeframe, "minute")
            
            # Find active MCX contract if trading crude oil
            clean_name = "CRUDEOIL" if symbol.upper() in ("CRUDEOIL", "CL=F", "MCX:CRUDEOIL") else symbol.upper().replace("MCX:", "")
            active_contract = service.find_active_future(name=clean_name, exchange="MCX")
            df = service.get_historical_candles(instrument_token=active_contract["instrument_token"], interval=kite_interval, days_back=4)
            if not df.empty:
                return df
        except Exception as e:
            print(f"[!] Zerodha fetch fallback to Yahoo Finance ({e})")

    # Standard Yahoo Finance fallback (isolated per-Ticker fetch; avoids yf.download global state)
    import yfinance as yf
    period = PERIOD_MAP.get(timeframe, "5d")
    df = yf.Ticker(symbol).history(
        period=period,
        interval=timeframe,
        auto_adjust=False,
        timeout=10,
    )
    if df.empty:
        return df

    # Flatten multi-index if returned
    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)

    # Normalize column names
    col_map = {c: c.capitalize() for c in df.columns}
    df.rename(columns=col_map, inplace=True)
    return df


def check_symbol_timeframe(symbol: str, timeframe: str, alerted_cache: set) -> list[dict]:
    """Scan a specific symbol and timeframe for newly closed candle Knoxville signals."""
    try:
        df = fetch_ohlc(symbol, timeframe)
    except Exception as e:
        print(f"[!] Error fetching {symbol} ({timeframe}): {e}")
        return []

    if df.empty or len(df) < 30:
        return []

    # Calculate Knoxville Divergence
    signals = rb_knox_divergence(df, look_back=min(200, len(df)), mom_period=20, rsi_period=14)

    # We evaluate the last CLOSED candle (second to last row, index -2)
    # The last row (index -1) is currently forming and could repaint until closed!
    closed_idx = len(df) - 2
    if closed_idx < 0:
        return []

    candle_time = df.index[closed_idx]
    c_time_str = candle_time.strftime("%Y-%m-%d %H:%M:%S")

    sig_row = signals.iloc[closed_idx]
    candle_row = df.iloc[closed_idx]

    buy = bool(sig_row["buy_signal"])
    sell = bool(sig_row["sell_signal"])

    new_alerts = []

    if buy:
        key = f"{symbol}_{timeframe}_{c_time_str}_BUY"
        if key not in alerted_cache:
            alerted_cache.add(key)
            new_alerts.append({
                "symbol": symbol,
                "timeframe": timeframe,
                "signal": "🟢 BULLISH KNOXVILLE (BUY)",
                "price": float(candle_row["Close"]),
                "rsi": float(sig_row["rsi"]),
                "momentum": float(sig_row["momentum"]),
                "time": c_time_str,
            })

    if sell:
        key = f"{symbol}_{timeframe}_{c_time_str}_SELL"
        if key not in alerted_cache:
            alerted_cache.add(key)
            new_alerts.append({
                "symbol": symbol,
                "timeframe": timeframe,
                "signal": "🔴 BEARISH KNOXVILLE (SELL)",
                "price": float(candle_row["Close"]),
                "rsi": float(sig_row["rsi"]),
                "momentum": float(sig_row["momentum"]),
                "time": c_time_str,
            })

    return new_alerts


def format_alert_message(alert: dict) -> str:
    """Format alert message for Telegram with HTML."""
    return (
        f"🚨 <b>KNOXVILLE DIVERGENCE ALERT!</b> 🚨\n\n"
        f"📊 <b>Symbol:</b> <code>{alert['symbol']}</code>\n"
        f"⏱ <b>Timeframe:</b> <code>{alert['timeframe']}</code>\n"
        f"🎯 <b>Signal:</b> <b>{alert['signal']}</b>\n"
        f"💰 <b>Closed Price:</b> <code>{alert['price']:,.2f}</code>\n"
        f"📈 <b>RSI (14):</b> <code>{alert['rsi']:.1f}</code>\n"
        f"⚡ <b>Momentum (20):</b> <code>{alert['momentum']:.2f}</code>\n"
        f"⏰ <b>Candle Close:</b> <code>{alert['time']}</code>\n\n"
        f"🔔 <i>Confirmed on candle close. Check your chart!</i>"
    )


def test_telegram():
    """Send test notification to verify phone alerts."""
    print("Testing Telegram connection...")
    test_msg = (
        "✅ <b>KNOXVILLE BOT CONNECTED!</b>\n\n"
        "Your phone is successfully paired with the Knoxville Divergence Scanner.\n"
        "You will receive instant alerts whenever 1m, 5m, or 15m signals trigger!"
    )
    ok = send_telegram_message(test_msg)
    if ok:
        print("[SUCCESS] Test message sent! Check your phone on Telegram.")
        play_sound()
    else:
        print("[FAIL] Could not send message. Please verify your TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env.")


def main():
    parser = argparse.ArgumentParser(description="Knoxville Divergence Live Scanner")
    parser.add_argument("--test", action="store_true", help="Send a test notification to Telegram and exit")
    parser.add_argument("--symbols", type=str, default="", help="Comma-separated list of symbols (e.g. CL=F,BTC-USD)")
    parser.add_argument("--timeframes", type=str, default="", help="Comma-separated timeframes (e.g. 1m,5m,15m)")
    parser.add_argument("--interval", type=int, default=25, help="Scan interval in seconds (default: 25)")
    args = parser.parse_args()

    if args.test:
        test_telegram()
        sys.exit(0)

    prompt_telegram_setup_if_missing()

    symbols = [s.strip() for s in args.symbols.split(",") if s.strip()] if args.symbols else DEFAULT_SYMBOLS
    timeframes = [t.strip() for t in args.timeframes.split(",") if t.strip()] if args.timeframes else DEFAULT_TIMEFRAMES
    poll_interval = args.interval

    print("=" * 60)
    print("🚀 KNOXVILLE DIVERGENCE PHONE NOTIFIER")
    print("=" * 60)
    print(f"📊 Symbols:    {', '.join(symbols)}")
    print(f"⏱ Timeframes: {', '.join(timeframes)}")
    print(f"🔄 Polling:    Every {poll_interval}s")
    print(f"📱 Telegram:   {'Configured' if TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID else 'NOT CONFIGURED (Console/Sound Only)'}")
    print("=" * 60)
    print("Press Ctrl+C to stop scanning.\n")

    alerted_cache = set()

    try:
        while True:
            now_str = datetime.datetime.now().strftime("%H:%M:%S")
            print(f"[{now_str}] Scanning {len(symbols)} symbol(s) across {len(timeframes)} timeframe(s)...", end="\r")

            for sym in symbols:
                for tf in timeframes:
                    alerts = check_symbol_timeframe(sym, tf, alerted_cache)
                    for a in alerts:
                        print(f"\n[ALERT TRIGGERED] {a['symbol']} {a['timeframe']} -> {a['signal']} at {a['price']}")
                        play_sound()
                        msg = format_alert_message(a)
                        send_telegram_message(msg)

            time.sleep(poll_interval)
    except KeyboardInterrupt:
        print("\n\nScanner stopped by user.")


if __name__ == "__main__":
    main()

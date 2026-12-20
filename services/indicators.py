"""Vectorized technical indicator calculations (RSI, RSI-MA, RB Knoxville Divergence)."""
from __future__ import annotations

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
import pandas as pd


def calculate_rsi(series: pd.Series, length: int = 14) -> pd.Series:
    """Calculate Relative Strength Index (RSI) using Wilder smoothing."""
    delta = series.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_gain = gain.ewm(alpha=1.0 / length, min_periods=length, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1.0 / length, min_periods=length, adjust=False).mean()
    rs = avg_gain / avg_loss.replace(0, np.nan)
    rsi = 100.0 - (100.0 / (1.0 + rs))
    return rsi.fillna(50.0)


def calculate_rsi_ma(rsi_series: pd.Series, length: int = 14) -> pd.Series:
    """Calculate Simple Moving Average of the RSI series."""
    return rsi_series.rolling(window=length, min_periods=1).mean()


def rsi_signals(
    ohlc: pd.DataFrame,
    length: int = 14,
    ma_length: int = 14,
    overbought: float = 70.0,
    oversold: float = 30.0,
) -> pd.DataFrame:
    """Dual-condition RSI strategy signals: Buy when both < oversold, Sell when both > overbought."""
    close = ohlc["Close"]
    rsi = calculate_rsi(close, length=length)
    rsi_ma = calculate_rsi_ma(rsi, length=ma_length)

    buy_signal = (rsi < oversold) & (rsi_ma < oversold)
    sell_signal = (rsi > overbought) & (rsi_ma > overbought)

    return pd.DataFrame(
        {
            "rsi": rsi,
            "rsi_ma": rsi_ma,
            "buy_signal": buy_signal,
            "sell_signal": sell_signal,
        },
        index=ohlc.index,
    )


def rb_knox_divergence(
    ohlc: pd.DataFrame,
    look_back: int = 200,
    mom_period: int = 20,
    rsi_period: int = 14,
    rsi_ob: float = 70.0,
    rsi_os: float = 30.0,
) -> pd.DataFrame:
    """Calculate Rob Booker Knoxville Divergence indicator.

    Standard TradingView Rules (RB_KnoxDiv 200 14 20):
    - Bearish Divergence (Sell Line):
      1. An earlier candle in the lookback window was Overbought (RSI >= rsi_ob).
      2. Current candle makes a HIGHER HIGH in price than the highest overbought high (high > past_ob_high).
      3. Current Momentum is LOWER than the momentum at that overbought peak (mom < past_ob_mom).
      4. Current candle is at a local swing high (high >= highest high of recent mom_period bars).
    - Bullish Divergence (Buy Line):
      1. An earlier candle in the lookback window was Oversold (RSI <= rsi_os).
      2. Current candle makes a LOWER LOW in price than the lowest oversold low (low < past_os_low).
      3. Current Momentum is HIGHER than the momentum at that oversold trough (mom > past_os_mom).
      4. Current candle is at a local swing low (low <= lowest low of recent mom_period bars).
    """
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
    if n <= start_idx or look_back <= 1 or mom_period < 1:
        return pd.DataFrame(
            {
                "rsi": rsi,
                "momentum": momentum,
                "buy_signal": buy_signal,
                "sell_signal": sell_signal,
            },
            index=ohlc.index,
        )

    valid_mom = ~np.isnan(mom_arr)
    ob_mask = (rsi_arr >= rsi_ob) & valid_mom
    os_mask = (rsi_arr <= rsi_os) & valid_mom

    h_pad = np.concatenate([np.full(mom_period, -np.inf), np.where(np.isnan(high_arr), -np.inf, high_arr)])
    l_pad = np.concatenate([np.full(mom_period, np.inf), np.where(np.isnan(low_arr), np.inf, low_arr)])
    recent_high_max = sliding_window_view(h_pad[:-1], mom_period).max(axis=1)[:n]
    recent_low_min = sliding_window_view(l_pad[:-1], mom_period).min(axis=1)[:n]

    for i in range(start_idx, n):
        if not valid_mom[i]:
            continue
        w_start = max(0, i - look_back)
        hi = high_arr[i]
        lo = low_arr[i]
        mi = mom_arr[i]

        # Bearish Divergence: new high since overbought bar j with lower momentum than that same bar j
        if not np.isnan(hi) and hi >= recent_high_max[i]:
            running_max = hi
            for j in range(i - 1, w_start - 1, -1):
                hj = high_arr[j]
                if not np.isnan(hj) and hj >= running_max:
                    running_max = hj
                    if hj > hi:
                        break
                if j <= i - 2 and ob_mask[j] and hi > hj and mi < mom_arr[j]:
                    sell_signal[i] = True
                    break

        # Bullish Divergence: new low since oversold bar j with higher momentum than that same bar j
        if not np.isnan(lo) and lo <= recent_low_min[i]:
            running_min = lo
            for j in range(i - 1, w_start - 1, -1):
                lj = low_arr[j]
                if not np.isnan(lj) and lj <= running_min:
                    running_min = lj
                    if lj < lo:
                        break
                if j <= i - 2 and os_mask[j] and lo < lj and mi > mom_arr[j]:
                    buy_signal[i] = True
                    break

    return pd.DataFrame(
        {
            "rsi": rsi,
            "momentum": momentum,
            "buy_signal": buy_signal,
            "sell_signal": sell_signal,
        },
        index=ohlc.index,
    )




def calculate_sma(series: pd.Series, length: int = 200) -> pd.Series:
    """Calculate Simple Moving Average (SMA)."""
    return series.rolling(window=length, min_periods=length).mean()


def ma200_signals(
    ohlc: pd.DataFrame,
    length: int = 200,
    tolerance: float = 0.01,
) -> pd.DataFrame:
    """200-Day Moving Average Touch and Crossover signals.
    
    Conditions:
    - Crossed Up (Bullish): previous_close < prev_200ma and current_close > curr_200ma
    - Crossed Down (Bearish): previous_close > prev_200ma and current_close < curr_200ma
    - Touched: low <= curr_200ma * (1 + tolerance) and high >= curr_200ma * (1 - tolerance)
    """
    close = ohlc["Close"]
    high = ohlc["High"]
    low = ohlc["Low"]
    sma200 = calculate_sma(close, length=length)

    prev_close = close.shift(1)
    prev_sma = sma200.shift(1)

    cross_up = (prev_close < prev_sma) & (close > sma200)
    cross_down = (prev_close > prev_sma) & (close < sma200)

    # Touch: High or Low reaches within tolerance zone without crossing
    touch = (
        (low <= sma200 * (1.0 + tolerance)) &
        (high >= sma200 * (1.0 - tolerance)) &
        (~cross_up) &
        (~cross_down)
    )

    return pd.DataFrame(
        {
            "sma200": sma200,
            "cross_up": cross_up.fillna(False),
            "cross_down": cross_down.fillna(False),
            "touch": touch.fillna(False),
        },
        index=ohlc.index,
    )


"""
MCX Knoxville API Router
Endpoints for MCX real-time status matrix, alert history, and chart visualization.
"""
from __future__ import annotations

from typing import Any
from fastapi import APIRouter, Query, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field
from services.mcx_scanner import MCXKnoxvilleScanner, MCX_COMMODITIES, MCX_TIMEFRAMES

router = APIRouter(prefix="/mcx", tags=["MCX Knoxville Terminal"])


class MCXKnoxSettingsRequest(BaseModel):
    """Input settings for Rob Booker Knoxville Divergence in MCX."""

    bars_back: int = Field(200, ge=10, le=500, description="Bars Back lookback window")
    rsi_period: int = Field(14, ge=2, le=100, description="RSI Period")
    momentum_period: int = Field(20, ge=2, le=100, description="Momentum Period")


class ZerodhaCredentialsRequest(BaseModel):
    """Kite Connect API Key and API Secret configuration."""

    api_key: str = Field(..., min_length=4, max_length=128)
    api_secret: str = Field(..., min_length=4, max_length=256)


@router.get("/zerodha/login-url")
def get_zerodha_login_url():
    """Return the Kite login URL and verified daily session status for the web UI."""
    from services.zerodha_service import ZerodhaKiteService
    try:
        service = ZerodhaKiteService.get_instance()
        authenticated, user_name, user_id, auth_error = service.verify_session()
        raw_key = service.api_key or ""
        masked = f"{raw_key[:4]}••••{raw_key[-4:]}" if len(raw_key) > 8 else ("••••" if raw_key else "")
        return {
            "configured": bool(service.api_key and service.api_secret),
            "api_key_masked": masked,
            "has_secret": bool(service.api_secret),
            "authenticated": authenticated,
            "token_expired": bool(service.access_token and not authenticated),
            "auth_error": auth_error if not authenticated else None,
            "user_name": user_name,
            "user_id": user_id,
            "login_url": service.get_login_url() if service.api_key else None,
        }
    except Exception as e:
        return {"configured": False, "authenticated": False, "token_expired": False, "error": str(e)}


@router.post("/zerodha/credentials")
def save_zerodha_credentials(req: ZerodhaCredentialsRequest):
    """Save Kite API Key & API Secret from web/mobile UI and return refreshed login URL."""
    from services.zerodha_service import ZerodhaKiteService
    try:
        service = ZerodhaKiteService.get_instance()
        service.save_credentials(req.api_key, req.api_secret)
        MCXKnoxvilleScanner.get_instance().clear_candle_cache()
        raw_key = service.api_key or ""
        masked = f"{raw_key[:4]}••••{raw_key[-4:]}" if len(raw_key) > 8 else ("••••" if raw_key else "")
        return {
            "status": "success",
            "configured": True,
            "api_key_masked": masked,
            "login_url": service.get_login_url(),
            "message": "Zerodha API credentials saved! Now complete Step 1 login.",
        }
    except Exception as e:
        raise HTTPException(400, f"Failed to save credentials: {e}")


@router.get("/zerodha/callback", response_class=HTMLResponse)
def zerodha_callback(request_token: str = Query(None), status: str = Query("success")):
    """Auto-capture Zerodha login redirect, generate daily session, and save to .env."""
    if not request_token:
        return HTMLResponse("<h3 style='color:red;'>Missing request_token from Zerodha.</h3>")
    from services.zerodha_service import ZerodhaKiteService
    try:
        service = ZerodhaKiteService.get_instance()
        token = service.generate_session(request_token)
        MCXKnoxvilleScanner.get_instance().clear_candle_cache()
        return HTMLResponse(
            """
            <!DOCTYPE html>
            <html>
            <head><title>Zerodha Connected</title></head>
            <body style="background:#000000; color:#ffffff; font-family: -apple-system, sans-serif; display:flex; align-items:center; justify-content:center; height:100vh; margin:0;">
                <div style="text-align:center; padding:40px; border:1px solid #222222; border-radius:14px; background:#0a0a0a; max-width:440px; box-shadow:0 10px 40px rgba(0,0,0,0.9);">
                    <div style="font-size:2.5rem; margin-bottom:12px;">✅</div>
                    <h2 style="color:#22c55e; margin:0 0 10px 0;">Zerodha Connected!</h2>
                    <p style="color:#a1a1aa; font-size:15px; line-height:1.5; margin-bottom:24px;">Your daily session is active. Real Indian MCX market data is now streaming to your terminal.</p>
                    <a href="/#mcx" style="display:inline-block; padding:12px 24px; background:#ffffff; color:#000000; text-decoration:none; border-radius:8px; font-weight:700; font-size:14px;">Open MCX Terminal →</a>
                </div>
            </body>
            </html>
            """
        )
    except Exception as e:
        return HTMLResponse(f"<div style='background:#000; color:#ef4444; padding:30px; font-family:sans-serif;'><h2>Authentication Error:</h2><p>{e}</p></div>")


@router.post("/zerodha/postback")
def zerodha_postback():
    """Optional endpoint for Zerodha postback order updates."""
    return {"status": "ok"}


@router.post("/zerodha/set-token")
def zerodha_set_token(token_or_url: str = Query(..., description="request_token or redirected callback URL")):
    """Manually exchange request_token or callback URL for access_token."""
    import urllib.parse
    from services.zerodha_service import ZerodhaKiteService

    raw = token_or_url.strip()
    if "request_token=" in raw:
        parsed = urllib.parse.urlparse(raw)
        params = urllib.parse.parse_qs(parsed.query)
        req_token = params.get("request_token", [raw])[0]
    else:
        req_token = raw

    try:
        service = ZerodhaKiteService.get_instance()
        acc_token = service.generate_session(req_token)
        MCXKnoxvilleScanner.get_instance().clear_candle_cache()
        return {"status": "success", "access_token": acc_token, "message": "Zerodha session active!"}
    except Exception as e:
        raise HTTPException(400, f"Failed to generate session: {e}")



@router.get("/overview")
def get_mcx_overview() -> dict[str, Any]:
    """Retrieve real-time monitoring matrix for MCX commodities and NSE indices across 15m, 1h, 3h."""
    scanner = MCXKnoxvilleScanner.get_instance()
    return scanner.get_overview()


@router.get("/alerts")
def get_mcx_alerts(limit: int = Query(50, ge=1, le=200)) -> list[dict[str, Any]]:
    """Retrieve chronological history of Knoxville Divergence alerts for MCX commodities."""
    scanner = MCXKnoxvilleScanner.get_instance()
    return scanner.get_alerts(limit=limit)


@router.post("/test-alert")
def trigger_mcx_test_alert() -> dict[str, Any]:
    """Trigger a simulated Knoxville Divergence notification to verify Telegram and in-app alerts."""
    scanner = MCXKnoxvilleScanner.get_instance()
    return scanner.trigger_test_alert()


@router.get("/settings")
def get_mcx_knox_settings() -> dict[str, int]:
    """Return active RB Knoxville Divergence inputs (Bars Back, RSI Period, Momentum Period)."""
    scanner = MCXKnoxvilleScanner.get_instance()
    return scanner.get_knox_settings()


@router.post("/settings")
def update_mcx_knox_settings(req: MCXKnoxSettingsRequest) -> dict[str, Any]:
    """Update RB Knoxville Divergence inputs for MCX scanning and charting."""
    scanner = MCXKnoxvilleScanner.get_instance()
    updated = scanner.update_knox_settings(
        bars_back=req.bars_back,
        rsi_period=req.rsi_period,
        momentum_period=req.momentum_period,
    )
    return {"status": "ok", "knox_settings": updated}


@router.get("/chart")
def get_mcx_chart(
    symbol: str = Query("CRUDEOIL", description="Instrument symbol: CRUDEOIL, GOLD, SILVER, NIFTY50, or BANKNIFTY"),
    timeframe: str = Query("15m", description="Candle interval: 15m, 1h, or 3h"),
    force: bool = Query(False, description="Force fresh candle fetch for continuous live updates"),
    bars_back: int | None = Query(None, ge=10, le=500, description="Optional Bars Back override (default 200)"),
    rsi_period: int | None = Query(None, ge=2, le=100, description="Optional RSI Period override (default 14)"),
    momentum_period: int | None = Query(None, ge=2, le=100, description="Optional Momentum Period override (default 20)"),
) -> dict[str, Any]:
    """Retrieve historical candlestick bars with overlaid Knoxville Divergence markers."""
    scanner = MCXKnoxvilleScanner.get_instance()
    s_clean = scanner.resolve_symbol(symbol)
    tf_clean = timeframe.strip().lower()
    if s_clean not in MCX_COMMODITIES:
        valid = ", ".join(MCX_COMMODITIES.keys())
        raise HTTPException(400, f"Invalid symbol. Choose one of: {valid}.")
    if tf_clean not in MCX_TIMEFRAMES:
        raise HTTPException(400, "Invalid timeframe. Choose 15m, 1h, or 3h.")

    return scanner.get_chart_data(
        s_clean,
        tf_clean,
        force=force,
        bars_back=bars_back,
        rsi_period=rsi_period,
        momentum_period=momentum_period,
    )

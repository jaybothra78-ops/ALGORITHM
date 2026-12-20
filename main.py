"""FastAPI application entrypoint with lifespan management."""
from __future__ import annotations

from dotenv import load_dotenv
load_dotenv(override=True)

import ipaddress
import os
import socket
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator
from fastapi import FastAPI, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from api.routes import router as api_router
from api.auth_routes import router as auth_router
from api.mcx_routes import router as mcx_router, zerodha_callback
from services.mcx_scanner import start_mcx_scanner, stop_mcx_scanner
from core.config import resolve_local_port, settings
from core.logging import logger, setup_logging
from db.connection import initialize_schema
from scheduler import build_scheduler

BASE_DIR = Path(__file__).resolve().parent
scheduler = build_scheduler()


async def _warmup_cache() -> None:
    """Non-blocking background cache pre-warming on server startup."""
    import asyncio
    from services.scanner import ScannerEngine
    try:
        logger.info("Pre-warming market data cache in background...")
        await asyncio.to_thread(lambda: ScannerEngine.screen_lookback(lookback_days=1, rsi_length=14, user_id=None))
        logger.info("Market data cache pre-warmed and ready.")
    except Exception as exc:
        logger.warning(f"Background cache warm-up error: {exc}")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Application startup and graceful shutdown lifespan management."""
    import asyncio
    setup_logging()
    logger.info("Starting Algo Stock Scanner application...")
    initialize_schema()
    scheduler.start()
    start_mcx_scanner()
    asyncio.create_task(_warmup_cache())
    yield
    logger.info("Shutting down Algo Stock Scanner application...")
    stop_mcx_scanner()
    scheduler.shutdown(wait=False)



app = FastAPI(
    title="STRATLAB — Quantitative Trading & Strategy Studio",
    description="Institutional-grade Indian Equity Scanner, Multi-Period Strategy Tester, and Quantitative Studio.",
    version="2.0.0",
    lifespan=lifespan,
)
app.add_middleware(GZipMiddleware, minimum_size=1000)


@app.middleware("http")
async def _static_cache_headers(request: Request, call_next) -> Response:
    """Cache versioned static assets and icons while keeping HTML routes fresh."""
    response = await call_next(request)
    path = request.url.path
    if path.startswith("/static/") and ("v=" in request.url.query or path.startswith("/static/icons/")):
        response.headers.setdefault("Cache-Control", "public, max-age=3600")
    return response


_FAVICON_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
    '<rect width="32" height="32" rx="7" fill="#0a0a0a"/>'
    '<polyline points="26 9 16 19 11 14 5 21" fill="none" stroke="#22c55e" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'
    '<polyline points="20 9 26 9 26 15" fill="none" stroke="#22c55e" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'
    '</svg>'
)


@app.get("/favicon.ico", include_in_schema=False)
@app.get("/static/favicon.ico", include_in_schema=False)
def serve_favicon() -> Response:
    """Serve crisp SVG brand favicon without 404 noise."""
    return Response(content=_FAVICON_SVG, media_type="image/svg+xml")


@app.get("/apple-touch-icon.png", include_in_schema=False)
@app.get("/apple-touch-icon-precomposed.png", include_in_schema=False)
def serve_apple_touch_icon() -> FileResponse:
    """Serve root Apple Touch icon for iOS Home Screen installation."""
    return FileResponse(BASE_DIR / "frontend" / "icons" / "apple-touch-icon.png", media_type="image/png")


@app.get("/manifest.webmanifest", include_in_schema=False)
def serve_manifest() -> FileResponse:
    """Serve Web App Manifest for Android and iOS PWA installation."""
    return FileResponse(
        BASE_DIR / "frontend" / "manifest.webmanifest",
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


@app.get("/sw.js", include_in_schema=False)
def serve_service_worker() -> FileResponse:
    """Serve PWA service worker from root scope with no-cache headers."""
    return FileResponse(
        BASE_DIR / "frontend" / "sw.js",
        media_type="application/javascript",
        headers={
            "Service-Worker-Allowed": "/",
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


@app.get("/health", include_in_schema=False)
def health_check() -> JSONResponse:
    """Health check endpoint for cloud load balancers and mobile tunnel probes."""
    return JSONResponse({"status": "ok", "service": "stratlab", "version": "2.0.0"})


def _get_lan_ipv4_addresses() -> list[str]:
    """Return usable private LAN IPv4 addresses for same-Wi-Fi mobile access."""
    ips: list[str] = []

    def _add(ip_str: str) -> None:
        try:
            addr = ipaddress.ip_address(ip_str)
            if (
                addr.version == 4
                and not addr.is_loopback
                and not addr.is_link_local
                and not addr.is_multicast
                and ip_str not in ips
            ):
                ips.append(ip_str)
        except ValueError:
            pass

    # Primary outbound interface IP first
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        _add(sock.getsockname()[0])
    except OSError:
        pass
    finally:
        sock.close()

    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            _add(info[4][0])
    except OSError:
        pass

    return ips


@app.get("/mobile/info", include_in_schema=False)
def get_mobile_info(request: Request) -> JSONResponse:
    """Return active origin, LAN URLs, HTTPS status, and callback endpoints for mobile setup."""
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "http").split(",")[0].strip().lower()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or f"localhost:{settings.PORT}").split(",")[0].strip()
    origin = f"{proto}://{host}"
    host_only = host.split(":")[0].lower()
    port = request.url.port or int(os.environ.get("PORT", settings.PORT or settings.SERVER_PORT))
    lan_ips = _get_lan_ipv4_addresses()
    lan_urls = [f"http://{ip}:{port}" if port not in (80, 443) else f"http://{ip}" for ip in lan_ips]
    return JSONResponse(
        {
            "origin": origin,
            "is_https": proto == "https",
            "is_localhost": host_only in ("localhost", "127.0.0.1", "0.0.0.0"),
            "port": port,
            "lan_urls": lan_urls,
            "zerodha_callback_url": f"{origin}/zerodha/callback",
        },
        headers={"Cache-Control": "no-store"},
    )


# Static and UI routes
app.mount("/static", StaticFiles(directory=BASE_DIR / "frontend"), name="static")
app.include_router(auth_router)
app.include_router(api_router)
app.include_router(mcx_router, prefix="/api")
app.include_router(mcx_router)

@app.get("/zerodha/callback", include_in_schema=False)
def direct_zerodha_callback(request_token: str = None, status: str = "success"):
    return zerodha_callback(request_token=request_token, status=status)


@app.get("/login", include_in_schema=False)
@app.get("/login.html", include_in_schema=False)
def serve_login() -> FileResponse:
    """Serve dedicated login portal with no-cache headers."""
    return FileResponse(
        BASE_DIR / "frontend" / "login.html",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )


@app.get("/", include_in_schema=False)
def serve_dashboard() -> FileResponse:
    """Serve single-page frontend application with no-cache headers."""
    return FileResponse(
        BASE_DIR / "frontend" / "index.html",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )



if __name__ == "__main__":
    import os
    import uvicorn
    preferred = int(os.environ.get("PORT", settings.PORT or settings.SERVER_PORT))
    port = resolve_local_port(preferred)
    if port != preferred:
        logger.warning(
            f"Port {preferred} is unavailable/restricted on Windows; starting on port {port} instead."
        )
    dev_reload = os.environ.get("DEV_RELOAD", "").strip().lower() in ("1", "true", "yes")
    logger.info(f"Launching STRATLAB server at http://localhost:{port} (reload={dev_reload})")
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=port,
        reload=dev_reload,
        proxy_headers=True,
        forwarded_allow_ips="*",
    )

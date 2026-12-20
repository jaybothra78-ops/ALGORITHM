"""Integration tests for FastAPI endpoints."""
from fastapi.testclient import TestClient
from main import app

client = TestClient(app)


def test_today_signals_endpoint():
    with TestClient(app) as c:
        resp = c.get("/signals/today")
        assert resp.status_code == 200
        assert isinstance(resp.json(), list)


def test_screener_lookback_validation():
    with TestClient(app) as c:
        resp = c.get("/screener/lookback?lookback_days=100")
        assert resp.status_code == 422  # validation error for > 60 days


def test_screener_lookback_success():
    with TestClient(app) as c:
        resp = c.get("/screener/lookback?lookback_days=1")
        assert resp.status_code == 200
        data = resp.json()
        assert "lookback_days" in data
        assert "items" in data
        assert "total_scanned" in data


def test_watchlist_list_endpoint():
    with TestClient(app) as c:
        resp = c.get("/watchlist/list")
        assert resp.status_code == 200
        assert isinstance(resp.json(), dict)


def test_health_and_mobile_info_endpoints():
    with TestClient(app) as c:
        health = c.get("/health")
        assert health.status_code == 200
        assert health.json().get("status") == "ok"

        info = c.get(
            "/mobile/info",
            headers={
                "x-forwarded-proto": "https",
                "x-forwarded-host": "demo.trycloudflare.com",
            },
        )
        assert info.status_code == 200
        data = info.json()
        assert data["is_https"] is True
        assert data["origin"] == "https://demo.trycloudflare.com"
        assert data["zerodha_callback_url"] == "https://demo.trycloudflare.com/zerodha/callback"
        assert isinstance(data["lan_urls"], list)


def test_pwa_manifest_icons_and_service_worker():
    with TestClient(app) as c:
        manifest_resp = c.get("/manifest.webmanifest")
        assert manifest_resp.status_code == 200
        manifest = manifest_resp.json()
        assert manifest["display"] == "standalone"
        icon_sizes = {icon["sizes"] for icon in manifest["icons"]}
        assert {"192x192", "512x512"}.issubset(icon_sizes)

        sw_resp = c.get("/sw.js")
        assert sw_resp.status_code == 200
        assert sw_resp.headers.get("service-worker-allowed") == "/"
        assert "stratlab-shell-" in sw_resp.text

        for icon_url in (
            "/apple-touch-icon.png",
            "/static/icons/apple-touch-icon.png",
            "/static/icons/icon-192.png",
            "/static/icons/icon-512.png",
            "/static/icons/icon-maskable-512.png",
        ):
            icon_resp = c.get(icon_url)
            assert icon_resp.status_code == 200
            assert icon_resp.content[:8] == b"\x89PNG\r\n\x1a\n"


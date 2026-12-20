"""Unit and integration tests for Paper Trading service and endpoints."""
from unittest.mock import patch
from fastapi.testclient import TestClient
from main import app
from db.paper_repository import PaperRepository

client = TestClient(app)


def _mock_groww_strikes(symbol: str, spot_price: float, expiry_date_str: str | None = None):
    atm = 25000.0
    strikes = []
    for off in range(-2, 3):
        s = atm + off * 50
        strikes.append({
            "strike": s,
            "ce_premium": 200.0 - off * 20,
            "pe_premium": 150.0 + off * 20,
            "ce_change_pct": -10.0,
            "pe_change_pct": 12.0,
            "ce_tag": "ATM" if off == 0 else ("ITM" if off < 0 else "OTM"),
            "pe_tag": "ATM" if off == 0 else ("OTM" if off < 0 else "ITM"),
            "is_atm": off == 0,
            "ce_oi": 100000,
            "pe_oi": 120000,
        })
    return {
        "symbol": symbol,
        "spot_price": 25010.0,
        "atm_strike": atm,
        "lot_size": 65,
        "expiries": [{"label": "22 Dec 2026 (6d - Current Weekly)", "date": "2026-12-22", "days_to_expiry": 6.0}],
        "strikes": strikes,
        "source": "Groww Live Options Feed",
    }


def _mock_groww_quote(symbol: str, strike: float, option_type: str, expiry_date_str: str | None = None):
    return {
        "source": "Groww Live Market Feed",
        "tradingsymbol": f"{symbol} {int(strike)} {option_type}",
        "ltp": 185.5,
        "lot_size": 65,
        "spot_price": 25010.0,
    }


def test_paper_trading_workflow():
    # 1. Reset Portfolio
    res_reset = client.post("/paper/reset", json={"capital": 1000000.0})
    assert res_reset.status_code == 200

    # 2. Get Summary
    res_summary = client.get("/paper/summary")
    assert res_summary.status_code == 200
    summary = res_summary.json()
    assert summary["initial_capital"] == 1000000.0
    assert summary["cash_balance"] == 1000000.0
    assert summary["open_positions_count"] == 0

    # 3. Place Buy Order
    order_payload = {
        "symbol": "TVSMOTOR",
        "side": "BUY",
        "quantity": 10,
        "entry_price": 2400.0,
        "target_price": 2520.0,
        "stop_loss_price": 2350.0,
        "strategy": "Knoxville Divergence",
        "notes": "Testing paper order placement"
    }
    res_order = client.post("/paper/order", json=order_payload)
    assert res_order.status_code == 200
    order_data = res_order.json()
    assert order_data["success"] is True
    assert order_data["symbol"] == "TVSMOTOR"
    pos_id = order_data["position_id"]

    # 4. Check Open Positions
    res_positions = client.get("/paper/positions")
    assert res_positions.status_code == 200
    positions = res_positions.json()
    assert len(positions) == 1
    assert positions[0]["symbol"] == "TVSMOTOR"
    assert positions[0]["quantity"] == 10

    # 5. Close Position
    close_payload = {
        "position_id": pos_id,
        "exit_price": 2500.0,
        "exit_reason": "Target Hit"
    }
    res_close = client.post("/paper/close", json=close_payload)
    assert res_close.status_code == 200
    close_data = res_close.json()
    assert close_data["success"] is True
    assert close_data["pnl_amount"] == 1000.0  # (2500 - 2400) * 10

    # 6. Check History
    res_history = client.get("/paper/history")
    assert res_history.status_code == 200
    history = res_history.json()
    assert len(history) >= 1
    assert history[0]["symbol"] == "TVSMOTOR"
    assert history[0]["pnl_amount"] == 1000.0


def test_options_trading_workflow():
    with (
        patch("services.groww_service.GrowwOptionsService.get_option_strikes", side_effect=_mock_groww_strikes),
        patch("services.groww_service.GrowwOptionsService.get_live_option_quote", side_effect=_mock_groww_quote),
    ):
        # 1. Test Option Strikes Endpoint
        res_strikes = client.get("/market/option-strikes?symbol=NIFTY")
        assert res_strikes.status_code == 200
        strikes_data = res_strikes.json()
        assert strikes_data["symbol"] == "NIFTY"
        assert len(strikes_data["strikes"]) >= 5
        assert strikes_data["lot_size"] in (25, 50, 65, 75)

        # 2. Test Option Pricing Endpoint (Call CE)
        res_opt_price = client.get("/market/option-price?symbol=NIFTY&option_type=CE&strike=25000")
        assert res_opt_price.status_code == 200
        opt_data = res_opt_price.json()
        assert opt_data["symbol"] == "NIFTY"
        assert opt_data["option_type"] == "CE"
        assert opt_data["premium"] > 0
        assert "delta" in opt_data

    # 3. Place Call Option Order
    call_order = {
        "symbol": "NIFTY",
        "instrument_type": "OPTION",
        "option_type": "CE",
        "strike_price": 25000.0,
        "expiry_date": "2026-09-04",
        "lot_size": 25,
        "contracts": 2,
        "side": "BUY",
        "entry_price": 120.0,
        "target_price": 180.0,
        "stop_loss_price": 80.0,
        "strategy": "Options Directional Breakout",
    }
    res_order = client.post("/paper/order", json=call_order)
    assert res_order.status_code == 200
    order_res = res_order.json()
    assert order_res["success"] is True
    assert order_res["quantity"] == 50  # 2 lots * 25
    pos_id = order_res["position_id"]

    # 4. Check Open Position
    res_pos = client.get("/paper/positions")
    assert res_pos.status_code == 200
    pos_list = res_pos.json()
    matching_pos = next((p for p in pos_list if p["id"] == pos_id), None)
    assert matching_pos is not None
    assert matching_pos["instrument_type"] == "OPTION"
    assert matching_pos["option_type"] == "CE"
    assert matching_pos["quantity"] == 50

    # 5. Close Option Position
    res_close = client.post("/paper/close", json={"position_id": pos_id, "exit_price": 160.0, "exit_reason": "Target Hit"})
    assert res_close.status_code == 200
    close_data = res_close.json()
    assert close_data["success"] is True
    assert close_data["pnl_amount"] == 2000.0  # (160 - 120) * 50


def test_modify_order_workflow():
    # 1. Reset account
    client.post("/paper/reset", json={"capital": 100000.0})

    # 2. Place initial order: 10 shares @ 2000.0
    res_order = client.post(
        "/paper/order",
        json={
            "symbol": "TVSMOTOR",
            "side": "BUY",
            "quantity": 10,
            "entry_price": 2000.0,
            "target_price": 2100.0,
            "stop_loss_price": 1950.0,
            "notes": "Initial setup",
        },
    )
    assert res_order.status_code == 200
    pos_id = res_order.json()["position_id"]

    # Initial cash: 100,000 - 20,000 = 80,000
    summary = client.get("/paper/summary").json()
    assert summary["cash_balance"] == 80000.0

    # 3. Modify Target, Stop Loss, and Notes
    res_mod1 = client.post(
        "/paper/modify",
        json={
            "position_id": pos_id,
            "target_price": 2200.0,
            "stop_loss_price": 1980.0,
            "notes": "Trail SL to 1980",
        },
    )
    assert res_mod1.status_code == 200
    data1 = res_mod1.json()
    assert data1["success"] is True
    assert data1["target_price"] == 2200.0
    assert data1["stop_loss_price"] == 1980.0
    assert data1["notes"] == "Trail SL to 1980"
    assert data1["remaining_cash"] == 80000.0

    # Verify positions endpoint reflects changes
    pos = client.get("/paper/positions").json()[0]
    assert pos["target_price"] == 2200.0
    assert pos["stop_loss_price"] == 1980.0
    assert pos["notes"] == "Trail SL to 1980"

    # 4. Sizing up: Increase quantity from 10 to 15 (requires 5 * 2000 = 10,000)
    res_mod2 = client.post(
        "/paper/modify",
        json={
            "position_id": pos_id,
            "quantity": 15,
        },
    )
    assert res_mod2.status_code == 200
    data2 = res_mod2.json()
    assert data2["quantity"] == 15
    assert data2["remaining_cash"] == 70000.0

    # 5. Sizing down: Decrease quantity from 15 to 8 (releases 7 * 2000 = 14,000)
    res_mod3 = client.post(
        "/paper/modify",
        json={
            "position_id": pos_id,
            "quantity": 8,
        },
    )
    assert res_mod3.status_code == 200
    data3 = res_mod3.json()
    assert data3["quantity"] == 8
    assert data3["remaining_cash"] == 84000.0

    # 6. Insufficient cash test
    # Attempt to size up to 100 shares (needs 92 * 2000 = 184,000, but only 84,000 available)
    res_fail = client.post(
        "/paper/modify",
        json={
            "position_id": pos_id,
            "quantity": 100,
        },
    )
    assert res_fail.status_code == 400
    assert "Insufficient cash" in res_fail.json()["detail"]

    # 7. Modify Option Contracts
    opt_res = client.post(
        "/paper/order",
        json={
            "symbol": "NIFTY",
            "instrument_type": "OPTION",
            "option_type": "CE",
            "strike_price": 25000.0,
            "lot_size": 25,
            "contracts": 1,
            "entry_price": 100.0,
        },
    )
    assert opt_res.status_code == 200
    opt_pos_id = opt_res.json()["position_id"]

    # Modify contracts to 3 lots (3 * 25 = 75 units, additional 50 units @ 100 = 5000)
    cash_before_opt_mod = client.get("/paper/summary").json()["cash_balance"]
    res_opt_mod = client.post(
        "/paper/modify",
        json={
            "position_id": opt_pos_id,
            "contracts": 3,
        },
    )
    assert res_opt_mod.status_code == 200
    opt_mod_data = res_opt_mod.json()
    assert opt_mod_data["contracts"] == 3
    assert opt_mod_data["quantity"] == 75
    assert opt_mod_data["remaining_cash"] == cash_before_opt_mod - 5000.0

    # 8. Modify closed or non-existent position
    client.post("/paper/close", json={"position_id": pos_id, "exit_price": 2050.0})
    res_closed_mod = client.post(
        "/paper/modify",
        json={"position_id": pos_id, "target_price": 2500.0},
    )
    assert res_closed_mod.status_code == 400


def test_option_pricing_and_caching_improvements():
    with (
        patch("services.groww_service.GrowwOptionsService.get_option_strikes", side_effect=_mock_groww_strikes),
        patch("services.groww_service.GrowwOptionsService.get_live_option_quote", side_effect=_mock_groww_quote),
    ):
        # 1. Test auto-calculated ATM strike when strike is omitted
        res_atm = client.get("/market/option-price?symbol=NIFTY&option_type=CE")
        assert res_atm.status_code == 200
        atm_data = res_atm.json()
        assert atm_data["symbol"] == "NIFTY"
        assert atm_data["strike_price"] > 0
        assert atm_data["premium"] > 0
        assert atm_data["days_to_expiry"] > 0
        assert "intrinsic" in atm_data
        assert "time_value" in atm_data
        assert "delta" in atm_data

        # 2. Test alias expiry ("weekly", "monthly") resolution
        res_weekly = client.get("/market/option-price?symbol=TVSMOTOR&option_type=PE&expiry_date=weekly")
        assert res_weekly.status_code == 200
        weekly_data = res_weekly.json()
        # Check that expiry_date resolved to a proper YYYY-MM-DD date string
        assert len(weekly_data["expiry_date"]) == 10
        assert weekly_data["expiry_date"].count("-") == 2

        # 3. Test option strikes ladder endpoint
        res_strikes = client.get("/market/option-strikes?symbol=NIFTY")
        assert res_strikes.status_code == 200
        strikes_data = res_strikes.json()
        assert strikes_data["atm_strike"] > 0
        assert len(strikes_data["strikes"]) >= 5
        # Find ATM strike item in strikes
        atm_item = next((s for s in strikes_data["strikes"] if s["strike"] == strikes_data["atm_strike"]), None)
        assert atm_item is not None
        assert atm_item["is_atm"] is True
        assert "ce_premium" in atm_item
        assert "pe_premium" in atm_item

    # 4. Test LTP caching speed
    from services.paper_service import PaperTradingService
    t1 = PaperTradingService.get_live_ltp("NIFTY")
    assert "ltp" in t1
    assert "NIFTY" in PaperTradingService._LTP_CACHE


def test_delete_trade_endpoint():
    # 1. Place order
    res_order = client.post(
        "/paper/order",
        json={
            "symbol": "TVSMOTOR",
            "side": "BUY",
            "quantity": 5,
            "entry_price": 2000.0,
        },
    )
    assert res_order.status_code == 200
    pos_id = res_order.json()["position_id"]

    # 2. Close order to move to history
    res_close = client.post(
        "/paper/close",
        json={
            "position_id": pos_id,
            "exit_price": 2000.0,
            "exit_reason": "Mistake order",
        },
    )
    assert res_close.status_code == 200

    # 3. Verify in history
    hist = client.get("/paper/history").json()
    matching = [t for t in hist if t["id"] == pos_id]
    assert len(matching) == 1

    # 4. Delete trade
    res_del = client.delete(f"/paper/trades/{pos_id}")
    assert res_del.status_code == 200
    del_data = res_del.json()
    assert del_data["status"] == "success"

    # 5. Verify no longer in history
    hist_after = client.get("/paper/history").json()
    matching_after = [t for t in hist_after if t["id"] == pos_id]
    assert len(matching_after) == 0

    # 6. Delete again should return 404
    res_del_404 = client.delete(f"/paper/trades/{pos_id}")
    assert res_del_404.status_code == 404


def test_buy_arbitrary_stock_outside_watchlist():
    from services.paper_service import PaperTradingService

    # Clean up cache entries for test tickers
    PaperTradingService._LTP_CACHE.pop("NONWATCHXYZ", None)
    PaperTradingService._LTP_CACHE.pop("GE", None)
    PaperTradingService._LTP_CACHE.pop("BSE:BOMTEST", None)

    client.post("/paper/reset", json={"capital": 1000000.0})

    # 1. Place BUY order using non-watchlist NSE symbol with .NS suffix
    res_nse = client.post(
        "/paper/order",
        json={
            "symbol": "nonwatchxyz.ns",
            "side": "BUY",
            "quantity": 10,
            "entry_price": 450.0,
            "strategy": "Manual",
        },
    )
    assert res_nse.status_code == 200
    d1 = res_nse.json()
    assert d1["symbol"] == "NONWATCHXYZ"
    assert d1["entry_price"] == 450.0

    # 2. Place BUY order using explicit BSE: prefix and 2-letter ticker normalization
    res_bse = client.post(
        "/paper/order",
        json={
            "symbol": "BSE:BOMTEST",
            "side": "BUY",
            "quantity": 5,
            "entry_price": 320.0,
        },
    )
    assert res_bse.status_code == 200
    assert res_bse.json()["symbol"] == "BSE:BOMTEST"

    bare, hint, storage = PaperTradingService._normalize_symbol("GE")
    assert (bare, hint, storage) == ("GE", None, "GE")
    ltp_ge = PaperTradingService.get_live_ltp("GE")
    assert ltp_ge["symbol"] == "GE"
    assert ltp_ge["source"] != "Invalid Symbol"

    # Clean up created open positions
    for pos_id in (d1["position_id"], res_bse.json()["position_id"]):
        c_res = client.post("/paper/close", json={"position_id": pos_id, "exit_price": 450.0})
        assert c_res.status_code == 200
        client.delete(f"/paper/trades/{pos_id}")


def test_market_search_any_stock_not_limited_to_watchlist():
    from unittest.mock import MagicMock
    from services.universe import _parse_nse_equity_csv, _SEARCH_CACHE

    _SEARCH_CACHE.clear()
    parsed = _parse_nse_equity_csv("SYMBOL,NAME OF COMPANY,SERIES\nMAZDOCK,Mazagon Dock Shipbuilders Limited,EQ\nSUZLON,Suzlon Energy Limited,EQ\n")
    assert parsed["MAZDOCK"] == "Mazagon Dock Shipbuilders Limited"
    assert parsed["SUZLON"] == "Suzlon Energy Limited"

    mock_groww_resp = MagicMock(
        status_code=200,
        json=lambda: {
            "content": [
                {"nse_scrip_code": "WAAREEENER", "title": "Waaree Energies Ltd"},
                {"bse_scrip_code": "500112", "title": "State Bank BSE Test"},
            ]
        },
    )

    with (
        patch("services.universe._load_nse_master", return_value=parsed),
        patch("services.universe.requests.get", return_value=mock_groww_resp),
    ):
        # Local NSE master match by company name (not in user's watchlist)
        res_local = client.get("/market/search?q=Mazagon")
        assert res_local.status_code == 200
        syms_local = [r["symbol"] for r in res_local.json()]
        assert "MAZDOCK" in syms_local

        # Remote exchange match for newly listed / unlisted stock
        res_remote = client.get("/market/search?q=WAAREE")
        assert res_remote.status_code == 200
        syms_remote = [r["symbol"] for r in res_remote.json()]
        assert "WAAREEENER" in syms_remote
        assert "BSE:500112" in syms_remote


def test_mcx_futures_paper_trading_workflow():
    """Verify MCX Futures BUY/SELL margin (5%), lot multipliers, MTM P&L, modify, and close equity."""
    from services.upstox_feed import UpstoxPublicFeed

    fake_spec = {
        "symbol": "CRUDEOIL",
        "name": "Crude Oil",
        "exchange": "MCX",
        "trading_symbol": "CRUDEOIL FUT 18 DEC 26",
        "instrument_key": "MCX_FO|576264",
        "expiry_date": "2026-12-18",
        "days_to_expiry": 1.0,
        "lot_size": 100,
        "expiries": [{"date": "2026-12-18", "days_to_expiry": 1.0, "label": "18 Dec 2026 (1d)"}],
    }
    fake_gold_spec = {
        "symbol": "GOLD",
        "name": "Gold",
        "exchange": "MCX",
        "trading_symbol": "GOLD FUT 05 FEB 27",
        "instrument_key": "MCX_FO|559933",
        "expiry_date": "2027-02-05",
        "days_to_expiry": 49.0,
        "lot_size": 100,
        "expiries": [{"date": "2027-02-05", "days_to_expiry": 49.0, "label": "05 Feb 2027 (49d)"}],
    }
    fake_quote_crude = {"ltp": 7520.0, "change_pts": 15.0, "change_pct": 0.2, "timestamp": 9999999999.0}

    with (
        patch.object(UpstoxPublicFeed, "get_mcx_future_spec", side_effect=lambda s, expiry_date=None: fake_gold_spec if "GOLD" in s else fake_spec),
        patch.object(UpstoxPublicFeed, "fetch_live_quote", return_value=fake_quote_crude),
    ):
        assert client.post("/paper/reset", json={"capital": 1000000.0}).status_code == 200

        spec_res = client.get("/market/mcx-spec?symbol=CRUDEOIL")
        assert spec_res.status_code == 200
        spec_json = spec_res.json()
        assert spec_json["lot_size"] == 100
        assert spec_json["margin_rate"] == 0.05
        assert spec_json["ltp"] == 7520.0

        # 1. BUY 2 lots CRUDEOIL FUT @ 7500 -> qty=200, notional=15,00,000, 5% margin=75,000
        res_buy = client.post(
            "/paper/order",
            json={
                "symbol": "CRUDEOIL",
                "instrument_type": "FUTURE",
                "side": "BUY",
                "contracts": 2,
                "entry_price": 7500.0,
                "strategy": "Knoxville Divergence",
            },
        )
        assert res_buy.status_code == 200
        buy_data = res_buy.json()
        assert buy_data["instrument_type"] == "FUTURE"
        assert buy_data["lot_size"] == 100
        assert buy_data["quantity"] == 200
        assert buy_data["margin_used"] == 75000.0
        assert buy_data["remaining_cash"] == 925000.0
        pos_id = buy_data["position_id"]

        # Live MTM at 7520 -> (7520 - 7500) * 200 = +4,000
        pos_list = client.get("/paper/positions").json()
        assert len(pos_list) == 1
        assert pos_list[0]["instrument_type"] == "FUTURE"
        assert pos_list[0]["invested_amount"] == 75000.0
        assert pos_list[0]["unrealized_pnl"] == 4000.0

        # Modify to 3 lots (qty 200 -> 300, additional 5% margin = 37,500)
        mod_res = client.post("/paper/modify", json={"position_id": pos_id, "contracts": 3})
        assert mod_res.status_code == 200
        assert mod_res.json()["quantity"] == 300
        assert mod_res.json()["remaining_cash"] == 887500.0

        # Close at 7550 -> (7550 - 7500) * 300 = +15,000; cash becomes 10,15,000
        close_res = client.post("/paper/close", json={"position_id": pos_id, "exit_price": 7550.0})
        assert close_res.status_code == 200
        assert close_res.json()["pnl_amount"] == 15000.0
        assert close_res.json()["new_cash_balance"] == 1015000.0

        # 2. SELL (Short) 1 lot GOLD FUT @ 125000 (lot_size=100) -> 5% margin = 6,25,000
        res_sell = client.post(
            "/paper/order",
            json={
                "symbol": "GOLD",
                "instrument_type": "FUTURE",
                "side": "SELL",
                "contracts": 1,
                "entry_price": 125000.0,
            },
        )
        assert res_sell.status_code == 200
        sell_data = res_sell.json()
        assert sell_data["margin_used"] == 625000.0
        assert sell_data["remaining_cash"] == 390000.0

        # Close short GOLD at 124800 -> +200 * 100 = +20,000; cash becomes 10,35,000
        close_gold = client.post("/paper/close", json={"position_id": sell_data["position_id"], "exit_price": 124800.0})
        assert close_gold.status_code == 200
        assert close_gold.json()["pnl_amount"] == 20000.0
        assert close_gold.json()["new_cash_balance"] == 1035000.0
        assert client.get("/paper/summary").json()["total_equity"] == 1035000.0


def test_mcx_options_paper_trading_and_search():
    """Verify MCX commodities appear in search and MCX Options trade cleanly via Upstox feed."""
    from services.upstox_feed import UpstoxPublicFeed
    from services.universe import _SEARCH_CACHE

    _SEARCH_CACHE.clear()
    fake_oc = {
        "symbol": "CRUDEOIL",
        "exchange": "MCX",
        "spot_price": 7515.0,
        "atm_strike": 7500.0,
        "lot_size": 100,
        "expiries": [{"date": "2027-01-15", "days_to_expiry": 28.0, "label": "15 Jan 2027 (28d - Current)", "type": "Current", "is_current": True}],
        "strikes": [
            {"strike": 7450.0, "ce_premium": 360.0, "pe_premium": 290.0, "ce_change_pct": 1.0, "pe_change_pct": -1.0, "ce_tag": "ITM", "pe_tag": "OTM", "is_atm": False, "ce_oi": 5000, "pe_oi": 4000, "ce_delta": 0.58, "pe_delta": -0.42},
            {"strike": 7500.0, "ce_premium": 330.0, "pe_premium": 315.0, "ce_tag": "ATM", "pe_tag": "ATM", "is_atm": True, "ce_oi": 7859, "pe_oi": 6200, "ce_delta": 0.51, "pe_delta": -0.49},
        ],
        "days_to_expiry": 28.0,
        "source": "Upstox Live MCX Options Feed",
    }
    fake_opt_quote = {
        "source": "Upstox Live MCX Options Feed",
        "tradingsymbol": "CRUDEOIL 7500 CE 15 JAN 27",
        "ltp": 330.0,
        "lot_size": 100,
        "spot_price": 7515.0,
        "strike_price": 7500.0,
        "expiry_date": "2027-01-15",
        "oi": 7859,
    }
    fake_spec = {
        "symbol": "CRUDEOIL",
        "name": "Crude Oil",
        "exchange": "MCX",
        "trading_symbol": "CRUDEOIL FUT 18 DEC 26",
        "instrument_key": "MCX_FO|576264",
        "expiry_date": "2026-12-18",
        "days_to_expiry": 1.0,
        "lot_size": 100,
        "expiries": [{"date": "2026-12-18", "days_to_expiry": 1.0, "label": "18 Dec 2026"}],
    }

    with (
        patch.object(UpstoxPublicFeed, "get_mcx_future_spec", return_value=fake_spec),
        patch.object(UpstoxPublicFeed, "fetch_live_quote", return_value={"ltp": 7515.0, "change_pts": 10.0, "change_pct": 0.13, "timestamp": 9999999999.0}),
        patch.object(UpstoxPublicFeed, "get_mcx_option_strikes", return_value=fake_oc),
        patch.object(UpstoxPublicFeed, "get_mcx_option_quote", return_value=fake_opt_quote),
    ):
        assert client.post("/paper/reset", json={"capital": 1000000.0}).status_code == 200

        search_res = client.get("/market/search?q=CRUDE")
        assert search_res.status_code == 200
        crude_match = next((x for x in search_res.json() if x["symbol"] == "CRUDEOIL"), None)
        assert crude_match is not None
        assert "MCX" in (crude_match.get("membership") or [])

        strikes_res = client.get("/market/option-strikes?symbol=CRUDEOIL")
        assert strikes_res.status_code == 200
        assert strikes_res.json()["lot_size"] == 100

        opt_price_res = client.get("/market/option-price?symbol=CRUDEOIL&option_type=CE&strike=7500")
        assert opt_price_res.status_code == 200
        assert opt_price_res.json()["premium"] == 330.0
        assert opt_price_res.json()["lot_size"] == 100

        order_res = client.post(
            "/paper/order",
            json={
                "symbol": "CRUDEOIL",
                "instrument_type": "OPTION",
                "option_type": "CE",
                "strike_price": 7500.0,
                "expiry_date": "2027-01-15",
                "lot_size": 100,
                "contracts": 1,
                "side": "BUY",
            },
        )
        assert order_res.status_code == 200
        assert order_res.json()["entry_price"] == 330.0
        assert order_res.json()["remaining_cash"] == 967000.0
        close_res = client.post("/paper/close", json={"position_id": order_res.json()["position_id"], "exit_price": 360.0})
        assert close_res.status_code == 200
        assert close_res.json()["pnl_amount"] == 3000.0


def test_mcx_option_bsm_fallback_unit():
    """Verify get_mcx_option_strikes & get_mcx_option_quote cleanly fall back to BSM 'premium' for illiquid strikes."""
    import time
    from services.upstox_feed import UpstoxPublicFeed

    feed = UpstoxPublicFeed.get_instance()
    future_ms = int((time.time() + 14 * 86400) * 1000)
    fake_instruments = [
        {"asset_symbol": "CRUDEOIL", "instrument_type": "FUT", "trading_symbol": "CRUDEOIL FUT 18 DEC 26", "instrument_key": "MCX_FO|FUT1", "expiry": future_ms, "qty_multiplier": 100},
        {"asset_symbol": "CRUDEOIL", "instrument_type": "CE", "trading_symbol": "CRUDEOIL 7500 CE", "instrument_key": "MCX_FO|CE7500", "strike_price": 7500.0, "expiry": future_ms, "qty_multiplier": 100},
        {"asset_symbol": "CRUDEOIL", "instrument_type": "PE", "trading_symbol": "CRUDEOIL 7500 PE", "instrument_key": "MCX_FO|PE7500", "strike_price": 7500.0, "expiry": future_ms, "qty_multiplier": 100},
    ]

    with (
        patch.object(feed, "_get_mcx_instruments", return_value=fake_instruments),
        patch.object(feed, "fetch_live_quote", return_value={"ltp": 7510.0, "change_pts": 0.0, "change_pct": 0.0}),
        patch.object(feed, "_fetch_option_leg_quote", return_value={"ltp": 0.0, "change_pct": 0.0, "oi": 0, "is_live": False}),
    ):
        feed._mcx_oc_cache.clear()
        strikes = feed.get_mcx_option_strikes("CRUDEOIL", spot_price=7510.0)
        assert strikes["lot_size"] == 100
        assert len(strikes["strikes"]) == 1
        assert strikes["strikes"][0]["ce_premium"] > 0
        assert strikes["strikes"][0]["pe_premium"] > 0

        q = feed.get_mcx_option_quote("CRUDEOIL", 7500.0, "PE")
        assert q["ltp"] > 0
        assert q["source"].startswith("MCX BSM Estimate")







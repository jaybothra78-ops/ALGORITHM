"""
Zerodha Daily Session Generator CLI
Run this script or pass the redirected URL / request_token to generate your daily Kite access token.
"""
import sys
import urllib.parse
from dotenv import load_dotenv

load_dotenv()

from services.zerodha_service import ZerodhaKiteService

def main():
    service = ZerodhaKiteService.get_instance()
    print("=" * 60)
    print("ZERODHA KITE DAILY SESSION GENERATOR")
    print("=" * 60)
    print(f"API Key: {service.api_key}")
    print(f"API Secret: {'Configured' if service.api_secret else 'MISSING'}")
    print("-" * 60)

    login_url = service.get_login_url()
    print("1. Open this URL in your browser:")
    print(f"   {login_url}\n")
    print("2. Log in with your Zerodha credentials & TOTP/PIN.")
    print("3. After login, Zerodha redirects to: http://127.0.0.1:8000/api/mcx/zerodha/callback?request_token=XXXXX")
    print("-" * 60)

    if len(sys.argv) > 1:
        raw_input = sys.argv[1].strip()
    else:
        raw_input = input("Paste the redirected URL or request_token here: ").strip()

    if not raw_input:
        print("[ERROR] No input provided.")
        return

    # Extract request_token if full URL was pasted
    if "request_token=" in raw_input:
        parsed = urllib.parse.urlparse(raw_input)
        params = urllib.parse.parse_qs(parsed.query)
        req_token = params.get("request_token", [""])[0]
    else:
        req_token = raw_input

    if not req_token:
        print("[ERROR] Could not extract request_token.")
        return

    print(f"Exchanging request_token: {req_token}...")
    try:
        token = service.generate_session(req_token)
        print("\n[SUCCESS] Daily Access Token generated successfully!")
        print(f"Token: {token}")
        print("Saved to .env as KITE_ACCESS_TOKEN. Your MCX terminal is now streaming live data!")
    except Exception as exc:
        print(f"\n[ERROR] Failed to exchange token: {exc}")

if __name__ == "__main__":
    main()

"""
Zerodha Morning Login Helper
Run this once in the morning to authenticate your Zerodha Kite session for the day.
"""
import webbrowser
from services.zerodha_service import ZerodhaKiteService

def login():
    service = ZerodhaKiteService.get_instance()
    if not service.api_key or not service.api_secret:
        print("[!] Please set KITE_API_KEY and KITE_API_SECRET in your .env file first.")
        return

    login_url = service.get_login_url()
    print("=" * 60)
    print("🔐 ZERODHA KITE AUTHENTICATION")
    print("=" * 60)
    print("Opening your browser to log into Zerodha...")
    print(f"URL: {login_url}\n")
    webbrowser.open(login_url)

    print("After logging in, Zerodha will redirect to your redirect_url.")
    print("Copy the 'request_token=XXXXX' value from your browser's address bar.")
    request_token = input("\nPaste request_token here: ").strip()

    if request_token:
        try:
            token = service.generate_session(request_token)
            print("\n[SUCCESS] Connected to Zerodha Kite Connect!")
            print(f"Daily Access Token saved to .env: {token[:8]}...")
        except Exception as e:
            print(f"\n[ERROR] Failed to generate session: {e}")

if __name__ == "__main__":
    login()

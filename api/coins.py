# Server function: adds the CoinGecko key on the server, so visitors never see it
import os
import re
from http.server import BaseHTTPRequestHandler
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import Request, urlopen

API = "https://api.coingecko.com/api/v3/coins/"


def build_url(query):
    """Allow only the requests XedBoard makes. Return None for anything else."""
    params = {key: values[0] for key, values in parse_qs(query).items()}
    path = params.get("path", "")
    currency = params.get("vs_currency")
    if currency not in ("usd", "ngn"):
        return None
    if path == "markets":
        options = {"vs_currency": currency, "per_page": 100, "price_change_percentage": "7d"}
    elif re.fullmatch(r"[a-z0-9_-]+/ohlc", path) and params.get("days") in ("1", "7", "30"):
        options = {"vs_currency": currency, "days": params["days"]}
    else:
        return None
    if query != urlencode({**options, "path": path}):
        return None
    return f"{API}{path}?{urlencode(options)}"
    


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = build_url(urlparse(self.path).query)
        if url is None:
            return self.reply(400, b'{"error": "Bad request"}')

        headers = {"Accept": "application/json", "User-Agent": "XedBoard"}
        key = os.environ.get("COINGECKO_API_KEY")
        if key:
            headers["x-cg-demo-api-key"] = key

        try:
            with urlopen(Request(url, headers=headers), timeout=8) as response:
                self.reply(200, response.read())
        except HTTPError as error:
            self.reply(error.code, b'{"error": "CoinGecko request failed"}')
        except OSError:
            self.reply(502, b'{"error": "Could not reach CoinGecko"}')

    def reply(self, status, body):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        # Vercel shares a good answer between visitors for 60s, saving your quota
        self.send_header("Cache-Control", "s-maxage=60" if status == 200 else "no-store")
        self.end_headers()
        self.wfile.write(body)
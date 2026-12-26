# Server function: adds the CoinGecko key on the server, so visitors never see it
import os
import re
from http.server import BaseHTTPRequestHandler
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

API = "https://api.coingecko.com/api/v3/coins/"
MAX_QUERY_LEN = 256
MAX_RESPONSE_BYTES = 2 * 1024 * 1024  # 2 MiB safety cap
OHLC_PATH_RE = re.compile(r"[a-z0-9-]{1,64}/ohlc")


class NoRedirectHandler(HTTPRedirectHandler):
    """Prevent forwarding x-cg-demo-api-key across unexpected HTTP 3xx redirects."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = build_opener(NoRedirectHandler())


def build_url(query):
    """Allow only the requests XedBoard makes. Return None for anything else."""
    if not query or len(query) > MAX_QUERY_LEN:
        return None
    params = {key: values[0] for key, values in parse_qs(query).items()}
    path = params.get("path", "")
    currency = params.get("vs_currency")
    if currency not in ("usd", "ngn"):
        return None
    if path == "markets":
        options = {"vs_currency": currency, "per_page": 100, "price_change_percentage": "7d"}
    elif OHLC_PATH_RE.fullmatch(path) and params.get("days") in ("1", "7", "30"):
        options = {"vs_currency": currency, "days": params["days"]}
    else:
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
            with OPENER.open(Request(url, headers=headers), timeout=8) as response:
                body = response.read(MAX_RESPONSE_BYTES + 1)
                if len(body) > MAX_RESPONSE_BYTES:
                    return self.reply(502, b'{"error": "Upstream response too large"}')
                self.reply(200, body)
        except HTTPError as error:
            status = error.code if error.code in (404, 429) else 502
            self.reply(status, b'{"error": "CoinGecko request failed"}')
        except OSError:
            self.reply(502, b'{"error": "Could not reach CoinGecko"}')

    def reply(self, status, body):
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        # Vercel shares a good answer between visitors for 60s, saving your quota
        self.send_header("Cache-Control", "s-maxage=60" if status == 200 else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(body)

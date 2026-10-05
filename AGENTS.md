<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Strategy risk configuration is modeled explicitly in percent or points with RR, because backtests and paper execution must share exact user-defined thresholds.
- Strategies, settings and trade logs live in Lovable Cloud tables scoped per user by RLS, because dashboard data must persist across sessions and be readable by the server bot engine.
- Live bots run server-side in /api/public/worker/tick, called every minute by pg_cron with a secret from app_config; it acts only on closed candles and tracks position in the strategies row, because execution must not depend on an open browser tab.
- Delta requests tunnel through DELTA_PROXY_URL (authenticated HTTP CONNECT proxy, server secret) when set, else go direct, because Delta whitelists a fixed IP and the proxy must never be browser-configurable.
- Each user's Delta keys are AES-GCM encrypted with DELTA_ENC_KEY in delta_credentials (per env); encrypted columns are not client-readable and only server code decrypts, because bots trade unattended and keys must never return to the browser.
- The whitelist IP shown to users is detected live by /api/delta/gateway-ip (ipify through DELTA_PROXY_URL, cached ~10 min), because it must always match the real egress IP.
- Delta environment (prod vs testnet) is stored in user settings and selects base URLs, proxy (DELTA_TESTNET_PROXY_URL falls back to DELTA_PROXY_URL), because demo and real accounts need separate hosts, keys and whitelisted IPs.

- Strategy Builder uses a conversational agent (strategyAgentTurn) that compiles to strategySchema; backtest, paper and the worker share runBacktest/stopPriceAt, so new rule types must be added to the shared engine, never to one path only.
- proxyFetch supports both HTTP CONNECT and socks5:// proxy URLs, because the fixed-IP gateway provider may expose either.
- Strategies are bi-directional: entry/exit = long, shortEntry/shortExit = short; brackets are side-agnostic and inverted by stopPriceAt/targetPriceAt; worker stores direction in the sign of position_size. A position lock freezes entries/reversals while a trade is open (only brackets, or exit rules when no TP, close it), because live, paper and backtest must agree.
- Historical candle fetches retain the selected interval and cap unsupported intraday lookback windows; execution chart markers use a price/time-coordinate series primitive because built-in bar markers cannot sit at executed prices.

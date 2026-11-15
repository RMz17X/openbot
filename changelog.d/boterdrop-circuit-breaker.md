### Added

- Add Boterdrop solver client in `src/backend/boterdrop-client.ts` supporting configurable endpoint IP/URL via `solverUrl` parameter, `BOTERDROP_GATEWAY_URL`, `BOTERDROP_URL`, or `BOTERDROP_HOST`.
- Add `openbot_browser.solve_challenge` tool to solve Cloudflare Turnstile, Cloudflare challenge clearance, and AWS WAF tokens and automatically inject clearance cookies or form tokens into the tab session.
- Add Hard Circuit Breaker in `src/backend/browser-tab-operations.ts` to stop infinite clicking and typing loops on blocked, unsolved, or repeated challenge pages before resource exhaustion occurs.

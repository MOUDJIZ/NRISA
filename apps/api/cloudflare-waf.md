# Règles WAF, Turnstile et limitation de débit Cloudflare (Étape 1.5)

À configurer sur la zone Cloudflare (`staging` et `production`) en complément des garde-fous applicatifs dans `apps/api` :

1. **Règles WAF gérées**
   - Activer *Cloudflare Managed Ruleset* et *OWASP Core Ruleset*.
   - Bloquer les requêtes avec `Content-Length > 65536` sur `/v1/auth/*`.
   - Transmettre l'en-tête `X-Origin-Verify` (secret partagé `CLOUDFLARE_ORIGIN_SECRET`) via *Transform Rules* pour empêcher tout contournement direct de l'URL `.workers.dev`.

2. **Rate Limiting Cloudflare (Edge)**
   - `POST /v1/auth/login` : max 10 requêtes / minute par IP (`cf.edge.client_ip`), action *Managed Challenge* puis *Block* 15 min.
   - `POST /v1/auth/register` et `POST /v1/auth/resend-otp` : max 5 requêtes / 5 minutes par IP.
   - `POST /v1/auth/refresh` : max 30 requêtes / minute par IP.

3. **Cloudflare Turnstile**
   - Renseigner le secret `TURNSTILE_SECRET_KEY` via `wrangler secret put TURNSTILE_SECRET_KEY --env staging|production`.
   - En `staging` et `production`, `POST /v1/auth/register` (et la récupération en étape 1.6) refuse automatiquement toute requête sans jeton Turnstile valide.

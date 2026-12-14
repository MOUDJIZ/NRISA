# Tests de charge NRISA (Étape 11.2)

Deux niveaux complémentaires sont fournis pour valider la tenue en charge de l'API Cloudflare Workers + D1 + KV :

1. **Suite automatisée Vitest + Miniflare** ([load-performance.test.ts](../tests/load-performance.test.ts)) :
   - Exécutable partout (CI et poste local) sans dépendance externe :
     ```powershell
     npm.cmd --workspace=@nrisa/api run test:load
     ```
   - Vérifie les plans d'exécution SQL (`EXPLAIN QUERY PLAN`), la tenue en charge concurrente du catalogue, les pics de commandes physiques (sans survente ni corruption de solde), la latence du portefeuille sur un grand volume d'écritures, le cache KV des paramètres, les statistiques admin et la calibration CPU de `scrypt` / JWT HS256.

2. **Suite k6 réseau réelle** ([nrisa-load.k6.js](./nrisa-load.k6.js)) :
   - Cible l'API locale (`wrangler dev`), la préproduction (`staging`) ou la production.
   - Installation de k6 sur Windows : `winget install k6 --source winget` (ou `choco install k6`).
   - Exemples d'exécution :
     ```powershell
     # Profil smoke (validation rapide 10 VU / 30 s) sur API locale
     k6 run -e BASE_URL=http://127.0.0.1:8787 -e PROFILE=smoke apps/api/load-tests/nrisa-load.k6.js

     # Profil load (charge soutenue 50 VU) sur préproduction avec scénario authentifié
     k6 run -e BASE_URL=https://api-staging.nrisa.bf -e PROFILE=load `
       -e TEST_IDENTIFIER=+22670000001 -e TEST_PASSWORD=... `
       apps/api/load-tests/nrisa-load.k6.js

     # Profil spike (pic brutal catalogue + commandes)
     k6 run -e BASE_URL=https://api-staging.nrisa.bf -e PROFILE=spike `
       -e TEST_IDENTIFIER=+22670000001 -e TEST_PASSWORD=... `
       -e TEST_WALLET_PIN=7391 -e TEST_ADDRESS_ID=... -e TEST_PHYSICAL_DOC_ID=... `
       apps/api/load-tests/nrisa-load.k6.js
     ```

## Seuils SLO vérifiés par k6

| Métrique | Seuil |
| --- | --- |
| Taux d'erreurs HTTP (`http_req_failed`) | `< 1 %` |
| Catalogue (`nrisa_catalog_duration`) | `p(95) < 250 ms`, `p(99) < 600 ms` |
| Lectures authentifiées (`nrisa_auth_read_duration`) | `p(95) < 350 ms`, `p(99) < 800 ms` |
| Devis commande (`nrisa_order_quote_duration`) | `p(95) < 400 ms` |
| Création commande (`nrisa_order_create_duration`) | `p(95) < 650 ms` |
| Global API (`http_req_duration`) | `p(95) < 500 ms`, `p(99) < 1200 ms` |

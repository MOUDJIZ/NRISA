# NRISA — Plateforme de vente de documents

Monorepo officiel de la plateforme **NRISA** (documents physiques avec livraison suivie par GPS, et documents numériques par abonnement avec lecteur sécurisé).

## Architecture du dépôt

- `apps/api` : API unique **Cloudflare Workers** (TypeScript + Hono), base **D1**, stockage **R2**, cache **KV**, suivi temps réel **Durable Objects**. Tests via **Vitest** + **Miniflare**.
- `apps/admin` : Tableau de bord web d'administration **React + TypeScript** (déployé sur **Cloudflare Pages**). Tests via **Vitest** et **Playwright**.
- `apps/mobile` : Application mobile **Flutter** (Android, iOS, tablette) suivant le langage visuel Apple Human Interface Guidelines (Cupertino).

## Environnements

Trois environnements sont configurés dans `apps/api/wrangler.toml` :
1. `dev` (local / développement)
2. `staging` (préproduction — déploiement automatique CI)
3. `production`

Configuration par défaut au démarrage : **Burkina Faso (`BF`)**, devise **`XOF`**, langue **`fr`** (architecture multi-pays et multi-devises gérée depuis le centre de paramètres).

## Démarrage rapide en local

```bash
# 1. Installer les dépendances JS (API + Admin)
npm install

# 2. Appliquer les migrations D1 locales et charger les données de test
npm --workspace=@nrisa/api run db:migrate:local
npm --workspace=@nrisa/api run db:seed:local

# 3. Lancer l'API en local
npm run dev:api

# 4. Lancer le tableau de bord admin en local
npm run dev:admin

# 5. Lancer les tests
npm test
cd apps/mobile && flutter test
```

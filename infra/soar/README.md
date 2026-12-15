# NRISA — Architecture SOAR, Agent IA Sécurité (HITL) & Sauvegardes Chiffrées (Phase 4)

Ce dossier contient les **3 workflows n8n prêts à importer** ainsi que les règles de branchement avec l’API NRISA (Phase 3) et GitHub Actions.

## Architecture des 4 couches de sécurité

1. **Webhooks authentifiés HMAC-SHA256** : chaque webhook n8n exige un `Header Auth` ET vérifie la signature cryptographique `X-NRISA-Alert-Signature` (`v1=<hex>`) + l’horodatage anti-rejeu `X-NRISA-Alert-Timestamp` (`≤ 300 s`) + la structure stricte du JSON.
2. **Sas DLP & Anti-Prompt Injection (OWASP LLM)** : avant tout appel à Gemini, les données sensibles (e-mails, téléphones, JWT, tokens, mots de passe) sont masquées et le journal est encapsulé dans `<contenu_externe>...</contenu_externe>` avec un plafond strict de `1200` tokens.
3. **Défense réflexe automatique (Cloudflare WAF)** : toute IP publique déclenchant une rafale ou une attaque critique (webhook paiement forgé, CSRF, bruteforce PIN/Admin, contournement Workers.dev) est automatiquement bannie via l’API Cloudflare Firewall Access Rules, sauf si elle figure dans `NRISA_ADMIN_IP_ALLOWLIST` ou est une IP privée.
4. **Validation humaine obligatoire (*Human-in-the-Loop*)** : l’Agent IA ne modifie **jamais** le code seul. Il vous envoie son diagnostic sur Telegram avec deux liens signés HMAC (**Approuver PR** / **Rejeter**). Uniquement après votre approbation, GitHub Actions ouvre une **Draft Pull Request** contrôlée par toute la CI sécurité (`lint`, `typecheck`, `test:security`, `audit:deps:prod`, Gitleaks).

---

## Procédure d’installation (5 étapes)

1. **Configurer les variables d’environnement n8n** à partir de [`infra/soar/.env.example`](./.env.example).
2. **Importer les 3 fichiers JSON** dans n8n (*Workflows → Import from File*) :
   - [`n8n/01-nrisa-soar-anti-intrusion.json`](./n8n/01-nrisa-soar-anti-intrusion.json)
   - [`n8n/02-nrisa-agent-triage-hitl.json`](./n8n/02-nrisa-agent-triage-hitl.json)
   - [`n8n/03-nrisa-encrypted-backup.json`](./n8n/03-nrisa-encrypted-backup.json)
3. **Créer l’identifiant Header Auth dans n8n** sur les nœuds Webhook des workflows `01` et `02`, puis activer les 3 workflows.
4. **Relier NRISA Admin (Phase 3) à n8n** :
   - Ouvrez **NRISA Admin → Sécurité → Alertes Telegram, WhatsApp & SOAR**.
   - Activez **Webhook SOAR signé HMAC-SHA256**.
   - Saisissez l’URL HTTPS publique du workflow `01` (`https://n8n.votre-domaine.com/webhook/nrisa-soar`) et le même secret que `NRISA_SOAR_WEBHOOK_SECRET`.
   - Cliquez sur **Enregistrer**, puis **Tester Webhook SOAR** (vous devez recevoir `HTTP 202`).
5. **Vérifier le workflow GitHub Actions** [`.github/workflows/security-remediation.yml`](../../.github/workflows/security-remediation.yml) et configurer un *Fine-Grained Personal Access Token* GitHub (`GITHUB_SOAR_TOKEN`) limité uniquement au dépôt NRISA.

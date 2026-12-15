#!/usr/bin/env node
/**
 * Détecteur local anti-secrets exécuté par le crochet Git pre-commit (.githooks/pre-commit).
 * 1. Exécute `gitleaks protect --staged` si le binaire gitleaks est installé.
 * 2. Exécute systématiquement une analyse déterministe des fichiers et diffs indexés (staged)
 *    pour bloquer tout fichier sensible ou secret codé en dur avant le commit.
 */
import { execFileSync, spawnSync } from 'node:child_process';

const FORBIDDEN_FILE_PATTERNS = [
  { name: 'Fichier .env', regex: /(^|\/)\.env(\..+)?$/i, allow: /(^|\/)\.env\.example$/i },
  { name: 'Fichier .dev.vars', regex: /(^|\/)\.dev\.vars(\..+)?$/i, allow: /(^|\/)\.dev\.vars\.example$/i },
  { name: 'Clé ou certificat privé', regex: /\.(pem|key|p12|pfx|jks|keystore)$/i },
  { name: 'Base SQLite locale', regex: /\.(sqlite|sqlite3|db)$/i },
  { name: 'Dossier backups/', regex: /(^|\/)backups\//i },
  { name: 'Notes/scripts locaux hors dépôt', regex: /^(SCRIPT\.txt|Encien dis\.txt|1\.txt)$/i },
];

const ALLOWLIST_CONTENT_PATHS = [
  /^apps\/api\/\.dev\.vars\.example$/,
  /^apps\/api\/tests\/.*\.test\.ts$/,
  /^apps\/admin\/tests\/.*\.test\.tsx?$/,
  /^package-lock\.json$/,
  /^scripts\/pre-commit-secrets\.mjs$/,
];

const SECRET_RULES = [
  { name: 'Clé privée PEM', regex: /(?<!\/)-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----(?!\/)/ },
  { name: 'Clé AWS Access Key', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'Jeton GitHub', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { name: 'Clé Google API', regex: /\bAIza[0-9A-Za-z\-_]{35}\b/ },
  { name: 'Clé secrète Stripe live', regex: /\bsk_live_[0-9a-zA-Z]{24,}\b/ },
  { name: 'Jeton Slack', regex: /\bxox[baprs]-[0-9]{10,}-[0-9a-zA-Z-]{10,}\b/ },
  { name: 'Jeton Bot Telegram', regex: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/ },
  { name: 'URL Google Apps Script déployée', regex: /https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{25,}\/exec/ },
  {
    name: 'Secret / mot de passe codé en dur',
    regex: /\b(?:JWT_ACCESS_SECRET|JWT_REFRESH_SECRET|ADMIN_TOTP_SECRET|DOCS_ENCRYPTION_SECRET|READER_LINK_SECRET|PAYMENT_WEBHOOK_SECRET|CLOUDFLARE_API_TOKEN|TELEGRAM_BOT_TOKEN|WHATSAPP_ACCESS_TOKEN)\s*[:=]\s*["']?(?!dev-only-|votre_|REPLACE_WITH_|changeme|test-|example|\$\{\{)([A-Za-z0-9+/=_-]{20,})["']?/,
  },
];

function runGitleaksIfAvailable() {
  const probe = spawnSync('gitleaks', ['version'], { stdio: 'ignore' });
  if (probe.error || probe.status !== 0) {
    return;
  }
  const result = spawnSync(
    'gitleaks',
    ['protect', '--staged', '--config', '.gitleaks.toml', '--redact'],
    { stdio: 'inherit' },
  );
  if (result.status !== 0) {
    console.error('\n[pre-commit] Bloqué par Gitleaks : un secret a été détecté dans les fichiers indexés.');
    process.exit(result.status ?? 1);
  }
}

function getStagedFiles() {
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
    encoding: 'utf8',
  });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function getStagedAddedLines(filePath) {
  const diff = execFileSync('git', ['diff', '--cached', '-U0', '--', filePath], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  const added = [];
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++') || !line.startsWith('+')) continue;
    added.push(line.slice(1));
  }
  return added;
}

function main() {
  runGitleaksIfAvailable();

  const stagedFiles = getStagedFiles();
  if (stagedFiles.length === 0) {
    process.exit(0);
  }

  const findings = [];

  for (const file of stagedFiles) {
    for (const rule of FORBIDDEN_FILE_PATTERNS) {
      if (rule.regex.test(file) && (!rule.allow || !rule.allow.test(file))) {
        findings.push(`[Fichier interdit] ${file} (${rule.name})`);
      }
    }

    if (ALLOWLIST_CONTENT_PATHS.some((rx) => rx.test(file))) {
      continue;
    }

    let addedLines = [];
    try {
      addedLines = getStagedAddedLines(file);
    } catch {
      continue;
    }

    for (const line of addedLines) {
      for (const rule of SECRET_RULES) {
        if (rule.regex.test(line)) {
          findings.push(`[Secret détecté] ${file} -> ${rule.name}`);
          break;
        }
      }
    }
  }

  if (findings.length > 0) {
    console.error('\n[pre-commit] Commit bloqué par le garde-fou anti-secrets NRISA :');
    for (const f of findings) {
      console.error(`  - ${f}`);
    }
    console.error('\nRetirez les secrets/fichiers sensibles de la zone de staging avant de commiter.');
    process.exit(1);
  }
}

main();

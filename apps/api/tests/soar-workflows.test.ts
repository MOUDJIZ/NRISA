import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signSoarWebhookPayload } from '../src/lib/security-alert-dispatcher';

interface N8nNode {
  id: string;
  name: string;
  type: string;
  parameters?: Record<string, unknown>;
}

interface N8nWorkflow {
  name: string;
  active: boolean;
  nodes: N8nNode[];
  connections: Record<string, unknown>;
}

const REPO_ROOT = resolve(__dirname, '../../..');

function loadWorkflow(fileName: string): N8nWorkflow {
  const fullPath = resolve(REPO_ROOT, 'infra/soar/n8n', fileName);
  const raw = readFileSync(fullPath, 'utf8');
  return JSON.parse(raw) as N8nWorkflow;
}

describe('Phase 4 — Validation sécurité & conformité des workflows SOAR n8n et GitHub Actions', () => {
  const workflowFiles = [
    '01-nrisa-soar-anti-intrusion.json',
    '02-nrisa-agent-triage-hitl.json',
    '03-nrisa-encrypted-backup.json',
  ];

  it('valide le schéma JSON, les connexions et l’absence totale de secrets en dur dans tous les workflows', () => {
    const secretLikePatterns = [
      /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/,
      /\bAIza[0-9A-Za-z\-_]{35}\b/,
      /\bghp_[A-Za-z0-9]{36,}\b/,
      /\bsk_live_[A-Za-z0-9]{24,}\b/,
      /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/,
    ];

    for (const file of workflowFiles) {
      const fullPath = resolve(REPO_ROOT, 'infra/soar/n8n', file);
      const raw = readFileSync(fullPath, 'utf8');
      for (const rx of secretLikePatterns) {
        expect(rx.test(raw)).toBe(false);
      }

      const wf = JSON.parse(raw) as N8nWorkflow;
      expect(wf.active).toBe(false);
      expect(Array.isArray(wf.nodes)).toBe(true);
      expect(wf.nodes.length).toBeGreaterThanOrEqual(5);

      const nodeNames = new Set(wf.nodes.map((n) => n.name));
      for (const sourceName of Object.keys(wf.connections)) {
        expect(nodeNames.has(sourceName)).toBe(true);
      }

      // Tous les nœuds Webhook doivent exiger une authentification
      for (const node of wf.nodes) {
        if (node.type === 'n8n-nodes-base.webhook') {
          expect(node.parameters?.authentication).toBe('headerAuth');
        }
      }
    }

    const envExample = readFileSync(resolve(REPO_ROOT, 'infra/soar/.env.example'), 'utf8');
    expect(envExample).toContain('NRISA_SOAR_WEBHOOK_SECRET=');
    expect(envExample).toContain('CLOUDFLARE_WAF_API_TOKEN=');
    expect(envExample).toContain('BACKUP_ENCRYPTION_KEY=');
    expect(envExample).toContain('GEMINI_API_KEY=');
  });

  it('garantit la compatibilité cryptographique HMAC-SHA256 exacte entre NRISA Phase 3 et le Workflow 01 SOAR', async () => {
    const wf1 = loadWorkflow('01-nrisa-soar-anti-intrusion.json');
    const verifierNode = wf1.nodes.find((n) => n.id === 'verify-hmac-and-schema');
    expect(verifierNode).toBeDefined();

    const jsCode = String(verifierNode?.parameters?.jsCode ?? '');
    expect(jsCode).toContain('timingSafeEqual');
    expect(jsCode).toContain('x-nrisa-alert-signature');
    expect(jsCode).toContain('x-nrisa-alert-timestamp');
    expect(jsCode).toContain('NRISA_ADMIN_IP_ALLOWLIST');
    expect(jsCode).toContain('isPrivateIp');

    // Vérifie que la signature générée par Phase 3 correspond exactement à l'algo du Workflow 01
    const secret = 'test-soar-hmac-secret-minimum-32-chars';
    const tsSec = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({
      schemaVersion: '1.0',
      eventType: 'payment_webhook_invalid_signature',
      severity: 'critical',
      surface: 'payments',
      ipAddress: '198.51.100.88',
      occurrencesInWindow: 1,
      burstEscalated: false,
    });

    const nrisaSig = await signSoarWebhookPayload(secret, tsSec, body);
    const n8nExpected = `v1=${createHmac('sha256', secret).update(`${tsSec}.${body}`).digest('hex')}`;
    expect(timingSafeEqual(Buffer.from(nrisaSig), Buffer.from(n8nExpected))).toBe(true);

    // Vérifie présence du nœud de bannissement Cloudflare WAF
    const wafNode = wf1.nodes.find((n) => n.id === 'cloudflare-waf-ban');
    expect(wafNode).toBeDefined();
    expect(String(wafNode?.parameters?.url)).toContain('/firewall/access_rules/rules');
  });

  it('impose DLP, balises <contenu_externe>, plafond maxOutputTokens et validation humaine (Wait HITL) sur le Workflow 02', () => {
    const wf2 = loadWorkflow('02-nrisa-agent-triage-hitl.json');
    const dlpNode = wf2.nodes.find((n) => n.id === 'verify-and-dlp');
    const validatorNode = wf2.nodes.find((n) => n.id === 'zero-trust-output-validator');
    const waitNode = wf2.nodes.find((n) => n.id === 'wait-human-approval');
    const verifyHumanNode = wf2.nodes.find((n) => n.id === 'verify-human-signature');

    expect(dlpNode).toBeDefined();
    expect(validatorNode).toBeDefined();
    expect(waitNode?.type).toBe('n8n-nodes-base.wait');
    expect(verifyHumanNode).toBeDefined();

    const dlpCode = String(dlpNode?.parameters?.jsCode ?? '');
    expect(dlpCode).toContain('<contenu_externe>');
    expect(dlpCode).toContain('</contenu_externe>');
    expect(dlpCode).toContain('maxOutputTokens: 1200');
    expect(dlpCode).toContain('[JWT_REDACTED]');
    expect(dlpCode).toContain('[PHONE_REDACTED]');

    const validatorCode = String(validatorNode?.parameters?.jsCode ?? '');
    expect(validatorCode).toContain('stripHtml');
    expect(validatorCode).toContain('safePathRx');
    expect(validatorCode).toContain('approveSig');

    const verifyHumanCode = String(verifyHumanNode?.parameters?.jsCode ?? '');
    expect(verifyHumanCode).toContain('timingSafeEqual');
  });

  it('vérifie la sauvegarde chiffrée quotidienne AES-256-GCM + SHA-256 (Workflow 03) et le workflow CI de remédiation', () => {
    const wf3 = loadWorkflow('03-nrisa-encrypted-backup.json');
    const cronNode = wf3.nodes.find((n) => n.type === 'n8n-nodes-base.scheduleTrigger');
    const encryptNode = wf3.nodes.find((n) => n.id === 'compress-and-encrypt-aes256');
    const okNotify = wf3.nodes.find((n) => n.id === 'notify-backup-ok');
    const failNotify = wf3.nodes.find((n) => n.id === 'notify-backup-failed');

    expect(cronNode).toBeDefined();
    expect(encryptNode).toBeDefined();
    expect(okNotify).toBeDefined();
    expect(failNotify).toBeDefined();

    const encCode = String(encryptNode?.parameters?.jsCode ?? '');
    expect(encCode).toContain('aes-256-gcm');
    expect(encCode).toContain('gzipSync');
    expect(encCode).toContain("createHash('sha256')");
    expect(encCode).toContain('BACKUP_ENCRYPTION_KEY');

    // Workflow GitHub Actions de remédiation : Draft PR uniquement, jamais push direct sur main
    const ghWorkflow = readFileSync(
      resolve(REPO_ROOT, '.github/workflows/security-remediation.yml'),
      'utf8',
    );
    expect(ghWorkflow).toContain('nrisa-security-remediation');
    expect(ghWorkflow).toContain('npm run test:security');
    expect(ghWorkflow).toContain('gitleaks/gitleaks-action');
    expect(ghWorkflow).toContain('--draft');
    expect(ghWorkflow).not.toContain('git push origin main');
  });
});

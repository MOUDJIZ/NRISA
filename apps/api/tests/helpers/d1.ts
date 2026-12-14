import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Découpe un fichier SQL en instructions individuelles (compatible triggers BEGIN...END
 * et chaînes littérales), puis les exécute sur D1 Miniflare.
 */
export function splitSqlStatements(sql: string): string[] {
  const cleaned = sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');

  const statements: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inTriggerBlock = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i] ?? '';
    const prev = i > 0 ? cleaned[i - 1] : '';

    if (ch === "'" && prev !== '\\') {
      if (inSingleQuote && cleaned[i + 1] === "'") {
        current += "''";
        i++;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }

    if (!inSingleQuote) {
      const upperLookahead = cleaned.slice(i).toUpperCase();
      if (/^BEGIN\b/.test(upperLookahead)) {
        inTriggerBlock = true;
      } else if (inTriggerBlock && /^END\s*;/.test(upperLookahead)) {
        const match = /^END\s*;/i.exec(cleaned.slice(i));
        if (match) {
          current += match[0];
          i += match[0].length - 1;
          inTriggerBlock = false;
          const trimmed = current.trim();
          if (trimmed) statements.push(trimmed);
          current = '';
          continue;
        }
      }

      if (ch === ';' && !inTriggerBlock) {
        current += ch;
        const trimmed = current.trim();
        if (trimmed) statements.push(trimmed);
        current = '';
        continue;
      }
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

export async function applySqlFile(db: D1Database, filePath: string): Promise<void> {
  const raw = readFileSync(filePath, 'utf-8');
  const statements = splitSqlStatements(raw)
    .map((stmt) => stmt.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (statements.length === 0) return;
  await db.exec(statements.join('\n'));
}

export async function applyAllMigrations(db: D1Database, migrationsDir: string): Promise<void> {
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    await applySqlFile(db, join(migrationsDir, file));
  }
}

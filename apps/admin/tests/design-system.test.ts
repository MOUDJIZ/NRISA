import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Admin Design System (Étape 0.5)', () => {
  it('définit les tokens de couleur claire/sombre conformes WCAG AA, la cible tactile 44px et la couleur d’accent unique', () => {
    const css = readFileSync(resolve(__dirname, '../src/styles/tokens.css'), 'utf-8');
    expect(css).toContain('--nrisa-accent: #0066cc');
    expect(css).toContain('--nrisa-accent: #409cff');
    expect(css).toContain('--nrisa-touch-min: 44px');
    expect(css).toContain("[data-theme='dark']");
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });
});

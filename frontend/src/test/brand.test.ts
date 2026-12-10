import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const tokens = readFileSync(join(__dirname, '../styles/tokens.css'), 'utf8');
const token = (name: string) => {
  const value = tokens.match(new RegExp('--' + name + ':\\s*(#[0-9a-f]{6})', 'i'))?.[1];
  if (!value) throw new Error('Missing brand token: ' + name);
  return value;
};
function luminance(hex: string) {
  const rgb = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return rgb[0]! * .2126 + rgb[1]! * .7152 + rgb[2]! * .0722;
}
const contrast = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);

describe('approved Zoiko Pay brand', () => {
  it('uses light surfaces and navy/green brand accents', () => {
    expect(tokens).toContain('color-scheme: light');
    expect(token('navy')).toBe('#031b36');
    expect(token('brand')).toBe('#008333');
    expect(token('surface-1')).toBe('#ffffff');
  });
  it('keeps body, secondary and muted text readable on white and page surfaces', () => {
    for (const foreground of ['text', 'text-2', 'text-3']) for (const background of ['surface-1', 'bg']) {
      expect(contrast(token(foreground), token(background)), foreground + '/' + background).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(token('brand'), token('white'))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('Zoiko Pay sign-in theme (Keycloak) uses the same approved palette', () => {
  const css = readFileSync(join(__dirname, '../../../deploy/compose/keycloak/themes/zoikopay/login/resources/css/zoikopay.css'), 'utf8');
  const themeToken = (name: string) => {
    const value = css.match(new RegExp('--zp-' + name + ':\\s*(#[0-9a-f]{6})', 'i'))?.[1];
    if (!value) throw new Error('Missing theme token: --zp-' + name);
    return value.toLowerCase();
  };
  it('copies the brand tokens exactly', () => {
    for (const name of ['navy', 'brand', 'bg', 'surface-1', 'text', 'text-2', 'text-3', 'red']) expect(themeToken(name), name).toBe(token(name).toLowerCase());
  });
  it('keeps text, buttons and errors readable (WCAG 2.2 AA)', () => {
    for (const fg of ['text', 'text-2']) expect(contrast(themeToken(fg), themeToken('surface-1')), fg).toBeGreaterThanOrEqual(4.5);
    expect(contrast(themeToken('brand'), '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(themeToken('red'), themeToken('surface-1'))).toBeGreaterThanOrEqual(4.5);
    // Field borders are user-interface boundaries: at least 3:1 (WCAG 1.4.11).
    expect(css).toMatch(/\.zp-input\s*\{[^}]*border:[^;]*var\(--zp-text-3\)/);
    expect(contrast(themeToken('text-3'), themeToken('surface-1'))).toBeGreaterThanOrEqual(3);
  });
  it('shows keyboard focus, honours reduced motion and keeps targets at least 44px tall', () => {
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(css).toMatch(/\.zp-button\s*\{[^}]*min-height:\s*44px/);
    expect(css).toMatch(/\.zp-input\s*\{[^}]*min-height:\s*44px/);
  });
});

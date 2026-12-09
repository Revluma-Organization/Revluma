import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

// The static sign-in pages (Frontend/auth) send a merchant back to the
// dashboard page they came from, for example the Shopify install link that
// lands on /dashboard/integrations?shop=..., instead of always the overview.
const client = readFileSync('../assets/js/auth-client.js', 'utf8');
const page = (name: string) => readFileSync(`../auth/${name}.html`, 'utf8');
const INSTALL = '/dashboard/integrations?shop=matsilver-se.myshopify.com&hmac=abc&timestamp=1';

let dom: JSDOM;
type Win = typeof dom.window & { revlumaAuth: Record<string, (...args: unknown[]) => unknown> };

function load(search = '', name = 'login'): Win {
  dom = new JSDOM(page(name), { url: `https://getrevluma.com/auth/${name}.html${search}`, runScripts: 'outside-only' });
  const win = dom.window as unknown as Win;
  win.eval(client);
  return win;
}

afterEach(() => { dom?.window.close(); });

describe('return path through sign-up, sign-in and onboarding', () => {
  it('remembers a dashboard install link and returns there after onboarding, skipping the plan page', () => {
    const win = load(`?next=${encodeURIComponent(INSTALL)}`);
    expect(win.sessionStorage.getItem('rv-next')).toBe(INSTALL);
    expect(win.revlumaAuth.pendingInstallShop()).toBe('matsilver-se.myshopify.com');
    // New account: onboarding first, and the link is kept for afterwards.
    expect(win.revlumaAuth.destinationAfterSignIn({ onboarding_completed: false })).toBe('/auth/onboarding.html');
    expect(win.revlumaAuth.pendingNext()).toBe(INSTALL);
    expect(win.revlumaAuth.destinationAfterOnboarding()).toBe(INSTALL);
    // Used once: a later onboarding opens the Shopify integration setup directly.
    expect(win.revlumaAuth.destinationAfterOnboarding()).toBe('/dashboard/integrations');
  });

  it('sends a returning merchant straight back to the link after sign-in', () => {
    const win = load(`?next=${encodeURIComponent(INSTALL)}`);
    expect(win.revlumaAuth.destinationAfterSignIn({ onboarding_completed: true })).toBe(INSTALL);
    expect(win.revlumaAuth.destinationAfterSignIn({ onboarding_completed: true })).toBe('/dashboard/overview');
  });

  it('keeps the link across pages in the same tab (login -> signup -> verify -> login)', () => {
    load(`?next=${encodeURIComponent(INSTALL)}`);
    const stored = dom.window.sessionStorage.getItem('rv-next');
    dom.window.close();
    dom = new JSDOM(page('signup'), { url: 'https://getrevluma.com/auth/signup.html', runScripts: 'outside-only' });
    dom.window.sessionStorage.setItem('rv-next', stored!);
    const win = dom.window as unknown as Win;
    win.eval(client);
    expect(win.revlumaAuth.pendingNext()).toBe(INSTALL);
  });

  it.each([
    'https://evil.example/dashboard/overview',
    '//evil.example/dashboard/overview',
    '/auth/choose-plan.html',
    '/\\evil.example',
    'javascript:alert(1)',
    '/dashboard',
  ])('never accepts %s as a return path', (next) => {
    const win = load(`?next=${encodeURIComponent(next)}`);
    expect(win.sessionStorage.getItem('rv-next')).toBeNull();
    expect(win.revlumaAuth.destinationAfterSignIn({ onboarding_completed: true })).toBe('/dashboard/overview');
    expect(win.revlumaAuth.destinationAfterOnboarding()).toBe('/dashboard/integrations');
  });

  it('carries scanned shop & scan_id across signup -> verify -> login -> onboarding -> /dashboard/integrations', () => {
    const win = load('?shop=casa-carlini.myshopify.com&scan_id=casa-carlini-ab12cd34', 'signup');
    expect(win.sessionStorage.getItem('revluma_scanned_shop')).toBe('casa-carlini.myshopify.com');
    expect(win.sessionStorage.getItem('revluma_scan_id')).toBe('casa-carlini-ab12cd34');
    expect(win.revlumaAuth.withScanContext('verifyemail.html')).toBe(
      'verifyemail.html?shop=casa-carlini.myshopify.com&scan_id=casa-carlini-ab12cd34',
    );
    expect(win.revlumaAuth.destinationAfterSignIn({ onboarding_completed: false })).toBe(
      '/auth/onboarding.html?shop=casa-carlini.myshopify.com&scan_id=casa-carlini-ab12cd34',
    );
    expect(win.revlumaAuth.destinationAfterOnboarding()).toBe(
      '/dashboard/integrations?shop=casa-carlini.myshopify.com&scan_id=casa-carlini-ab12cd34',
    );
    expect(win.revlumaAuth.destinationAfterSignIn({ onboarding_completed: true })).toBe(
      '/dashboard/integrations?shop=casa-carlini.myshopify.com&scan_id=casa-carlini-ab12cd34',
    );
  });

  it('rejects XSS/invalid shop and sample scan_id in scan context helpers', () => {
    const win = load('?shop=<img src=x>.myshopify.com&scan_id=sample-storefront-audit', 'signup');
    expect(win.revlumaAuth.pendingScannedShop()).toBeNull();
    expect(win.revlumaAuth.pendingScanId()).toBeNull();
    expect(win.revlumaAuth.destinationAfterOnboarding()).toBe('/dashboard/integrations');
  });

  it('ignores a tampered stored value', () => {
    const win = load();
    win.sessionStorage.setItem('rv-next', 'https://evil.example/');
    expect(win.revlumaAuth.pendingNext()).toBeNull();
    expect(win.revlumaAuth.destinationAfterSignIn({ onboarding_completed: true })).toBe('/dashboard/overview');
  });

  it('only names a real *.myshopify.com store in the install notice', () => {
    const win = load(`?next=${encodeURIComponent('/dashboard/integrations?shop=<img src=x>.myshopify.com')}`);
    expect(win.revlumaAuth.pendingInstallShop()).toBeNull();
    win.revlumaAuth.showInstallNotice(win.document.querySelector('.card'), 'signup.html');
    expect(win.document.getElementById('rvInstallNotice')).toBeNull();
  });

  it('explains the sign-in step to a merchant connecting a store', () => {
    const win = load(`?next=${encodeURIComponent(INSTALL)}`);
    win.revlumaAuth.showInstallNotice(win.document.querySelector('.card'), 'signup.html');
    const notice = win.document.getElementById('rvInstallNotice')!;
    expect(notice.textContent).toContain('Connecting matsilver-se.myshopify.com');
    expect(notice.querySelector('a')!.getAttribute('href')).toBe('signup.html');
  });

  it('pages use the return path', () => {
    expect(page('onboarding')).toContain('auth.destinationAfterOnboarding()');
    expect(page('onboarding')).not.toContain("const next = () => { window.location.href = '/auth/choose-plan.html'; };");
    for (const name of ['login', 'signup']) {
      expect(page(name)).toContain('window.revlumaAuth.showInstallNotice(');
      expect(page(name)).toContain("const toSetup = destination.startsWith('/auth/');");
    }
  });
});

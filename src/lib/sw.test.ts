/** public/sw.js: an open page looking for a newer build must reach the network; the app still opens offline. */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';

const SITE = 'https://example.test/Alnawras-POS/';
const handlers: Record<string, (e: any) => void> = {};
const saved = new Map<string, string>([[`/Alnawras-POS/index.html`, 'saved page'], [`/Alnawras-POS/assets/a.js`, 'saved script']]);
const put = vi.fn();
const caches = {
  match: async (r: any) => saved.get(new URL(r.url ?? r, SITE).pathname),
  open: async () => ({ put }),
};
const network = vi.fn();
new Function('self', 'caches', 'fetch', readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'))(
  { location: { href: `${SITE}sw.js`, origin: 'https://example.test' }, addEventListener: (n: string, f: any) => { handlers[n] = f; } }, caches, network);

/** What the worker answers; undefined = it stays out and the browser asks the network. */
const ask = (path: string, mode = 'cors'): Promise<any> | undefined => {
  let answer: Promise<any> | undefined;
  handlers.fetch({ request: { method: 'GET', url: SITE + path, mode }, respondWith: (p: any) => { answer = p; } });
  return answer;
};

describe('service worker', () => {
  it('the update check (a fetch of index.html) goes to the network and is not saved', () => {
    expect(ask('index.html')).toBeUndefined();
    expect(put).not.toHaveBeenCalled();
  });

  it('an error page is never saved as the app: the saved page shows, or the error when nothing is saved', async () => {
    const error = { ok: false, status: 503, clone: () => error };
    network.mockResolvedValue(error);
    expect(await ask('', 'navigate')).toBe('saved page');
    const page = saved.get('/Alnawras-POS/index.html')!;
    saved.delete('/Alnawras-POS/index.html');
    expect(await ask('', 'navigate')).toBe(error);
    saved.set('/Alnawras-POS/index.html', page);
    expect(put).not.toHaveBeenCalled();
    const good = { ok: true, clone: () => 'copy' };
    network.mockResolvedValue(good);
    expect(await ask('', 'navigate')).toBe(good);
    await Promise.resolve();
    expect(put).toHaveBeenCalledWith('/Alnawras-POS/index.html', 'copy');
  });

  it('offline, opening the app still gives the saved page, and its files come from the device', async () => {
    network.mockRejectedValue(new TypeError('offline'));
    expect(await ask('', 'navigate')).toBe('saved page');
    expect(await ask('index.html', 'navigate')).toBe('saved page');
    expect(await ask('assets/a.js')).toBe('saved script');
  });
});

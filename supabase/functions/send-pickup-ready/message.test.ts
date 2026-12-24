import { describe, it, expect } from 'vitest';
import { buildReadyMessage, senderName } from './message';

const order = { customer_name: 'Ali', bill_number: '1042' };
/** What a mail app shows for an encoded From name. */
const decode = (name: string) => new TextDecoder().decode(Uint8Array.from(
  [...name.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map(m => atob(m[1])).join(''), c => c.charCodeAt(0)));

describe('pickup ready email', () => {
  it('names the restaurant in the sender, the HTML and the text', () => {
    const m = buildReadyMessage("Ali's Kitchen & Grill", order);
    expect(m.fromName).toBe(`"Ali's Kitchen & Grill"`);
    expect(m.subject).toBe('Your pickup order #1042 is READY');
    expect(m.content).toContain("Hi Ali, your pickup order #1042 at Ali's Kitchen & Grill is now READY.");
    expect(m.html).toContain('at <b>Ali&#39;s Kitchen &#38; Grill</b> is now');
    expect(m.html).toContain('ordering with Ali&#39;s Kitchen &#38; Grill.');
  });

  it('escapes HTML in every value', () => {
    const m = buildReadyMessage('<img src=x>', { customer_name: '<b>x</b>', bill_number: '<i>' });
    expect(m.html).not.toMatch(/<img|<b>x|<i>/);
    expect(m.html).toContain('&#60;img src&#61;x&#62;');
  });

  it('a name cannot add a header or another address', () => {
    const name = senderName('Evil"\r\nBcc: a@b.co\0, <boss@bank.com>\u202e =?utf-8?Q?x?=');
    expect(name.slice(1, -1)).not.toMatch(/["\\<>@,;:=\r\n\0\u202e]/);
    expect(name).toBe('"Evil Bcc a b.co boss bank.com ?utf-8?Q?x?"');
    expect(senderName('مطعم\r\nBcc: a@b.co')).toMatch(/^[\x20-\x7e]+$/);
  });

  it('encodes an Arabic name as short ASCII words that decode back', () => {
    const arabic = 'مطعم ومشاوي النوارس الذهبية للمأكولات';
    const m = buildReadyMessage(arabic, order);
    expect(decode(m.fromName)).toBe(arabic);
    expect(m.fromName).toMatch(/^(=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= ?)+$/);
    expect(m.fromName.split(' ').every(w => w.length <= 75)).toBe(true);
    expect(m.content).toContain(` at ${arabic} is now READY.`);
    expect(m.html).toContain('<b>&#1605;&#1591;&#1593;&#1605; ');
  });

  it('stays neutral without a restaurant name', () => {
    for (const none of [undefined, null, '', '  ']) {
      const m = buildReadyMessage(none, order);
      expect(m.fromName).toBe('"Pickup order"');
      expect(m.content).toContain('your pickup order #1042 is now READY.');
      expect(m.html).toContain('Your pickup order #1042 is now <b>READY</b>.');
      expect(m.html).toContain('Thank you for your order.');
    }
  });

  it('leaves out a missing bill number and guest name', () => {
    const m = buildReadyMessage('Grill', {});
    expect(m.subject).toBe('Your pickup order is READY');
    expect(m.content).toMatch(/^Hi there, your pickup order at Grill is now READY\./);
  });
});

// Builds the "order is ready" email. No Deno imports, so vitest can test it.

// Non-ASCII goes in as numeric entities: denomailer 1.6.0 can garble the last characters of a non-ASCII body.
function escapeHtml(v: unknown): string {
  return String(v ?? "").replace(/[&<>"'=]|[^\x20-\x7e]/gu, (c) => `&#${c.codePointAt(0)};`);
}

/** Display name for the From header, ASCII only: a quoted string, or RFC 2047 encoded words. */
export function senderName(businessName: string): string {
  const clean = businessName.replace(/[\p{C}\s"\\<>@,;:=]+/gu, " ").trim();
  const name = [...clean].slice(0, 60).join("") || "Pickup order";
  if (/^[\x20-\x7e]+$/.test(name)) return `"${name}"`;
  // 11 characters are at most 44 bytes, which keeps each word under the 75-character limit.
  return name.match(/.{1,11}/gu)!
    .map((part) => `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(part)))}?=`).join(" ");
}

export function buildReadyMessage(
  businessName: unknown,
  order: { customer_name?: unknown; bill_number?: unknown },
) {
  const business = String(businessName ?? "").trim();
  const guest = order.customer_name ? String(order.customer_name) : "there";
  const billRef = order.bill_number ? ` #${order.bill_number}` : "";
  const safeBusiness = escapeHtml(business);

  return {
    fromName: senderName(business),
    subject: `Your pickup order${billRef} is READY`,
    content: `Hi ${guest}, your pickup order${billRef}${business && ` at ${business}`} is now READY. You may arrange Grab Express, Lalamove, or collect it yourself.`,
    html: `
      <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#222">
        <h2 style="color:#f97316;margin:0 0 8px">Your order is READY 🎉</h2>
        <p>Hi ${escapeHtml(guest)},</p>
        <p>Your pickup order${escapeHtml(billRef)}${business && ` at <b>${safeBusiness}</b>`} is now <b>READY</b>.</p>
        <p>You may now arrange <b>Grab Express</b>, <b>Lalamove</b>, or collect it yourself.</p>
        <p style="color:#888;font-size:12px;margin-top:24px">${business ? `Thank you for ordering with ${safeBusiness}.` : "Thank you for your order."}</p>
      </div>`,
  };
}

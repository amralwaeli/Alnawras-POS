// Draws the JSON sent by src/app/services/CustomerDisplay.ts; amounts arrive already formatted.
const $ = (id) => document.getElementById(id);
let session;

function el(tag, className, text) {
  const e = document.createElement(tag);
  e.className = className;
  e.textContent = text;
  return e;
}

// The box shows only while its picture is loaded; one that failed is tried again next time.
function picture(img, box) {
  img.onload = () => { box.hidden = false; };
  img.onerror = () => { box.hidden = true; img.removeAttribute('src'); };
  return (url) => {
    if ((img.getAttribute('src') || '') === (url || '')) return;
    box.hidden = true;
    if (url) img.src = url; else img.removeAttribute('src');
  };
}
const setLogo = picture($('logo'), $('logo'));
const setQr = picture($('qrImage'), $('qr'));

// Customers may have no touch: the list always shows its latest items.
const toEnd = () => { $('items').scrollTop = $('items').scrollHeight; };
new ResizeObserver(toEnd).observe($('items'));

window.showCustomer = (json) => {
  const d = JSON.parse(json);
  // The app was restarted, maybe with a new release: load this page again (the app then sends the data again).
  if (session && d.session !== session) { location.reload(); return; }
  session = d.session;

  for (const id of ['welcome', 'bill', 'paid']) $(id).hidden = id !== d.screen;
  $('to').textContent = d.name ? 'Welcome to' : '';
  $('name').textContent = d.name || 'Welcome';
  setLogo(d.logo);
  setQr(d.qr);

  $('items').replaceChildren(...(d.items || []).map((i) => {
    const li = document.createElement('li');
    const name = el('span', 'item', i.name);
    name.dir = 'auto';
    li.append(el('span', 'qty', `${i.qty}×`), name, el('span', 'price', i.price));
    return li;
  }));
  $('rows').replaceChildren(...(d.rows || []).map((r) => {
    const row = document.createElement('div');
    const label = el('span', '', r.label);
    label.dir = 'auto';
    row.append(label, el('span', 'price', r.value));
    return row;
  }));
  $('total').textContent = d.total || '';
  $('changeAmount').textContent = d.change || '';
  $('change').hidden = !d.change;
  toEnd();
};

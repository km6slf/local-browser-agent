// Harbor & Pine General Store – shared catalog and cart helpers.
// Deterministic: no randomness, no network. Cart persists in localStorage under "cart"
// as a JSON array of {"id": "...", "qty": n}. Orders persist under "orders".
(function () {
  'use strict';

  var PRODUCTS = [
    { id: 'sku-101', name: 'Trail Water Bottle', color: 'Blue', price: 12.99, desc: 'Leak-proof 750 ml stainless steel bottle with a carry loop.' },
    { id: 'sku-102', name: 'Enamel Camp Mug', color: 'Red', price: 9.49, desc: 'Classic 350 ml enamel mug with a rolled rim. Campfire safe.' },
    { id: 'sku-103', name: 'Canvas Tote Bag', color: 'Green', price: 14.00, desc: 'Heavy cotton canvas tote with an inside pocket.' },
    { id: 'sku-104', name: 'Wool Beanie', color: 'Red', price: 18.50, desc: 'Ribbed merino wool beanie. One size fits most.' },
    { id: 'sku-105', name: 'Desk Lamp', color: 'Black', price: 34.99, desc: 'Adjustable LED desk lamp with three brightness levels.' },
    { id: 'sku-106', name: 'Redwood Coaster Set', color: 'Brown', price: 6.25, desc: 'Set of four coasters cut from reclaimed redwood.' },
    { id: 'sku-107', name: 'Ceramic Planter', color: 'White', price: 11.75, desc: 'Matte ceramic planter with a drainage hole and saucer.' },
    { id: 'sku-108', name: 'Rain Poncho', color: 'Red', price: 15.00, desc: 'Lightweight packable poncho with a hood.' },
    { id: 'sku-109', name: 'Notebook 3-Pack', color: 'Yellow', price: 7.99, desc: 'Three A5 dot-grid notebooks, 96 pages each.' },
    { id: 'sku-110', name: 'Bluetooth Speaker', color: 'Red', price: 49.00, desc: 'Water-resistant portable speaker with 12-hour battery.' },
    { id: 'sku-111', name: 'Cotton Socks', color: 'Gray', price: 5.50, desc: 'Pair of cushioned cotton crew socks.' },
    { id: 'sku-112', name: 'Picnic Blanket', color: 'Red', price: 24.99, desc: 'Water-resistant backing, folds into a carry strap.' },
    { id: 'sku-113', name: 'LED Flashlight', color: 'Orange', price: 10.25, desc: 'Pocket flashlight, 300 lumens, AA battery included.' },
    { id: 'sku-114', name: 'Phone Stand', color: 'Silver', price: 8.99, desc: 'Foldable aluminium phone stand for desks.' },
    { id: 'sku-115', name: 'Insulated Travel Mug', color: 'Black', price: 21.00, desc: 'Double-walled 450 ml travel mug with a sliding lid.' },
    { id: 'sku-116', name: 'Denim Apron', color: 'Blue', price: 16.00, desc: 'Cross-back denim apron with two front pockets.' }
  ];

  function money(n) { return '$' + n.toFixed(2); }

  function findProduct(id) {
    for (var i = 0; i < PRODUCTS.length; i++) if (PRODUCTS[i].id === id) return PRODUCTS[i];
    return null;
  }

  function readCart() {
    try {
      var raw = localStorage.getItem('cart');
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(function (l) { return findProduct(l.id) && l.qty > 0; }) : [];
    } catch (e) { return []; }
  }

  function writeCart(cart) {
    // Store minimal, stable JSON: [{"id":"sku-102","qty":1}]
    var clean = cart.map(function (l) { return { id: l.id, qty: l.qty }; });
    localStorage.setItem('cart', JSON.stringify(clean));
    renderCartCount();
  }

  function addToCart(id, qty) {
    qty = qty || 1;
    var cart = readCart();
    var line = null;
    for (var i = 0; i < cart.length; i++) if (cart[i].id === id) line = cart[i];
    if (line) line.qty += qty; else cart.push({ id: id, qty: qty });
    writeCart(cart);
  }

  function cartCount() {
    return readCart().reduce(function (s, l) { return s + l.qty; }, 0);
  }

  function cartTotal(cart) {
    return (cart || readCart()).reduce(function (s, l) { return s + findProduct(l.id).price * l.qty; }, 0);
  }

  function renderCartCount() {
    var els = document.querySelectorAll('[data-cart-count]');
    for (var i = 0; i < els.length; i++) els[i].textContent = String(cartCount());
  }

  function readOrders() {
    try { var o = JSON.parse(localStorage.getItem('orders') || '[]'); return Array.isArray(o) ? o : []; }
    catch (e) { return []; }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  window.Shop = {
    PRODUCTS: PRODUCTS,
    money: money,
    findProduct: findProduct,
    readCart: readCart,
    writeCart: writeCart,
    addToCart: addToCart,
    cartCount: cartCount,
    cartTotal: cartTotal,
    renderCartCount: renderCartCount,
    readOrders: readOrders,
    escapeHtml: escapeHtml
  };

  document.addEventListener('DOMContentLoaded', renderCartCount);
})();

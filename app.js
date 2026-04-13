// ============================================================
// Bean & Byte — Frontend Application
// ES Module — all API calls go to the Rust server.
// Auth: local email login. Payments: Stripe Checkout (or dev auto-pay).
// ============================================================

// --- State ---
let currentUser = null;
let products    = [];
let cart        = {};  // { productId: quantity }
let orders      = [];

// ============================================================
// IndexedDB Cart Persistence
// ============================================================

const DB_NAME    = 'BeanByteDB';
const DB_VERSION = 1;
const CART_STORE = 'cart';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CART_STORE)) {
        db.createObjectStore(CART_STORE, { keyPath: 'product_id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}

async function saveCart(cartObj) {
  try {
    const db = await openDB();
    const tx = db.transaction(CART_STORE, 'readwrite');
    const store = tx.objectStore(CART_STORE);
    store.clear();
    for (const [product_id, quantity] of Object.entries(cartObj)) {
      if (quantity > 0) {
        store.put({ product_id: parseInt(product_id), quantity });
      }
    }
  } catch (e) {
    console.warn('[Cart] IndexedDB save failed, using memory only:', e);
  }
}

async function loadCart() {
  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(CART_STORE, 'readonly');
      const store = tx.objectStore(CART_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const obj = {};
        for (const row of req.result) {
          obj[row.product_id] = row.quantity;
        }
        resolve(obj);
      };
      req.onerror = () => resolve({});
    });
  } catch {
    return {};
  }
}

// ============================================================
// DOM References
// ============================================================

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const dom = {
  offlineBanner:  $('#offline-banner'),
  installBanner:  $('#install-banner'),
  installBtn:     $('#install-btn'),

  // Auth
  authForm:       $('#auth-form'),
  authEmail:      $('#auth-email'),
  authSubmit:     $('#auth-submit'),
  userBar:        $('#user-bar'),
  userEmail:      $('#user-email'),
  signOutBtn:     $('#sign-out-btn'),

  // Menu
  menuGrid:       $('#menu-grid'),
  menuLoading:    $('#menu-loading'),

  // Order
  orderTotal:     $('#order-total'),
  checkoutBtn:    $('#checkout-btn'),
  itemCount:      $('#item-count'),

  // History
  historyList:    $('#history-list'),
  historyEmpty:   $('#history-empty'),

  // Nav
  navMenu:        $('#nav-menu'),
  navHistory:     $('#nav-history'),

  // Toast
  toastContainer: $('#toast-container'),
};

// ============================================================
// Toast System
// ============================================================

function showToast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  dom.toastContainer.appendChild(el);
  setTimeout(() => {
    el.classList.add('exiting');
    el.addEventListener('animationend', () => el.remove());
  }, 4000);
}

// ============================================================
// Auth
// ============================================================

function initAuth() {
  const saved = localStorage.getItem('bb_user');
  if (saved) {
    setUser(JSON.parse(saved));
  }
}

function setUser(user) {
  currentUser = user;
  dom.authForm.style.display = 'none';
  dom.userBar.style.display = 'flex';
  dom.userEmail.textContent = user.email;
  dom.checkoutBtn.disabled = getCartCount() === 0;
  dom.navHistory.style.display = '';
}

function clearUser() {
  currentUser = null;
  dom.authForm.style.display = 'flex';
  dom.userBar.style.display = 'none';
  dom.userEmail.textContent = '';
  dom.checkoutBtn.disabled = true;
  dom.navHistory.style.display = 'none';
  orders = [];
  switchView('menu');
}

async function handleSignIn(e) {
  e.preventDefault();
  const email = dom.authEmail.value.trim();
  if (!email) return;

  dom.authSubmit.disabled = true;
  dom.authSubmit.textContent = 'Signing in...';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await res.json();
    localStorage.setItem('bb_user', JSON.stringify(data.user));
    setUser(data.user);
    showToast('Signed in — welcome!', 'success');
    dom.authEmail.value = '';
    fetchOrders();
  } catch (err) {
    showToast('Sign in failed: ' + err.message, 'error');
  }

  dom.authSubmit.disabled = false;
  dom.authSubmit.textContent = 'Sign In';
}

function handleSignOut() {
  localStorage.removeItem('bb_user');
  clearUser();
  showToast('Signed out', 'info');
}

// ============================================================
// Products / Menu
// ============================================================

async function fetchProducts() {
  dom.menuLoading.style.display = 'block';

  try {
    const res = await fetch('/api/products');
    products = await res.json();
  } catch (err) {
    console.error('[Menu] Fetch failed:', err);
    showToast('Couldn\'t load menu', 'error');
  }

  dom.menuLoading.style.display = 'none';
  renderMenu();
}

function renderMenu() {
  dom.menuGrid.innerHTML = '';

  for (const product of products) {
    const qty = cart[product.id] || 0;
    const priceDollars = (product.price / 100).toFixed(2);
    const outOfStock = product.stock_qty <= 0;

    const el = document.createElement('div');
    el.className = `menu-item${qty > 0 ? ' in-cart' : ''}${outOfStock ? ' opacity-50 pointer-events-none' : ''}`;
    el.dataset.id = product.id;

    el.innerHTML = `
      <div>
        <div class="item-name">${esc(product.name)}${outOfStock ? ' <small style="color:var(--bb-error)">(sold out)</small>' : ''}</div>
        <div class="item-desc">${esc(product.description)}</div>
      </div>
      ${qty === 0
        ? ``
        : `<div class="qty-controls">
            <button class="qty-btn" data-action="dec" data-id="${product.id}">−</button>
            <span class="qty-value">${qty}</span>
            <button class="qty-btn" data-action="inc" data-id="${product.id}">+</button>
          </div>`
      }
    `;

    if (qty === 0 && !outOfStock) {
      el.addEventListener('click', () => addToCart(product.id));
    }

    dom.menuGrid.appendChild(el);
  }

  dom.menuGrid.querySelectorAll('.qty-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = parseInt(btn.dataset.id);
      if (btn.dataset.action === 'inc') addToCart(id);
      else removeFromCart(id);
    });
  });
}

function esc(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// ============================================================
// Cart
// ============================================================

function addToCart(productId) {
  const product = products.find((p) => p.id === productId);
  if (!product) return;

  const current = cart[productId] || 0;
  if (current >= product.stock_qty) {
    showToast(`Only ${product.stock_qty} available`, 'info');
    return;
  }
  if (current >= 20) return;

  cart[productId] = current + 1;
  onCartChange();
}

function removeFromCart(productId) {
  if (!cart[productId]) return;
  cart[productId]--;
  if (cart[productId] <= 0) delete cart[productId];
  onCartChange();
}

function getCartCount() {
  return Object.values(cart).reduce((s, q) => s + q, 0);
}

function getCartTotal() {
  let total = 0;
  for (const [id, qty] of Object.entries(cart)) {
    const product = products.find((p) => p.id === parseInt(id));
    if (product) total += product.price * qty;
  }
  return total;
}

function onCartChange() {
  saveCart(cart);
  renderMenu();
  updateOrderFooter();
}

function updateOrderFooter() {
  const count = getCartCount();
  const total = getCartTotal();

  dom.orderTotal.textContent = '';
  dom.itemCount.textContent = count > 0
    ? `Checkout (${count} item${count > 1 ? 's' : ''})`
    : 'Select Items to Order';
  dom.checkoutBtn.disabled = count === 0 || !currentUser;
}

// ============================================================
// Checkout
// ============================================================

async function handleCheckout() {
  if (!currentUser) {
    showToast('Please sign in to place an order', 'info');
    return;
  }

  const count = getCartCount();
  if (count === 0) return;

  const items = Object.entries(cart).map(([id, quantity]) => ({
    product_id: parseInt(id),
    quantity,
  }));

  dom.checkoutBtn.classList.add('loading');
  dom.checkoutBtn.disabled = true;

  try {
    const res = await fetch('/api/create-checkout-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, user_id: currentUser.id }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Server error ${res.status}`);
    }

    const { checkout_url } = await res.json();

    if (checkout_url) {
      // Clear cart before redirect — success page will confirm
      cart = {};
      saveCart(cart);
      window.location.href = checkout_url;
    } else {
      throw new Error('No checkout URL returned');
    }

  } catch (err) {
    console.error('[Checkout] Error:', err);

    if (!navigator.onLine) {
      saveOfflineOrder(items);
      showToast('Offline — order saved. We\'ll process it when you reconnect.', 'info');
      cart = {};
      onCartChange();
    } else {
      showToast(err.message || 'Checkout failed — please try again', 'error');
    }
  } finally {
    dom.checkoutBtn.classList.remove('loading');
    updateOrderFooter();
  }
}

// Offline order queue
function saveOfflineOrder(items) {
  try {
    const queue = JSON.parse(localStorage.getItem('bb_offline_queue') || '[]');
    queue.push({
      items,
      user_id: currentUser?.id,
      timestamp: new Date().toISOString(),
    });
    localStorage.setItem('bb_offline_queue', JSON.stringify(queue));
  } catch (e) {
    console.error('[Offline] Save failed:', e);
  }
}

async function flushOfflineQueue() {
  try {
    const queue = JSON.parse(localStorage.getItem('bb_offline_queue') || '[]');
    if (queue.length === 0) return;

    const remaining = [];
    for (const order of queue) {
      try {
        const res = await fetch('/api/create-checkout-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(order),
        });
        if (!res.ok) throw new Error('Failed');
      } catch {
        remaining.push(order);
      }
    }

    localStorage.setItem('bb_offline_queue', JSON.stringify(remaining));
    if (remaining.length < queue.length) {
      showToast('Queued orders are ready for checkout', 'success');
    }
  } catch (e) {
    console.error('[Offline] Flush error:', e);
  }
}

// ============================================================
// Order History
// ============================================================

async function fetchOrders() {
  if (!currentUser) return;

  try {
    const res = await fetch(`/api/orders/${currentUser.id}`);
    orders = await res.json();
  } catch (err) {
    console.error('[Orders] Fetch failed:', err);
  }

  renderOrders();
}

function renderOrders() {
  dom.historyList.innerHTML = '';

  if (orders.length === 0) {
    dom.historyEmpty.style.display = 'block';
    return;
  }

  dom.historyEmpty.style.display = 'none';

  for (const order of orders) {
    const el = document.createElement('div');
    el.className = 'order-card';

    const date = new Date(order.created_at).toLocaleDateString('en-US', {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    });

    el.innerHTML = `
      <div>
        <div class="order-id">${order.id.slice(0, 8)}… · ${date}</div>
        <div class="order-amount">$${(order.total_amount / 100).toFixed(2)}</div>
      </div>
      <span class="order-status ${order.status}">${order.status}</span>
    `;

    dom.historyList.appendChild(el);
  }
}

// ============================================================
// View Switching
// ============================================================

function switchView(view) {
  $$('.view').forEach((el) => el.classList.remove('active'));
  $(`#view-${view}`).classList.add('active');

  $$('.nav-tab').forEach((el) => el.classList.remove('active'));
  $(`#nav-${view}`)?.classList.add('active');

  if (view === 'history') fetchOrders();
}

// ============================================================
// URL Query Params (checkout return)
// ============================================================

function handleReturnParams() {
  const params = new URLSearchParams(window.location.search);
  const orderStatus = params.get('order');

  if (orderStatus === 'success') {
    showToast('Payment successful — your order is being prepared!', 'success');
    cart = {};
    saveCart(cart);
    window.history.replaceState({}, '', '/');
    fetchOrders();
  }

  if (orderStatus === 'cancelled') {
    showToast('Checkout cancelled — your cart is still here.', 'info');
    window.history.replaceState({}, '', '/');
  }
}

// ============================================================
// Online/Offline
// ============================================================

function updateOnlineStatus() {
  if (navigator.onLine) {
    dom.offlineBanner.classList.remove('visible');
    flushOfflineQueue();
  } else {
    dom.offlineBanner.classList.add('visible');
  }
}

// ============================================================
// PWA Install Prompt
// ============================================================

let deferredInstallPrompt = null;

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  dom.installBanner.classList.add('visible');
});

function handleInstall() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  deferredInstallPrompt.userChoice.then((result) => {
    if (result.outcome === 'accepted') {
      showToast('App installed!', 'success');
    }
    deferredInstallPrompt = null;
    dom.installBanner.classList.remove('visible');
  });
}

// ============================================================
// Service Worker Registration
// ============================================================

async function registerSW() {
  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      console.log('[App] SW registered:', reg.scope);
    } catch (err) {
      console.warn('[App] SW registration failed:', err);
    }
  }
}

// ============================================================
// Init
// ============================================================

async function init() {
  registerSW();

  cart = await loadCart();

  initAuth();

  await fetchProducts();
  updateOrderFooter();

  handleReturnParams();

  updateOnlineStatus();
  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);

  dom.authForm.addEventListener('submit', handleSignIn);
  dom.signOutBtn.addEventListener('click', handleSignOut);
  dom.checkoutBtn.addEventListener('click', handleCheckout);
  dom.installBtn.addEventListener('click', handleInstall);

  dom.navMenu.addEventListener('click', () => switchView('menu'));
  dom.navHistory.addEventListener('click', () => switchView('history'));
}

document.addEventListener('DOMContentLoaded', init);

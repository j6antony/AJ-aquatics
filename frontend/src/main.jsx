import React, {useCallback, useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import articles from './articles.json';
import './styles.css';
import Seller from './Seller.jsx';
import {api, auth, loadConfig, money as cents} from './client.js';

const labels = {plants: 'Aquatic plants', shrimp: 'Shrimp & friends', essentials: 'Aquascaping essentials'};
const money = n => '$' + n.toFixed(2);
const BAG_KEY = 'aj-react-bag';
const orderStatus = {paid: 'Paid · Preparing', fulfilled: 'Shipped', cancelled: 'Cancelled', expired: 'Not completed', pending: 'Awaiting payment'};

function guest() {
  try {
    const data = JSON.parse(localStorage.getItem(BAG_KEY) || '{}');
    return Object.fromEntries(Object.entries(data).filter(([, q]) => Number.isInteger(q) && q > 0 && q <= 99));
  } catch { return {}; }
}
function saveGuest(bag) { try { localStorage.setItem(BAG_KEY, JSON.stringify(bag)); return true; } catch { return false; } }

function Dialog({name, close, children}) {
  const ref = useRef();
  useEffect(() => { const el = ref.current; el.showModal(); return () => el.close(); }, []);
  const label = name === 'cart' ? 'Your bag' : name === 'search' ? 'Search products' : 'Your account';
  return <dialog id={name} ref={ref} onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }} aria-label={label}>
    <button className="close" onClick={close} aria-label="Close dialog">×</button>{children}
  </dialog>;
}

function OrderSummary({order}) {
  return <div className="order-card">
    <div className="order-head"><span>{new Date(order.paid_at || order.created_at).toLocaleDateString('en-CA', {dateStyle: 'medium'})}</span><span className={'order-status ' + order.status}>{orderStatus[order.status] || order.status}</span></div>
    {(order.order_items || []).map(i => <div className="order-line" key={i.product_id}><span>{i.quantity} × {i.name}</span><span>{cents(i.unit_price_cents * i.quantity)}</span></div>)}
    <div className="order-line"><span>Shipping</span><span>{cents(order.shipping_cents || 0)}</span></div>
    {order.tax_cents > 0 && <div className="order-line"><span>Tax</span><span>{cents(order.tax_cents)}</span></div>}
    <div className="order-line total"><span>Total</span><span>{cents(order.total_cents ?? order.subtotal_cents + (order.shipping_cents || 0))} CAD</span></div>
    <p className="note">Order reference {order.id.slice(0, 8).toUpperCase()}</p>
  </div>;
}

function OrderConfirmed({onPaid}) {
  const [order, setOrder] = useState(null), [error, setError] = useState('');
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('session_id');
    if (!id) { setError('We could not find this order.'); return; }
    let active = true, tries = 0;
    async function poll() {
      try {
        const o = await api('/orders/session/' + encodeURIComponent(id));
        if (!active) return;
        setOrder(o);
        if (o.status === 'paid' || o.status === 'fulfilled') onPaid();
        else if (o.status === 'pending' && tries++ < 15) setTimeout(poll, 2000);
      } catch (e) { if (active) setError(e.message); }
    }
    poll();
    return () => { active = false; };
  }, [onPaid]);
  return <article className="article" aria-live="polite">
    <p className="eyebrow">AJ AQUATICS / ORDER</p>
    {error ? <><h1>Hmm, that’s odd.</h1><p>{error} If you were charged, your receipt from Stripe has the details — reply to it and we’ll help.</p></>
      : !order ? <h1>Confirming your order…</h1>
      : order.status === 'pending' ? <><h1>Almost there.</h1><p>Your payment is being confirmed. This page will update in a moment, and Stripe will email your receipt.</p></>
      : <><h1>Thank you. Your little world is on its way.</h1><p>We’ve received your order and emailed your receipt. We’ll send another note when it ships.</p><OrderSummary order={order}/></>}
    <a className="button dark" href="#shop">KEEP EXPLORING ↗</a>
  </article>;
}

function App() {
  const [config, setConfig] = useState(null), [products, setProducts] = useState([]), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [route, setRoute] = useState(location.hash.slice(1) || 'home'), [sort, setSort] = useState('featured'), [dialog, setDialog] = useState(''), [query, setQuery] = useState('');
  const [cart, setCart] = useState({}), [user, setUser] = useState(null), [ready, setReady] = useState(false), [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(''), [mode, setMode] = useState('login'), [notice, setNotice] = useState(''), [orders, setOrders] = useState(null);
  const lock = useRef(false), userRef = useRef(null);

  const refreshProducts = useCallback(() => api('/products').then(setProducts).catch(() => {}), []);

  // Signed-in: merge the guest bag into the account bag, then show the account bag.
  const sync = useCallback(async () => {
    const available = await api('/products');
    const pending = Object.fromEntries(Object.entries(guest()).filter(([id]) => available.some(p => p.id === id && p.status === 'available')));
    const bag = Object.keys(pending).length ? await api('/bag/merge', {body: {items: pending}}) : await api('/bag');
    setCart(bag);
    try { localStorage.removeItem(BAG_KEY); } catch { /* ignore */ }
  }, []);

  const signedIn = useCallback(async () => {
    try {
      const me = await api('/me');
      userRef.current = me; setUser(me); setOrders(null);
      await sync();
    } catch (e) { if (e.status === 401) { userRef.current = null; setUser(null); } }
  }, [sync]);

  useEffect(() => {
    window.addEventListener('focus', refreshProducts);
    window.addEventListener('catalog-updated', refreshProducts);
    window.addEventListener('hashchange', refreshProducts);
    return () => { window.removeEventListener('focus', refreshProducts); window.removeEventListener('catalog-updated', refreshProducts); window.removeEventListener('hashchange', refreshProducts); };
  }, [refreshProducts]);

  useEffect(() => {
    let subscription;
    async function init() {
      try {
        const cfg = await loadConfig(); setConfig(cfg);
        const p = await api('/products'); setProducts(p);
        const cleaned = Object.fromEntries(Object.entries(guest()).filter(([id]) => p.some(x => x.id === id && x.status === 'available')));
        saveGuest(cleaned); setCart(cleaned);
        if (auth()) {
          const {data} = await auth().getSession();
          if (data.session) await signedIn();
          subscription = auth().onAuthStateChange((event, session) => {
            // Defer: supabase-js must not be awaited inside this callback.
            setTimeout(() => {
              if (event === 'PASSWORD_RECOVERY') { setMode('recovery'); setMessage(''); setDialog('account'); }
              else if (event === 'SIGNED_IN' && session && !userRef.current) signedIn();
              else if (event === 'SIGNED_OUT') { userRef.current = null; setUser(null); setOrders(null); setCart(guest()); }
            }, 0);
          }).data.subscription;
        }
      } catch (e) { setError(e.message); }
      finally { setLoading(false); setReady(true); }
    }
    init();
    const onHash = () => { setRoute(location.hash.slice(1) || 'home'); setDialog(''); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', onHash);
    return () => { window.removeEventListener('hashchange', onHash); subscription?.unsubscribe(); };
  }, [signedIn]);

  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(''), 2400); return () => clearTimeout(t); }, [notice]);
  useEffect(() => { if (dialog === 'account' && user && orders === null) api('/orders').then(setOrders).catch(() => setOrders([])); }, [dialog, user, orders]);

  async function guarded(fn) {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    try { await fn(); } finally { lock.current = false; setBusy(false); }
  }

  const change = (id, delta, remove = false) => {
    if (!ready) return;
    if (delta > 0 && products.find(p => p.id === id)?.status !== 'available') { setNotice('This product is currently unavailable'); return; }
    return guarded(async () => {
      setMessage('');
      try {
        if (user) setCart(await api('/bag/change', {body: {product_id: id, delta, remove}}));
        else {
          const c = {...cart}, n = remove ? 0 : Math.max(0, Math.min(99, (c[id] || 0) + delta));
          if (n) c[id] = n; else delete c[id];
          setCart(c);
          if (!saveGuest(c)) setMessage('Your browser could not save your bag.');
        }
        if (delta > 0) setNotice('Added to your bag');
      } catch (e) { setMessage(e.message); setNotice(e.message); }
    });
  };

  const submitAuth = e => {
    e.preventDefault();
    const form = new FormData(e.currentTarget), email = String(form.get('email') || '').trim(), password = String(form.get('password') || '');
    return guarded(async () => {
      setMessage('');
      try {
        if (!auth()) throw Error('Accounts are not available right now.');
        if (mode === 'login') {
          const {error} = await auth().signInWithPassword({email, password});
          if (error) throw error;
          await signedIn(); setMessage('You’re signed in. Your bag is saved to your account.');
        } else if (mode === 'signup') {
          const {data, error} = await auth().signUp({email, password, options: {emailRedirectTo: location.origin}});
          if (error) throw error;
          if (data.session) { await signedIn(); setMessage('Welcome! Your bag is saved to your account.'); }
          else setMessage('Almost there — check your inbox to confirm your email, then sign in.');
        } else if (mode === 'reset') {
          const {error} = await auth().resetPasswordForEmail(email, {redirectTo: location.origin});
          if (error) throw error;
          setMessage('If that email has an account, a reset link is on its way.');
        } else if (mode === 'recovery') {
          const {error} = await auth().updateUser({password});
          if (error) throw error;
          setMode('login'); await signedIn(); setMessage('Your new password is saved. You’re signed in.');
        }
      } catch (err) { setMessage(err.message || 'Please check your details and try again.'); }
    });
  };

  const logout = () => guarded(async () => {
    try { await auth()?.signOut(); userRef.current = null; setUser(null); setOrders(null); setCart(guest()); setMessage('You’re signed out.'); }
    catch (e) { setMessage(e.message); }
  });

  const checkout = () => guarded(async () => {
    setMessage('');
    try {
      const items = Object.fromEntries(Object.entries(cart).filter(([id]) => products.some(p => p.id === id && p.status === 'available')));
      if (!Object.keys(items).length) throw Error('Add an available item to your bag first.');
      const {url} = await api('/checkout', {body: {items}});
      location.assign(url);
    } catch (e) { setMessage(e.message); refreshProducts(); }
  });

  const orderPaid = useCallback(() => {
    try { localStorage.removeItem(BAG_KEY); } catch { /* ignore */ }
    if (userRef.current) api('/bag').then(setCart).catch(() => {}); else setCart({});
    setOrders(null); refreshProducts();
  }, [refreshProducts]);

  const open = name => { setMessage(''); setDialog(name); };
  const [page, id] = route.split('/');
  const count = products.reduce((sum, p) => sum + (cart[p.id] || 0), 0);
  const subtotal = products.reduce((sum, p) => sum + p.price * (cart[p.id] || 0), 0);
  const shippingNote = config && `Shipping within Canada: ${cents(config.shipping_cents)}${config.free_shipping_over_cents ? `, free on orders over ${cents(config.free_shipping_over_cents)}` : ''}. Taxes calculated at checkout.`;

  const card = p => <article className="product" key={p.id}>
    <div className="product-img">
      <a href={'#product/' + p.id} aria-label={'View ' + p.name}>{p.image ? <img src={p.image} alt={p.name} loading="lazy"/> : <span className="product-no-image">❋</span>}</a>
      {p.badge && <span className="badge">{p.badge}</span>}
      <button disabled={busy || !ready || p.status !== 'available'} className="quick-add" onClick={() => change(p.id, 1)} aria-label={'Add ' + p.name + ' to bag'}>+</button>
      {p.status === 'sold_out' && <span className="product-unavailable">SOLD OUT</span>}
    </div>
    <div className="product-line"><a href={'#product/' + p.id}><h3>{p.name}</h3></a><span className="price">{money(p.price)}</span></div>
    <p>{p.sub}</p>
  </article>;

  const filtered = products.filter(p => (!id || p.category === id)).sort((a, b) => sort === 'low' ? a.price - b.price : sort === 'high' ? b.price - a.price : sort === 'name' ? a.name.localeCompare(b.name) : 0);
  const selected = products.find(p => p.id === id);

  const isAdmin = page === 'seller' || page === 'admin';
  if (isAdmin && user?.is_seller) return <Seller/>;

  const adminLogin = e => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    return guarded(async () => {
      setMessage('');
      try {
        if (!auth()) throw Error('Sign-in is not configured yet.');
        const {error} = await auth().signInWithPassword({email: String(form.get('email')).trim(), password: String(form.get('password'))});
        if (error) throw error;
        await signedIn();
      } catch (err) { setMessage(err.message || 'Incorrect email or password'); }
    });
  };
  const sellerGate = <section className="admin-gate">
    <div className="admin-card">
      <a className="wordmark" href="#home">aj aquatics<span>®</span></a>
      <p className="eyebrow">ADMIN</p>
      {!ready ? <h1>Loading…</h1> : !user ? <>
        <h1>Sign in to manage the shop.</h1>
        <p className="note">Products, prices, orders and the sales dashboard live here. Only approved admin accounts can enter.</p>
        <form onSubmit={adminLogin}>
          <label htmlFor="admin-email">Email address</label><input id="admin-email" name="email" type="email" autoComplete="username" required maxLength={254}/>
          <label htmlFor="admin-password">Password</label><input id="admin-password" name="password" type="password" autoComplete="current-password" required maxLength={128}/>
          <button className="button dark" disabled={busy}>{busy ? 'SIGNING IN…' : 'SIGN IN ↗'}</button>
        </form>
        <button className="account-text-button" onClick={() => { setMode('reset'); open('account'); }}>FORGOT YOUR PASSWORD?</button>
        <p role="status" className="note error">{message}</p>
      </> : <>
        <h1>No admin access.</h1>
        <p className="note">{user.email} isn’t an approved admin account. Ask the shop owner to add your email to <code>SELLER_EMAILS</code>, and make sure you’ve confirmed your email address.</p>
        <button className="account-text-button" onClick={logout}>SIGN OUT</button>
      </>}
    </div>
  </section>;

  const shop = <>
    <section className="shop-head"><p className="eyebrow">THE LIVING COLLECTION</p><h1>{labels[id] || 'Find your little wild.'}</h1><p>Thoughtful additions for a world that’s entirely yours. All prices in CAD.</p>
      <div className="filters">{[['', 'All inhabitants'], ['plants', 'Plants'], ['shrimp', 'Shrimp & friends'], ['essentials', 'Essentials']].map(([key, label]) => <a key={key} className={(id || '') === key ? 'active' : ''} href={'#shop' + (key ? '/' + key : '')}>{label}</a>)}
        <select aria-label="Sort products" value={sort} onChange={e => setSort(e.target.value)}><option value="featured">Featured</option><option value="low">Price: low to high</option><option value="high">Price: high to low</option><option value="name">Name: A–Z</option></select>
      </div>
    </section>
    <section className="section shop-grid"><p className="eyebrow">{filtered.length} ADDITIONS TO EXPLORE</p><div className="grid">{filtered.map(card)}</div></section>
  </>;

  const detail = selected ? <section className="detail">
    {selected.image ? <img src={selected.image} alt={selected.name}/> : <div className="product-no-image" role="img" aria-label="No product photo yet">❋</div>}
    <div>
      <a className="eyebrow" href={'#shop/' + selected.category}>← {labels[selected.category]}</a>
      <h1>{selected.name}</h1><p>{selected.sub}</p><p>{money(selected.price)} CAD</p>
      <p className="product-description">{selected.description}</p>
      <button className="button dark" disabled={busy || selected.status !== 'available'} onClick={() => change(selected.id, 1)}>{selected.status === 'available' ? 'ADD TO BAG' : 'SOLD OUT'} <span>+</span></button>
      <div className="specs">
        <div><span>Collection</span><span>{labels[selected.category]}</span></div>
        <div><span>Format</span><span>{selected.sub.split(' · ').pop()}</span></div>
        <div><span>Availability</span><span>{selected.status === 'available' ? (selected.stock != null && selected.stock <= 5 ? `Only ${selected.stock} left` : 'Available') : 'Sold out'}</span></div>
      </div>
      {selected.care_steps?.length > 0 && <section className="product-care"><h2>Care & keeping</h2><ol>{selected.care_steps.map((step, i) => <li key={i}>{step}</li>)}</ol></section>}
      {shippingNote && <p className="note">{shippingNote}</p>}
      <a className="underlink" href="#guides">CARE & FIELD NOTES ↗</a>
    </div>
  </section> : <article className="article"><h1>Product not found.</h1><a href="#shop">Back to the collection ↗</a></article>;

  const home = <>
    <section className="hero"><div className="hero-content"><p className="eyebrow">AJ AQUATICS — ROOTED IN NATURE</p><h1>A little wilderness.<br/>Underwater.</h1><p>Living greens. Tiny creatures. A world of your own.<br/>Find the next addition to your aquascape.</p><a className="button" href="#shop">EXPLORE THE COLLECTION <span>↗</span></a></div><span className="hero-number">THE LIVING COLLECTION / 01</span></section>
    <nav className="category-bar" aria-label="Collections">{[['', 'SHOP ALL'], ['plants', 'AQUATIC PLANTS'], ['shrimp', 'SHRIMP & FRIENDS'], ['essentials', 'ESSENTIALS']].map(([key, label]) => <a key={key} href={'#shop' + (key ? '/' + key : '')}>{label}<span>↗</span></a>)}</nav>
    <section className="section"><div className="section-heading"><div><p className="eyebrow">SMALL ADDITIONS. BIG DIFFERENCE.</p><h2>Meet your next inhabitants.</h2></div><a className="underlink" href="#shop">VIEW ALL ↗</a></div><div className="grid">{products.slice(0, 4).map(card)}</div></section>
    <section className="editorial"><div className="editorial-image" role="img" aria-label="Lush green moss and driftwood in an underwater aquascape"/><div className="editorial-copy"><p className="eyebrow">MORE THAN A FISH TANK.</p><h2>Your own<br/>piece of wild.</h2><p>A quiet corner. A living landscape. Something that grows with you. We believe the best aquascapes start with curiosity — and a few good plants.</p><a className="underlink" href="#about">GET TO KNOW AJ AQUATICS ↗</a></div></section>
    <section className="values"><div><b>01 /</b><h3>START SMALL, GROW WILD</h3><p>From your first fern to your next planted world. Find something for every stage.</p></div><div><b>02 /</b><h3>THE LITTLE THINGS MATTER</h3><p>Explore plants, freshwater shrimp and the tools that bring a landscape together.</p></div><div><b>03 /</b><h3>A LITTLE KNOW-HOW</h3><p>Get to know your new inhabitants in our <a className="underlink" href="#guides">care & field notes ↗</a>.</p></div></section>
  </>;

  const content = loading ? <article className="article" role="status">Loading your little world…</article>
    : error ? <article className="article" role="alert"><h1>We’ll be right back.</h1><p>{error}</p><button className="button dark" onClick={() => location.reload()}>TRY AGAIN ↗</button></article>
    : isAdmin ? sellerGate
    : page === 'order-confirmed' ? <OrderConfirmed onPaid={orderPaid}/>
    : page === 'checkout-cancelled' ? <article className="article"><p className="eyebrow">AJ AQUATICS / CHECKOUT</p><h1>No problem — your bag is still here.</h1><p>Checkout was cancelled and you haven’t been charged.</p><button className="button dark" onClick={() => open('cart')}>VIEW MY BAG ↗</button></article>
    : page === 'shop' ? shop
    : page === 'product' ? detail
    : articles[page] ? <article className="article"><p className="eyebrow">AJ AQUATICS / FIELD NOTES</p><h1 dangerouslySetInnerHTML={{__html: articles[page].title}}/><div dangerouslySetInnerHTML={{__html: articles[page].body}}/></article>
    : home;

  const matches = query.trim() ? products.filter(p => (p.name + ' ' + p.sub + ' ' + p.category).toLowerCase().includes(query.trim().toLowerCase())) : [];

  const searchDialog = <>
    <p className="eyebrow">FIND YOUR NEXT ADDITION</p><h2>What’s growing?</h2>
    <input id="search-input" autoFocus type="search" placeholder="Search plants, shrimp, essentials…" aria-label="Search catalog" value={query} onChange={e => setQuery(e.target.value)}/>
    {matches.map(p => <a className="search-row" key={p.id} href={'#product/' + p.id} onClick={() => setDialog('')}>{p.image ? <img src={p.image} alt=""/> : <span className="product-no-image">❋</span>}<div><h3>{p.name}</h3><p className="note">{money(p.price)} CAD</p></div></a>)}
    {query.trim() && !matches.length && <p className="note">No matches yet. Try “fern”, “shrimp” or “scissors”.</p>}
  </>;

  const cartDialog = <>
    <p className="eyebrow">YOUR LITTLE WORLD</p><h2>Your bag ({count})</h2>
    {products.filter(p => cart[p.id]).map(p => <div className="cart-row" key={p.id}>
      {p.image ? <img src={p.image} alt={p.name}/> : <span className="product-no-image">❋</span>}
      <div><h3>{p.name}</h3><p>{money(p.price)} {p.status === 'sold_out' ? '· Sold out' : ''}</p>
        <div className="qty"><button disabled={busy} onClick={() => change(p.id, -1)} aria-label={'Decrease ' + p.name}>−</button><span>{cart[p.id]}</span><button disabled={busy || p.status !== 'available'} onClick={() => change(p.id, 1)} aria-label={'Increase ' + p.name}>+</button></div>
      </div>
      <button className="remove" disabled={busy} onClick={() => change(p.id, 0, true)}>Remove</button>
    </div>)}
    {!count && <p className="note">Your little world is waiting. Find something that feels at home.</p>}
    <div className="subtotal"><span>Subtotal</span><span>{money(subtotal)} CAD</span></div>
    {shippingNote && <p className="note">{shippingNote}</p>}
    {config?.checkout_enabled
      ? <button className="button dark checkout-button" disabled={busy || !count} onClick={checkout}>{busy ? 'PLEASE WAIT…' : 'CHECKOUT SECURELY ↗'}</button>
      : <p className="note">Checkout opens soon. No payment will be taken yet.</p>}
    <p className="note">{user ? 'Your bag is saved to your account.' : 'Your guest bag is saved on this device. You can check out as a guest.'} Payments are processed securely by Stripe.</p>
    <a className="account-text-button" href="#shop" onClick={() => setDialog('')}>KEEP EXPLORING ↗</a>
    {!user && auth() && <button className="account-text-button" onClick={() => open('account')}>SIGN IN TO SAVE YOUR BAG ACROSS DEVICES ↗</button>}
    <p role="status" className="note error">{message}</p>
  </>;

  const authTitles = {login: 'SIGN IN ↗', signup: 'CREATE ACCOUNT ↗', reset: 'SEND RESET LINK ↗', recovery: 'SAVE NEW PASSWORD ↗'};
  const accountDialog = <>
    <p className="eyebrow">YOUR OWN PIECE OF WILD</p>
    <h2>{user && mode !== 'recovery' ? 'Welcome back.' : mode === 'recovery' ? 'Choose a new password.' : mode === 'reset' ? 'Reset your password.' : 'Your little world.'}</h2>
    {!auth() ? <p className="note">Accounts aren’t available right now. You can still shop and check out as a guest.</p>
      : user && mode !== 'recovery' ? <>
        <p className="note">Signed in as <strong>{user.email}</strong></p>
        <button className="button dark" onClick={() => open('cart')}>VIEW MY BAG ↗</button>
        {user.is_seller && <a className="account-text-button" href="#admin" onClick={() => setDialog('')}>ADMIN DASHBOARD ↗</a>}
        <h3 className="orders-title">Your orders</h3>
        {orders === null ? <p className="note">Loading your orders…</p> : orders.length ? orders.map(o => <OrderSummary key={o.id} order={o}/>) : <p className="note">No orders yet.</p>}
        <button className="account-text-button" disabled={busy} onClick={logout}>SIGN OUT</button>
      </> : <>
        {(mode === 'login' || mode === 'signup') && <div className="account-tabs">{['login', 'signup'].map(m => <button className={mode === m ? 'selected' : ''} key={m} onClick={() => { setMode(m); setMessage(''); }}>{m === 'login' ? 'SIGN IN' : 'CREATE ACCOUNT'}</button>)}</div>}
        <form id="account-form" onSubmit={submitAuth}>
          {mode !== 'recovery' && <><label htmlFor="email">Email address</label><input id="email" name="email" type="email" autoComplete="email" required maxLength={254}/></>}
          {mode !== 'reset' && <><label htmlFor="password">{mode === 'recovery' ? 'New password' : 'Password'}</label><input id="password" name="password" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={10} maxLength={128}/>{mode !== 'login' && <p className="note">Use at least 10 characters.</p>}</>}
          <button className="button dark" disabled={busy || !ready}>{busy ? 'PLEASE WAIT…' : authTitles[mode]}</button>
        </form>
        {mode === 'login' && <button className="account-text-button" onClick={() => { setMode('reset'); setMessage(''); }}>FORGOT YOUR PASSWORD?</button>}
        {mode === 'reset' && <button className="account-text-button" onClick={() => { setMode('login'); setMessage(''); }}>BACK TO SIGN IN</button>}
      </>}
    <p id="account-message" role="status">{message}</p>
  </>;

  return <>
    <div className="announcement">SMALL WORLDS. ENDLESS POSSIBILITIES. <span>CANADA · CAD $</span></div>
    <header>
      <nav aria-label="Main navigation"><a className="shop-link" href="#shop">SHOP ↗</a><a href="#guides">FIELD NOTES</a></nav>
      <a className="wordmark" href="#home" aria-label="AJ Aquatics home">aj aquatics<span>®</span></a>
      <div className="tools">
        <button onClick={() => open('search')} aria-label="Search products"><svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/></svg></button>
        <button onClick={() => open('account')} aria-label={user ? 'Your account' : 'Sign in or create an account'}><svg viewBox="0 0 24 24"><circle cx="12" cy="7" r="4"/><path d="M4 22v-3a8 8 0 0 1 16 0v3"/></svg></button>
        <button onClick={() => open('cart')}>BAG ({count})</button>
      </div>
    </header>
    <main>{content}</main>
    <footer>
      <div className="footer-top">
        <div><a className="wordmark" href="#home">aj aquatics®</a><p>For the worlds we build underwater.</p></div>
        <div><h3>EXPLORE</h3><a href="#shop">Shop all</a>{Object.entries(labels).map(([k, v]) => <a key={k} href={'#shop/' + k}>{v}</a>)}</div>
        <div><h3>GOOD TO KNOW</h3><a href="#about">Our story</a><a href="#guides">Care & field notes</a><a href="#faq">Shipping & FAQ</a>{user?.is_seller && <a href="#admin">Admin ↗</a>}</div>
      </div>
      <div className="footer-bottom"><span>© {new Date().getFullYear()} AJ AQUATICS</span><span>CANADA / CAD $ · SECURE CHECKOUT BY STRIPE</span><a href="#privacy">PRIVACY</a></div>
    </footer>
    {dialog && <Dialog name={dialog} close={() => { setDialog(''); if (mode === 'recovery' || mode === 'reset') setMode('login'); }}>{dialog === 'search' ? searchDialog : dialog === 'cart' ? cartDialog : accountDialog}</Dialog>}
    <div id="toast" role="status" className={notice ? 'show' : ''}>{notice}</div>
  </>;
}

createRoot(document.getElementById('root')).render(<App/>);

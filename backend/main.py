"""AJ Aquatics API: catalog, saved bags, Stripe checkout and the seller workspace.

Data lives in Supabase (Postgres + Storage + Auth). Configure with environment
variables (see README / .env.example). Without SUPABASE_URL the API runs in an
in-memory demo mode with the sample catalog and no accounts.
"""
import os
from pathlib import Path as FilePath

from fastapi import Depends, FastAPI, HTTPException, Path, Query, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend import catalog, payments
from backend.auth import NoAuth, SupabaseAuth, current_user, optional_user
from backend.security import RateLimit, origin_guard
from backend.store import MemoryStore, StoreError, SupabaseStore

ROOT = FilePath(__file__).resolve().parent


def load_dotenv(path=ROOT.parent / '.env'):
    if path.exists():
        for line in path.read_text().splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                key, value = line.split('=', 1)
                os.environ.setdefault(key.strip(), value.strip().strip('"\''))


load_dotenv()
SUPABASE_URL = os.environ.get('SUPABASE_URL', '').rstrip('/')
SUPABASE_PUBLISHABLE_KEY = os.environ.get('SUPABASE_PUBLISHABLE_KEY', '')
SUPABASE_SECRET_KEY = os.environ.get('SUPABASE_SECRET_KEY', '')

app = FastAPI(title='AJ Aquatics', version='2.0.0')
if SUPABASE_URL and SUPABASE_SECRET_KEY:
    app.state.store = SupabaseStore(SUPABASE_URL, SUPABASE_SECRET_KEY)
    app.state.auth = SupabaseAuth(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY or SUPABASE_SECRET_KEY)
else:
    app.state.store = MemoryStore(ROOT / 'products.json')
    app.state.auth = NoAuth()


@app.exception_handler(StoreError)
def store_unavailable(request, error):
    print('Store error:', error)
    return JSONResponse({'detail': 'The store is temporarily unavailable. Please try again shortly.'}, status_code=503)


# Public, identical-for-everyone responses are cached at the CDN edge so traffic spikes
# (or floods) are served by Vercel/CloudFront without touching the function or database.
EDGE_CACHED = ('/api/products', '/api/config')


@app.middleware('http')
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.startswith('/api/'):
        if request.method == 'GET' and response.status_code == 200 and path.startswith(EDGE_CACHED) \
                and 'authorization' not in request.headers:
            response.headers['Cache-Control'] = 'public, max-age=0, s-maxage=30, stale-while-revalidate=300'
        else:
            response.headers['Cache-Control'] = 'no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
    return response


app.middleware('http')(origin_guard)  # registered last = runs first


class BagChange(BaseModel):
    product_id: str = Field(max_length=64)
    delta: int = Field(ge=-1, le=1, strict=True)
    remove: bool = False


class Merge(BaseModel):
    items: dict[str, int] = Field(default_factory=dict, max_length=100)


def store(request: Request):
    return request.app.state.store


@app.get('/api/health')
def health():
    return {'status': 'ok'}


@app.get('/api/config')
def config():
    """Public, non-secret settings the browser needs at runtime."""
    return {'supabase_url': SUPABASE_URL, 'supabase_key': SUPABASE_PUBLISHABLE_KEY,
            'checkout_enabled': payments.checkout_enabled(),
            'shipping_cents': int(payments.setting('SHIPPING_CENTS', '1500')),
            'free_shipping_over_cents': int(payments.setting('FREE_SHIPPING_OVER_CENTS', '10000'))}


@app.get('/api/products')
def products(request: Request, q: str = Query('', max_length=100), category: str | None = Query(None, max_length=20)):
    needle = q.casefold()
    return [p for p in store(request).list_products()
            if (not category or p['category'] == category) and needle in (p['name'] + ' ' + p['sub'] + ' ' + p['description']).casefold()]


@app.get('/api/products/{product_id}')
def product(request: Request, product_id: str = Path(max_length=64)):
    p = store(request).get_product(product_id)
    if not p or p['status'] == 'hidden':
        raise HTTPException(404, 'Product not found')
    return p


@app.get('/api/me')
def me(user=Depends(current_user)):
    return user


@app.get('/api/bag')
def bag(request: Request, user=Depends(current_user)):
    return store(request).get_bag(user['id'])


@app.post('/api/bag/merge')
def merge(data: Merge, request: Request, user=Depends(current_user), _=Depends(RateLimit('bag', 120, 60))):
    s = store(request)
    available = {p['id'] for p in s.list_products() if p['status'] == 'available'}
    if any(k not in available or isinstance(v, bool) or not 1 <= v <= 99 for k, v in data.items.items()):
        raise HTTPException(422, 'Invalid bag items')
    current = s.get_bag(user['id'])
    changes = {pid: max(qty, current.get(pid, 0)) for pid, qty in data.items.items() if qty > current.get(pid, 0)}
    return s.set_bag_items(user['id'], changes) if changes else current


@app.post('/api/bag/change')
def change(data: BagChange, request: Request, user=Depends(current_user), _=Depends(RateLimit('bag', 120, 60))):
    s = store(request)
    item = s.get_product(data.product_id)
    if not item:
        raise HTTPException(404, 'Product not found')
    if data.delta > 0 and not data.remove and item['status'] != 'available':
        raise HTTPException(409, 'This product is currently unavailable')
    qty = s.get_bag(user['id']).get(data.product_id, 0)
    qty = 0 if data.remove else max(0, min(99, qty + data.delta))
    if item.get('stock') is not None and data.delta > 0 and qty > item['stock']:
        raise HTTPException(409, f'Only {item["stock"]} left in stock')
    return s.set_bag_items(user['id'], {data.product_id: qty})


@app.get('/api/orders')
def my_orders(request: Request, user=Depends(current_user), _=Depends(RateLimit('orders', 60, 60))):
    return [payments.public_order(o) for o in store(request).list_orders(user_id=user['id'], limit=50)]


app.include_router(payments.router)
app.include_router(catalog.router)

DIST = ROOT.parent / 'frontend' / 'dist'
if DIST.exists():
    app.mount('/', StaticFiles(directory=DIST, html=True), name='frontend')

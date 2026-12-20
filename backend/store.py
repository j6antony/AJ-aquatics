"""Data access for AJ Aquatics.

`SupabaseStore` talks to Supabase (Postgres via PostgREST, plus Storage) with the
service-role/secret key, so it must only ever run on the server. `MemoryStore`
implements the same interface for tests and offline demos.
"""
from __future__ import annotations

import copy
import itertools
import json
import secrets
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

import httpx

PRODUCT_FIELDS = ('name', 'category', 'price', 'sub', 'badge', 'image', 'description',
                  'care_steps', 'status', 'stock')
IMAGE_BUCKET = 'product-images'


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def clean_product(row):
    product = {key: row.get(key) for key in ('id', 'revision', *PRODUCT_FIELDS)}
    product['price'] = float(product['price'] or 0)
    product['care_steps'] = product['care_steps'] or []
    for key in ('sub', 'badge', 'image', 'description'):
        product[key] = product[key] or ''
    return product


class StoreError(RuntimeError):
    """The data service failed; shown to customers as a temporary problem."""


class SupabaseStore:
    def __init__(self, url: str, service_key: str, timeout: float = 10):
        self.url = url.rstrip('/')
        headers = {'apikey': service_key}
        if service_key.count('.') == 2:  # legacy JWT service_role key
            headers['Authorization'] = 'Bearer ' + service_key
        self.http = httpx.Client(base_url=self.url, headers=headers, timeout=timeout)

    def _call(self, method, path, *, params=None, json_body=None, prefer=None, content=None, headers=None):
        h = dict(headers or {})
        if prefer:
            h['Prefer'] = prefer
        try:
            response = self.http.request(method, path, params=params, json=json_body, content=content, headers=h)
        except httpx.HTTPError as error:
            raise StoreError('The store database is unreachable') from error
        if response.status_code >= 400:
            raise StoreError(f'Supabase {method} {path} failed ({response.status_code}): {response.text[:300]}')
        return response.json() if response.content else None

    # Rate limiting --------------------------------------------------------
    def rate_limit_hit(self, key, limit, window_seconds):
        try:
            return bool(self._call('POST', '/rest/v1/rpc/rate_limit_hit',
                                   json_body={'p_key': key, 'p_limit': limit, 'p_window_seconds': window_seconds}))
        except StoreError as error:  # fail open: a counter hiccup must not block real customers
            print('Rate limit check failed:', error)
            return True

    # Catalog -----------------------------------------------------------
    def list_products(self, include_hidden=False):
        params = {'select': '*', 'order': 'position'}
        if not include_hidden:
            params['status'] = 'neq.hidden'
        return [clean_product(r) for r in self._call('GET', '/rest/v1/products', params=params)]

    def get_product(self, product_id):
        rows = self._call('GET', '/rest/v1/products', params={'select': '*', 'id': 'eq.' + product_id})
        return clean_product(rows[0]) if rows else None

    def create_product(self, data):
        body = {'id': secrets.token_hex(8), **{k: data[k] for k in PRODUCT_FIELDS}}
        return clean_product(self._call('POST', '/rest/v1/products', json_body=body, prefer='return=representation')[0])

    def update_product(self, product_id, data, revision):
        body = {**{k: data[k] for k in PRODUCT_FIELDS}, 'revision': revision + 1, 'updated_at': now_iso()}
        rows = self._call('PATCH', '/rest/v1/products', params={'id': 'eq.' + product_id, 'revision': f'eq.{revision}'},
                          json_body=body, prefer='return=representation')
        return clean_product(rows[0]) if rows else None

    def upload_image(self, content: bytes, filename: str):
        self._call('POST', f'/storage/v1/object/{IMAGE_BUCKET}/{filename}', content=content,
                   headers={'Content-Type': 'image/webp', 'Cache-Control': 'max-age=31536000', 'x-upsert': 'false'})
        return f'{self.url}/storage/v1/object/public/{IMAGE_BUCKET}/{filename}'

    # Bags --------------------------------------------------------------
    def get_bag(self, user_id):
        rows = self._call('GET', '/rest/v1/bags', params={'select': 'product_id,quantity', 'user_id': 'eq.' + user_id})
        return {r['product_id']: r['quantity'] for r in rows}

    def set_bag_items(self, user_id, items: dict[str, int]):
        upserts = [{'user_id': user_id, 'product_id': pid, 'quantity': q, 'updated_at': now_iso()} for pid, q in items.items() if q > 0]
        removals = [pid for pid, q in items.items() if q <= 0]
        if upserts:
            self._call('POST', '/rest/v1/bags', params={'on_conflict': 'user_id,product_id'}, json_body=upserts,
                       prefer='resolution=merge-duplicates,return=minimal')
        if removals:
            self._call('DELETE', '/rest/v1/bags', params={'user_id': 'eq.' + user_id,
                                                         'product_id': 'in.(' + ','.join(json.dumps(p) for p in removals) + ')'})
        return self.get_bag(user_id)

    # Orders ------------------------------------------------------------
    def create_order(self, order, items):
        created = self._call('POST', '/rest/v1/orders', json_body=order, prefer='return=representation')[0]
        self._call('POST', '/rest/v1/order_items', json_body=[{**i, 'order_id': created['id']} for i in items],
                   prefer='return=minimal')
        return created

    def update_order(self, order_id, changes):
        rows = self._call('PATCH', '/rest/v1/orders', params={'id': 'eq.' + order_id}, json_body=changes,
                          prefer='return=representation')
        return rows[0] if rows else None

    def delete_order(self, order_id):
        self._call('DELETE', '/rest/v1/orders', params={'id': 'eq.' + order_id})

    def complete_order(self, session_id, details):
        return self._call('POST', '/rest/v1/rpc/complete_order', json_body={
            'p_session_id': session_id, 'p_payment_intent': details.get('payment_intent'),
            'p_email': details.get('email'), 'p_total_cents': details.get('total_cents'),
            'p_tax_cents': details.get('tax_cents'), 'p_shipping_cents': details.get('shipping_cents'),
            'p_shipping_name': details.get('shipping_name'), 'p_shipping_address': details.get('shipping_address')})

    def expire_order(self, session_id):
        self._call('PATCH', '/rest/v1/orders', params={'stripe_session_id': 'eq.' + session_id, 'status': 'eq.pending'},
                   json_body={'status': 'expired'}, prefer='return=minimal')

    def get_order_by_session(self, session_id):
        rows = self._call('GET', '/rest/v1/orders', params={'select': '*,order_items(*)', 'stripe_session_id': 'eq.' + session_id})
        return rows[0] if rows else None

    def orders_since(self, iso_time):
        """Every order (any status) created or paid since `iso_time`, with items, for reporting."""
        return self._call('GET', '/rest/v1/orders', params={
            'select': '*,order_items(*)', 'or': f'(created_at.gte."{iso_time}",paid_at.gte."{iso_time}")',
            'order': 'created_at.asc', 'limit': '20000'})

    def list_orders(self, user_id=None, limit=100):
        params = {'select': '*,order_items(*)', 'order': 'created_at.desc', 'limit': str(limit), 'status': 'neq.pending'}
        if user_id:
            params['user_id'] = 'eq.' + user_id
        return self._call('GET', '/rest/v1/orders', params=params)


class MemoryStore:
    """In-process store with the same behaviour as the Supabase schema (tests/demo)."""

    def __init__(self, seed_path: Path | None = None):
        self.lock = threading.RLock()
        self.products, self.bags, self.orders, self.images = {}, {}, {}, {}
        self.counters = {}
        self.position = itertools.count()
        if seed_path:
            descriptions = {
                'plants': 'A living accent for your underwater landscape. Build texture, add depth, and make a small world feel a little wilder.',
                'shrimp': 'Small in size, full of character. Bring movement and detail to an established freshwater aquarium.',
                'essentials': 'Make every detail count. A purposeful addition to your aquascaping toolkit, from the first planting to the finishing trim.'}
            for p in json.loads(seed_path.read_text()):
                self.products[p['id']] = {'description': descriptions[p['category']], 'care_steps': [], 'status': 'available',
                                          'stock': None, **p, 'revision': 1, 'position': next(self.position)}

    def rate_limit_hit(self, key, limit, window_seconds):
        import time
        with self.lock:
            now = time.monotonic()
            start, count = self.counters.get(key, (now, 0))
            if now - start >= window_seconds:
                start, count = now, 0
            self.counters[key] = (start, count + 1)
            return count + 1 <= limit

    def list_products(self, include_hidden=False):
        with self.lock:
            rows = sorted(self.products.values(), key=lambda p: p['position'])
            return [clean_product(copy.deepcopy(p)) for p in rows if include_hidden or p['status'] != 'hidden']

    def get_product(self, product_id):
        with self.lock:
            p = self.products.get(product_id)
            return clean_product(copy.deepcopy(p)) if p else None

    def create_product(self, data):
        with self.lock:
            pid = secrets.token_hex(8)
            self.products[pid] = {**{k: data[k] for k in PRODUCT_FIELDS}, 'id': pid, 'revision': 1, 'position': next(self.position)}
            return self.get_product(pid)

    def update_product(self, product_id, data, revision):
        with self.lock:
            p = self.products.get(product_id)
            if not p or p['revision'] != revision:
                return None
            p.update({k: copy.deepcopy(data[k]) for k in PRODUCT_FIELDS}, revision=revision + 1)
            return self.get_product(product_id)

    def upload_image(self, content, filename):
        self.images[filename] = content
        return f'https://images.example.test/{filename}'

    def get_bag(self, user_id):
        with self.lock:
            return dict(self.bags.get(user_id, {}))

    def set_bag_items(self, user_id, items):
        with self.lock:
            bag = self.bags.setdefault(user_id, {})
            for pid, qty in items.items():
                if qty > 0:
                    bag[pid] = qty
                else:
                    bag.pop(pid, None)
            return dict(bag)

    def create_order(self, order, items):
        with self.lock:
            oid = str(uuid.uuid4())
            self.orders[oid] = {'status': 'pending', 'shipping_cents': 0, 'tax_cents': 0, 'total_cents': None,
                                'stripe_session_id': None, 'created_at': now_iso(), **order, 'id': oid,
                                'order_items': [{**i, 'order_id': oid} for i in items]}
            return copy.deepcopy(self.orders[oid])

    def update_order(self, order_id, changes):
        with self.lock:
            if order_id not in self.orders:
                return None
            self.orders[order_id].update(changes)
            return copy.deepcopy(self.orders[order_id])

    def delete_order(self, order_id):
        with self.lock:
            self.orders.pop(order_id, None)

    def _by_session(self, session_id):
        return next((o for o in self.orders.values() if o['stripe_session_id'] == session_id), None)

    def complete_order(self, session_id, details):
        with self.lock:
            o = self._by_session(session_id)
            if not o or o['status'] not in ('pending', 'expired'):
                return copy.deepcopy(o)
            o.update(status='paid', paid_at=now_iso(), stripe_payment_intent=details.get('payment_intent'),
                     email=details.get('email') or o.get('email'), total_cents=details.get('total_cents'),
                     tax_cents=details.get('tax_cents') or 0, shipping_name=details.get('shipping_name'),
                     shipping_address=details.get('shipping_address'))
            if details.get('shipping_cents') is not None:
                o['shipping_cents'] = details['shipping_cents']
            for item in o['order_items']:
                p = self.products[item['product_id']]
                if p.get('stock') is not None:
                    p['stock'] = max(p['stock'] - item['quantity'], 0)
                    if p['stock'] == 0 and p['status'] == 'available':
                        p['status'] = 'sold_out'
                    p['revision'] += 1
                if o.get('user_id'):
                    self.bags.get(o['user_id'], {}).pop(item['product_id'], None)
            return copy.deepcopy(o)

    def expire_order(self, session_id):
        with self.lock:
            o = self._by_session(session_id)
            if o and o['status'] == 'pending':
                o['status'] = 'expired'

    def get_order_by_session(self, session_id):
        with self.lock:
            return copy.deepcopy(self._by_session(session_id))

    def orders_since(self, iso_time):
        with self.lock:
            return copy.deepcopy([o for o in self.orders.values()
                                  if max(o['created_at'], o.get('paid_at') or '') >= iso_time])

    def list_orders(self, user_id=None, limit=100):
        with self.lock:
            rows = [o for o in self.orders.values() if o['status'] != 'pending' and (not user_id or o.get('user_id') == user_id)]
            return copy.deepcopy(sorted(rows, key=lambda o: o['created_at'], reverse=True)[:limit])

import hashlib
import hmac
import io
import json
import os
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

for key in ('SUPABASE_URL', 'SUPABASE_SECRET_KEY'):
    os.environ.pop(key, None)
os.environ.update({'SELLER_EMAILS': 'seller@example.com', 'STRIPE_SECRET_KEY': 'sk_test_dummy',
                   'STRIPE_WEBHOOK_SECRET': 'whsec_test', 'SITE_URL': 'https://shop.example',
                   'SHIPPING_CENTS': '1500', 'FREE_SHIPPING_OVER_CENTS': '10000'})

from fastapi.testclient import TestClient  # noqa: E402

from backend.main import ROOT, app  # noqa: E402
from backend.store import MemoryStore  # noqa: E402


class FakeAuth:
    """Tokens look like 'uid|email|confirmed'."""

    def get_user(self, token):
        try:
            uid, email, confirmed = token.split('|')
        except ValueError:
            return None
        return {'id': uid, 'email': email, 'email_confirmed': confirmed == '1'}


def headers(uid, email, confirmed=True):
    return {'Authorization': f'Bearer {uid}|{email}|{int(confirmed)}'}


ALICE = headers('11111111-1111-1111-1111-111111111111', 'a@example.com')
BOB = headers('22222222-2222-2222-2222-222222222222', 'b@example.com')
SELLER = headers('33333333-3333-3333-3333-333333333333', 'seller@example.com')


def sign(payload: bytes, secret='whsec_test'):
    t = int(time.time())
    sig = hmac.new(secret.encode(), f'{t}.'.encode() + payload, hashlib.sha256).hexdigest()
    return f't={t},v1={sig}'


class Base(unittest.TestCase):
    def setUp(self):
        app.state.store = MemoryStore(ROOT / 'products.json')
        app.state.auth = FakeAuth()
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()


class StoreTests(Base):
    def test_catalog_config_and_not_found(self):
        c = self.client
        self.assertEqual(len(c.get('/api/products').json()), 10)
        self.assertEqual(len(c.get('/api/products?category=shrimp').json()), 3)
        self.assertEqual(c.get('/api/products?q=fern').json()[0]['id'], 'java-fern')
        self.assertEqual(c.get('/api/products/missing').status_code, 404)
        self.assertTrue(c.get('/api/config').json()['checkout_enabled'])

    def test_bags_require_auth_and_are_isolated(self):
        c = self.client
        self.assertEqual(c.get('/api/bag').status_code, 401)
        self.assertEqual(c.get('/api/bag', headers={'Authorization': 'Bearer junk'}).status_code, 401)
        self.assertEqual(c.post('/api/bag/merge', json={'items': {'anubias': 2}}, headers=ALICE).json(), {'anubias': 2})
        self.assertEqual(c.post('/api/bag/merge', json={'items': {'anubias': 1}}, headers=ALICE).json(), {'anubias': 2})
        self.assertEqual(c.post('/api/bag/change', json={'product_id': 'anubias', 'delta': 1}, headers=ALICE).json(), {'anubias': 3})
        self.assertEqual(c.get('/api/bag', headers=BOB).json(), {})
        self.assertEqual(c.post('/api/bag/change', json={'product_id': 'missing', 'delta': 1}, headers=ALICE).status_code, 404)
        self.assertEqual(c.post('/api/bag/merge', json={'items': {'anubias': 100}}, headers=ALICE).status_code, 422)
        self.assertEqual(c.post('/api/bag/change', json={'product_id': 'anubias', 'delta': 0, 'remove': True}, headers=ALICE).json(), {})


class SellerTests(Base):
    def test_seller_access_requires_listed_confirmed_email(self):
        c = self.client
        self.assertEqual(c.get('/api/seller/products').status_code, 401)
        self.assertEqual(c.get('/api/seller/products', headers=ALICE).status_code, 403)
        unconfirmed = headers('33333333-3333-3333-3333-333333333333', 'seller@example.com', confirmed=False)
        self.assertEqual(c.get('/api/seller/products', headers=unconfirmed).status_code, 403)
        self.assertEqual(c.get('/api/seller/products', headers=SELLER).status_code, 200)
        self.assertTrue(c.get('/api/me', headers=SELLER).json()['is_seller'])

    def test_create_edit_visibility_and_conflicts(self):
        c = self.client
        data = {'name': 'Test aquatic plant', 'price': 9.99, 'category': 'plants', 'description': 'Detailed.',
                'care_steps': ['Attach to wood.', 'Provide low light.'], 'status': 'hidden'}
        r = c.post('/api/seller/products', json=data, headers=SELLER)
        self.assertEqual(r.status_code, 201, r.text)
        p = r.json()
        self.assertEqual(c.get('/api/products/' + p['id']).status_code, 404)
        p['status'] = 'available'
        r = c.put('/api/seller/products/' + p['id'], json=p, headers=SELLER)
        self.assertEqual(r.status_code, 200, r.text)
        saved = r.json()
        self.assertEqual(c.get('/api/products/' + p['id']).json()['care_steps'], data['care_steps'])
        self.assertEqual(c.put('/api/seller/products/' + p['id'], json=p, headers=SELLER).status_code, 409)
        for invalid in ({**saved, 'name': '  '}, {**saved, 'price': -1}, {**saved, 'image': 'javascript:alert(1)'},
                        {**saved, 'care_steps': ['']}, {**saved, 'stock': -1}):
            self.assertEqual(c.put('/api/seller/products/' + p['id'], json=invalid, headers=SELLER).status_code, 422)

    def test_sold_out_bag_rules(self):
        c = self.client
        p = c.get('/api/products/anubias').json()
        p['status'] = 'sold_out'
        self.assertEqual(c.put('/api/seller/products/anubias', json=p, headers=SELLER).status_code, 200)
        self.assertEqual(c.post('/api/bag/change', json={'product_id': 'anubias', 'delta': 1}, headers=ALICE).status_code, 409)
        self.assertEqual(c.post('/api/bag/merge', json={'items': {'anubias': 1}}, headers=ALICE).status_code, 422)

    def test_image_upload_validation(self):
        from PIL import Image
        content = io.BytesIO()
        Image.new('RGB', (16, 16), 'green').save(content, format='PNG')
        r = self.client.post('/api/seller/images', content=content.getvalue(), headers=SELLER)
        self.assertEqual(r.status_code, 201, r.text)
        filename = r.json()['url'].rsplit('/', 1)[1]
        self.assertTrue(app.state.store.images[filename].startswith(b'RIFF'))
        self.assertEqual(self.client.post('/api/seller/images', content=b'<svg onload="alert(1)"></svg>', headers=SELLER).status_code, 422)
        self.assertEqual(self.client.post('/api/seller/images', content=b'x' * (4 * 1024 * 1024 + 1), headers=SELLER).status_code, 413)
        self.assertEqual(self.client.post('/api/seller/images', content=content.getvalue(), headers=ALICE).status_code, 403)


class CheckoutTests(Base):
    def start(self, items, auth=None):
        session = SimpleNamespace(id='cs_test_123', url='https://checkout.stripe.com/c/pay/cs_test_123')
        with mock.patch('stripe.checkout.Session.create', return_value=session) as create:
            r = self.client.post('/api/checkout', json={'items': items}, headers=auth or {})
        return r, create

    def webhook(self, event):
        payload = json.dumps(event).encode()
        return self.client.post('/api/stripe/webhook', content=payload, headers={'stripe-signature': sign(payload)})

    def test_checkout_uses_server_prices_and_shipping(self):
        r, create = self.start({'anubias': 2, 'red-cherry': 3}, ALICE)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()['url'], 'https://checkout.stripe.com/c/pay/cs_test_123')
        params = create.call_args.kwargs
        self.assertEqual([l['price_data']['unit_amount'] for l in params['line_items']], [2400, 500])
        self.assertEqual(params['shipping_options'][0]['shipping_rate_data']['fixed_amount']['amount'], 1500)
        self.assertEqual(params['customer_email'], 'a@example.com')
        self.assertTrue(params['success_url'].startswith('https://shop.example/'))
        order = next(iter(app.state.store.orders.values()))
        self.assertEqual((order['subtotal_cents'], order['stripe_session_id']), (6300, 'cs_test_123'))
        # Free shipping over the threshold
        _, create = self.start({'buce-trio': 4})
        self.assertEqual(create.call_args.kwargs['shipping_options'][0]['shipping_rate_data']['fixed_amount']['amount'], 0)

    def test_checkout_rejects_unavailable_or_over_stock(self):
        store = app.state.store
        store.products['anubias']['status'] = 'sold_out'
        self.assertEqual(self.start({'anubias': 1})[0].status_code, 409)
        store.products['crypt']['stock'] = 2
        self.assertEqual(self.start({'crypt': 3})[0].status_code, 409)
        self.assertEqual(self.start({'missing': 1})[0].status_code, 409)
        self.assertEqual(self.start({'crypt': 0})[0].status_code, 422)
        self.assertEqual(self.client.post('/api/checkout', json={'items': {}}).status_code, 422)

    def test_webhook_marks_paid_once_decrements_stock_and_clears_bag(self):
        store = app.state.store
        store.products['crypt']['stock'] = 2
        self.client.post('/api/bag/merge', json={'items': {'crypt': 2, 'tweezers': 1}}, headers=ALICE)
        self.assertEqual(self.start({'crypt': 2}, ALICE)[0].status_code, 200)
        event = {'type': 'checkout.session.completed', 'data': {'object': {
            'id': 'cs_test_123', 'payment_status': 'paid', 'payment_intent': 'pi_1', 'amount_total': 4970,
            'total_details': {'amount_tax': 0, 'amount_shipping': 1500},
            'customer_details': {'email': 'a@example.com'},
            'collected_information': {'shipping_details': {'name': 'A', 'address': {'city': 'Toronto', 'country': 'CA'}}}}}}
        self.assertEqual(self.webhook(event).status_code, 200)
        self.assertEqual(self.webhook(event).status_code, 200)  # Stripe retries are idempotent
        self.assertEqual(store.products['crypt']['stock'], 0)
        self.assertEqual(store.products['crypt']['status'], 'sold_out')
        self.assertEqual(self.client.get('/api/bag', headers=ALICE).json(), {'tweezers': 1})
        order = self.client.get('/api/orders/session/cs_test_123').json()
        self.assertEqual((order['status'], order['total_cents']), ('paid', 4970))
        self.assertNotIn('shipping_address', order)
        mine = self.client.get('/api/orders', headers=ALICE).json()
        self.assertEqual(len(mine), 1)
        self.assertEqual(self.client.get('/api/orders', headers=BOB).json(), [])
        # Seller sees and fulfils it
        orders = self.client.get('/api/seller/orders', headers=SELLER).json()
        self.assertEqual(orders[0]['shipping_address']['city'], 'Toronto')
        r = self.client.post(f"/api/seller/orders/{orders[0]['id']}/status", json={'status': 'fulfilled'}, headers=SELLER)
        self.assertEqual(r.json()['status'], 'fulfilled')

    def test_webhook_rejects_bad_signature_and_handles_expiry(self):
        payload = json.dumps({'type': 'checkout.session.expired', 'data': {'object': {'id': 'cs_test_123'}}}).encode()
        r = self.client.post('/api/stripe/webhook', content=payload, headers={'stripe-signature': sign(payload, 'whsec_wrong')})
        self.assertEqual(r.status_code, 400)
        self.start({'crypt': 1})
        self.assertEqual(self.webhook(json.loads(payload)).status_code, 200)
        self.assertEqual(self.client.get('/api/orders/session/cs_test_123').json()['status'], 'expired')


class DashboardTests(Base):
    def paid_order(self, items, email, days_ago, status='paid'):
        from datetime import datetime, timedelta, timezone
        store = app.state.store
        when = (datetime.now(timezone.utc) - timedelta(days=days_ago)).isoformat()
        lines = [{'product_id': pid, 'name': store.products[pid]['name'],
                  'unit_price_cents': round(store.products[pid]['price'] * 100), 'quantity': q} for pid, q in items.items()]
        subtotal = sum(l['unit_price_cents'] * l['quantity'] for l in lines)
        o = store.create_order({'email': email, 'status': status, 'subtotal_cents': subtotal, 'shipping_cents': 1500}, lines)
        store.update_order(o['id'], {'created_at': when, 'paid_at': when if status in ('paid', 'fulfilled') else None,
                                     'total_cents': subtotal + 1500 if status in ('paid', 'fulfilled') else None})

    def test_stats_kpis_breakdowns_and_access(self):
        self.paid_order({'anubias': 2, 'red-cherry': 4}, 'a@example.com', 1)            # 6800 + 1500
        self.paid_order({'tweezers': 1}, 'b@example.com', 3, status='fulfilled')         # 1600 + 1500
        self.paid_order({'crypt': 1}, 'c@example.com', 2, status='expired')               # abandoned checkout
        self.paid_order({'java-fern': 1}, 'a@example.com', 40)                           # previous period
        app.state.store.products['crypt']['stock'] = 3
        self.assertEqual(self.client.get('/api/seller/stats', headers=ALICE).status_code, 403)
        r = self.client.get('/api/seller/stats?days=30', headers=SELLER)
        self.assertEqual(r.status_code, 200, r.text)
        s = r.json()
        c = s['current']
        self.assertEqual((c['revenue_cents'], c['orders'], c['units'], c['customers']), (11400, 2, 7, 2))
        self.assertEqual(c['average_order_cents'], 5700)
        self.assertAlmostEqual(c['checkout_completion'], 2 / 3, places=3)
        self.assertEqual(s['previous']['revenue_cents'], 3300)
        self.assertEqual(len(s['series']), 30)
        self.assertEqual(sum(b['revenue_cents'] for b in s['series']), 11400)
        self.assertEqual(s['top_products'][0]['id'], 'anubias')
        self.assertEqual({x['category']: x['revenue_cents'] for x in s['categories']}, {'plants': 4800, 'shrimp': 2000, 'essentials': 1600})
        self.assertEqual(s['to_ship']['orders'], 2)  # both paid (unfulfilled) orders, any age
        self.assertEqual([p['id'] for p in s['low_stock']], ['crypt'])
        self.assertEqual(len(self.client.get('/api/seller/stats?days=365', headers=SELLER).json()['series']), 53)
        self.assertEqual(self.client.get('/api/seller/stats?days=3', headers=SELLER).status_code, 422)


class SecurityTests(Base):
    def test_checkout_rate_limit(self):
        for _ in range(10):
            self.assertEqual(CheckoutTests.start(self, {'crypt': 1}, ALICE)[0].status_code, 200)
        r, _ = CheckoutTests.start(self, {'crypt': 1}, ALICE)
        self.assertEqual(r.status_code, 429)
        self.assertIn('Retry-After', r.headers)
        # A different signed-in customer is unaffected
        self.assertEqual(CheckoutTests.start(self, {'crypt': 1}, BOB)[0].status_code, 200)

    def test_bag_rate_limit_per_user(self):
        for _ in range(120):
            self.client.post('/api/bag/change', json={'product_id': 'crypt', 'delta': 0}, headers=ALICE)
        self.assertEqual(self.client.post('/api/bag/change', json={'product_id': 'crypt', 'delta': 0}, headers=ALICE).status_code, 429)
        self.assertEqual(self.client.post('/api/bag/change', json={'product_id': 'crypt', 'delta': 0}, headers=BOB).status_code, 200)

    def test_body_size_and_query_limits(self):
        big = b'{"items":{"a":1}' + b' ' * (65 * 1024) + b'}'
        r = self.client.post('/api/checkout', content=big, headers={'content-type': 'application/json'})
        self.assertEqual(r.status_code, 413)
        self.assertEqual(self.client.get('/api/products?q=' + 'x' * 101).status_code, 422)

    def test_public_catalog_is_edge_cacheable_private_data_is_not(self):
        self.assertIn('s-maxage', self.client.get('/api/products').headers['cache-control'])
        self.assertIn('s-maxage', self.client.get('/api/config').headers['cache-control'])
        self.assertEqual(self.client.get('/api/products', headers=ALICE).headers['cache-control'], 'no-store')
        self.assertEqual(self.client.get('/api/products/missing').headers['cache-control'], 'no-store')
        self.assertEqual(self.client.get('/api/bag', headers=ALICE).headers['cache-control'], 'no-store')

    def test_origin_secret_blocks_requests_that_skip_the_cdn(self):
        with mock.patch.dict(os.environ, {'ORIGIN_SECRET': 's' * 40}):
            self.assertEqual(self.client.get('/api/products').status_code, 403)
            ok = self.client.get('/api/products', headers={'x-origin-verify': 's' * 40, 'x-aj-client-ip': '9.9.9.9'})
            self.assertEqual(ok.status_code, 200)

    def test_junk_tokens_never_reach_supabase(self):
        from backend.auth import SupabaseAuth
        auth = SupabaseAuth('https://example.invalid', 'key')
        with mock.patch.object(auth.http, 'get') as get:
            self.assertIsNone(auth.get_user('not-a-jwt'))
            self.assertIsNone(auth.get_user('x' * 5000))
            get.assert_not_called()


if __name__ == '__main__':
    unittest.main()

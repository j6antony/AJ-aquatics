"""Stripe Checkout: server-priced sessions and a signed webhook that records paid orders."""
from __future__ import annotations

import json
import os
import time

import stripe
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from backend.auth import optional_user
from backend.security import RateLimit

router = APIRouter(prefix='/api')


def setting(name, default=''):
    return os.environ.get(name, default)


def shipping_cents(subtotal_cents: int) -> int:
    threshold = int(setting('FREE_SHIPPING_OVER_CENTS', '10000'))
    return 0 if threshold and subtotal_cents >= threshold else int(setting('SHIPPING_CENTS', '1500'))


def site_url(request: Request) -> str:
    """Where Stripe sends shoppers back. SITE_URL wins; otherwise the browser's own origin
    (behind CloudFront the API sees the API Gateway host, not the shop's)."""
    if setting('SITE_URL'):
        return setting('SITE_URL').rstrip('/')
    origin = request.headers.get('origin', '')
    if origin.startswith('https://') or origin.startswith('http://localhost') or origin.startswith('http://127.0.0.1'):
        return origin.rstrip('/')
    return str(request.base_url).rstrip('/')


def checkout_enabled():
    return bool(setting('STRIPE_SECRET_KEY'))


class CheckoutRequest(BaseModel):
    items: dict[str, int] = Field(min_length=1, max_length=100)


@router.post('/checkout')
def create_checkout(data: CheckoutRequest, request: Request, user=Depends(optional_user),
                    _=Depends(RateLimit('checkout', 10, 600)), __=Depends(RateLimit('checkout-ip', 20, 600, per_user=False))):
    if not checkout_enabled():
        raise HTTPException(503, 'Checkout is not available yet. Please check back soon.')
    store = request.app.state.store
    products = {p['id']: p for p in store.list_products()}
    lines, items, subtotal = [], [], 0
    for pid, qty in data.items.items():
        p = products.get(pid)
        if isinstance(qty, bool) or not 1 <= qty <= 99:
            raise HTTPException(422, 'Invalid bag quantities')
        if not p or p['status'] != 'available':
            raise HTTPException(409, f'{p["name"] if p else "An item"} is no longer available. Please update your bag.')
        if p.get('stock') is not None and qty > p['stock']:
            raise HTTPException(409, f'Only {p["stock"]} × {p["name"]} left in stock. Please update your bag.')
        cents = round(p['price'] * 100)
        subtotal += cents * qty
        items.append({'product_id': pid, 'name': p['name'], 'unit_price_cents': cents, 'quantity': qty})
        product_data = {'name': p['name'], 'metadata': {'product_id': pid}}
        if p.get('sub'):
            product_data['description'] = p['sub']
        if p.get('image', '').startswith('https://'):
            product_data['images'] = [p['image']]
        lines.append({'quantity': qty, 'price_data': {'currency': 'cad', 'unit_amount': cents, 'product_data': product_data}})

    ship = shipping_cents(subtotal)
    order = store.create_order({'user_id': user['id'] if user else None, 'email': user['email'] if user else None,
                                'status': 'pending', 'currency': 'cad', 'subtotal_cents': subtotal,
                                'shipping_cents': ship}, items)
    site = site_url(request)
    params = {
        'mode': 'payment',
        'line_items': lines,
        'client_reference_id': order['id'],
        'metadata': {'order_id': order['id']},
        'payment_intent_data': {'metadata': {'order_id': order['id']}},
        'shipping_address_collection': {'allowed_countries': [c.strip() for c in setting('SHIP_TO_COUNTRIES', 'CA').split(',')]},
        'shipping_options': [{'shipping_rate_data': {
            'type': 'fixed_amount', 'display_name': 'Free shipping' if ship == 0 else 'Insulated tracked shipping',
            'fixed_amount': {'amount': ship, 'currency': 'cad'},
            'delivery_estimate': {'minimum': {'unit': 'business_day', 'value': 2}, 'maximum': {'unit': 'business_day', 'value': 6}}}}],
        'phone_number_collection': {'enabled': True},
        'success_url': site + '/?session_id={CHECKOUT_SESSION_ID}#order-confirmed',
        'cancel_url': site + '/#checkout-cancelled',
        'expires_at': int(time.time()) + 60 * 60,
    }
    if user:
        params['customer_email'] = user['email']
    if setting('STRIPE_AUTOMATIC_TAX') == '1':
        params['automatic_tax'] = {'enabled': True}
    try:
        session = stripe.checkout.Session.create(api_key=setting('STRIPE_SECRET_KEY'), idempotency_key='order-' + order['id'], **params)
    except stripe.StripeError as error:
        store.delete_order(order['id'])
        raise HTTPException(502, 'We could not start checkout. Please try again.') from error
    store.update_order(order['id'], {'stripe_session_id': session.id})
    return {'url': session.url}


def _shipping(session):
    details = (session.get('collected_information') or {}).get('shipping_details') or session.get('shipping_details') or {}
    return details.get('name'), details.get('address')


@router.post('/stripe/webhook')
async def stripe_webhook(request: Request):
    secret = setting('STRIPE_WEBHOOK_SECRET')
    if not secret:
        raise HTTPException(503, 'Webhook not configured')
    payload = await request.body()
    try:
        stripe.Webhook.construct_event(payload, request.headers.get('stripe-signature', ''), secret)
    except (ValueError, stripe.SignatureVerificationError):
        raise HTTPException(400, 'Invalid signature')
    event = json.loads(payload)
    session = event['data']['object']
    store = request.app.state.store
    kind = event['type']
    if kind in ('checkout.session.completed', 'checkout.session.async_payment_succeeded') and session.get('payment_status') == 'paid':
        name, address = _shipping(session)
        totals = session.get('total_details') or {}
        store.complete_order(session['id'], {
            'payment_intent': session.get('payment_intent'),
            'email': (session.get('customer_details') or {}).get('email'),
            'total_cents': session.get('amount_total'),
            'tax_cents': totals.get('amount_tax'),
            'shipping_cents': totals.get('amount_shipping'),
            'shipping_name': name, 'shipping_address': address})
    elif kind in ('checkout.session.expired', 'checkout.session.async_payment_failed'):
        store.expire_order(session['id'])
    return {'received': True}


@router.get('/orders/session/{session_id}')
def order_by_session(session_id: str, request: Request, _=Depends(RateLimit('order-lookup', 60, 60, per_user=False))):
    """Confirmation page lookup. Checkout session ids are unguessable; no address is returned."""
    if not session_id.startswith('cs_') or len(session_id) > 255:
        raise HTTPException(404, 'Order not found')
    order = request.app.state.store.get_order_by_session(session_id)
    if not order:
        raise HTTPException(404, 'Order not found')
    return public_order(order)


def public_order(order):
    return {key: order.get(key) for key in ('id', 'status', 'currency', 'subtotal_cents', 'shipping_cents', 'tax_cents',
                                             'total_cents', 'created_at', 'paid_at', 'fulfilled_at', 'order_items')}

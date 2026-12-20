"""Sales KPIs for the admin dashboard, computed from orders in the store's local timezone."""
from __future__ import annotations

import os
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

SOLD = ('paid', 'fulfilled')


def _when(order, key='paid_at'):
    value = order.get(key) or order.get('created_at')
    return datetime.fromisoformat(value.replace('Z', '+00:00')) if value else None


def _total(order):
    return order.get('total_cents') if order.get('total_cents') is not None else \
        (order.get('subtotal_cents') or 0) + (order.get('shipping_cents') or 0)


def _summary(orders, start, end):
    sold = [o for o in orders if o['status'] in SOLD and start <= _when(o) < end]
    started = [o for o in orders if start <= _when(o, 'created_at') < end
               and (o['status'] != 'pending' or _when(o, 'created_at') < end - timedelta(hours=1))]
    revenue = sum(_total(o) for o in sold)
    units = sum(i['quantity'] for o in sold for i in o.get('order_items') or [])
    return {
        'revenue_cents': revenue,
        'orders': len(sold),
        'average_order_cents': round(revenue / len(sold)) if sold else 0,
        'units': units,
        'customers': len({(o.get('email') or o['id']).lower() for o in sold}),
        'checkout_completion': round(len([o for o in started if o['status'] in SOLD]) / len(started), 4) if started else None,
    }, sold


def sales_stats(store, days: int, now: datetime | None = None):
    tz = ZoneInfo(os.environ.get('STORE_TIMEZONE', 'America/Toronto'))
    now = (now or datetime.now(timezone.utc)).astimezone(tz)
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    start = today - timedelta(days=days - 1)
    prev_start = start - timedelta(days=days)
    orders = store.orders_since(prev_start.astimezone(timezone.utc).isoformat())
    current, sold = _summary(orders, start, now + timedelta(seconds=1))
    previous, _ = _summary(orders, prev_start, start)

    # Revenue over time: daily buckets up to 90 days, weekly beyond.
    step = 1 if days <= 90 else 7
    buckets = {}
    cursor = start
    while cursor <= today:
        buckets[cursor.date().isoformat()] = {'date': cursor.date().isoformat(), 'revenue_cents': 0, 'orders': 0}
        cursor += timedelta(days=step)
    keys = sorted(buckets)
    for o in sold:
        day = _when(o).astimezone(tz).date()
        key = max(k for k in keys if k <= day.isoformat())
        buckets[key]['revenue_cents'] += _total(o)
        buckets[key]['orders'] += 1

    products = {p['id']: p for p in store.list_products(include_hidden=True)}
    by_product = defaultdict(lambda: {'revenue_cents': 0, 'units': 0})
    by_category = defaultdict(lambda: {'revenue_cents': 0, 'units': 0})
    for o in sold:
        for i in o.get('order_items') or []:
            line = i['unit_price_cents'] * i['quantity']
            p = by_product[i['product_id']]
            p['revenue_cents'] += line
            p['units'] += i['quantity']
            p['name'] = products.get(i['product_id'], {}).get('name') or i['name']
            c = by_category[products.get(i['product_id'], {}).get('category', 'other')]
            c['revenue_cents'] += line
            c['units'] += i['quantity']

    to_ship = [o for o in store.list_orders(limit=500) if o['status'] == 'paid']
    return {
        'days': days, 'timezone': str(tz), 'bucket_days': step,
        'current': current, 'previous': previous,
        'series': [buckets[k] for k in keys],
        'top_products': sorted(({'id': k, **v} for k, v in by_product.items()), key=lambda p: -p['revenue_cents'])[:8],
        'categories': [{'category': k, **by_category[k]} for k in ('plants', 'shrimp', 'essentials', 'other') if k in by_category],
        'to_ship': {'orders': len(to_ship), 'oldest_paid_at': min((o.get('paid_at') or o['created_at'] for o in to_ship), default=None)},
        'low_stock': [{'id': p['id'], 'name': p['name'], 'stock': p['stock'], 'status': p['status']}
                      for p in products.values() if p.get('stock') is not None and p['stock'] <= 5 and p['status'] != 'hidden'],
    }

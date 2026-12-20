"""Abuse protection: trusted client IPs, request-size caps, origin locking and rate limits.

Network-level DDoS (floods of packets/requests) is absorbed by the host's edge
(Vercel Firewall / CloudFront + AWS Shield Standard). This module protects the
application layer: it stops one client from burning through the database,
Stripe or the function budget, and it never trusts spoofable headers.
"""
from __future__ import annotations

import hashlib
import hmac
import os

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

MAX_JSON_BYTES = 64 * 1024
MAX_UPLOAD_BYTES = 4 * 1024 * 1024
UPLOAD_PATHS = ('/api/seller/images',)


def client_ip(request: Request) -> str:
    """The visitor's IP, read only from headers our own edge sets and overwrites."""
    if os.environ.get('VERCEL'):
        # Vercel overwrites X-Forwarded-For / X-Vercel-Forwarded-For to prevent spoofing.
        forwarded = request.headers.get('x-vercel-forwarded-for') or request.headers.get('x-forwarded-for', '')
        if forwarded:
            return forwarded.split(',')[0].strip()
    if os.environ.get('ORIGIN_SECRET'):
        # AWS: a CloudFront Function overwrites this header with the viewer IP; requests that
        # skip CloudFront are rejected by origin_guard before reaching here.
        ip = request.headers.get('x-aj-client-ip')
        if ip:
            return ip.strip()
    return request.client.host if request.client else 'unknown'


async def origin_guard(request: Request, call_next):
    """Body-size limits for every request, and (on AWS) refuse traffic that bypassed CloudFront."""
    secret = os.environ.get('ORIGIN_SECRET')
    if secret and request.url.path.startswith('/api/') and not hmac.compare_digest(
            request.headers.get('x-origin-verify', ''), secret):
        return JSONResponse({'detail': 'Forbidden'}, status_code=403)
    if request.method in ('POST', 'PUT', 'PATCH'):
        limit = MAX_UPLOAD_BYTES if request.url.path in UPLOAD_PATHS else MAX_JSON_BYTES
        try:
            length = int(request.headers.get('content-length') or 0)
        except ValueError:
            return JSONResponse({'detail': 'Invalid Content-Length'}, status_code=400)
        if length > limit:
            return JSONResponse({'detail': 'Request is too large'}, status_code=413)
    return await call_next(request)


class RateLimit:
    """FastAPI dependency: at most `limit` calls per `window` seconds per client.

    Keyed by the signed-in user when there is one (cannot be spoofed), otherwise by a
    hash of the client IP (raw IPs are never stored). Counters live in the shared
    database so the limit holds across all serverless instances.
    """

    def __init__(self, name: str, limit: int, window: int, per_user: bool = True):
        self.name, self.limit, self.window, self.per_user = name, limit, window, per_user

    def __call__(self, request: Request):
        who = None
        if self.per_user:
            from backend.auth import optional_user
            user = optional_user(request)
            who = 'u:' + user['id'] if user else None
        if not who:
            who = 'ip:' + hashlib.sha256(client_ip(request).encode()).hexdigest()[:32]
        allowed = request.app.state.store.rate_limit_hit(f'{self.name}:{who}', self.limit, self.window)
        if not allowed:
            raise HTTPException(429, 'You’re going a little fast. Please wait a moment and try again.',
                                headers={'Retry-After': str(self.window)})

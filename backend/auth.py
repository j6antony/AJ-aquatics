"""Customer and seller authentication backed by Supabase Auth.

The browser signs in with supabase-js and sends its access token as
`Authorization: Bearer <token>`. The backend asks Supabase who the token belongs
to (short cache) instead of trusting anything sent by the client.
"""
from __future__ import annotations

import hashlib
import os
import threading
import time

import httpx
from fastapi import HTTPException, Request


class SupabaseAuth:
    def __init__(self, url: str, publishable_key: str, cache_seconds: int = 60):
        self.http = httpx.Client(base_url=url.rstrip('/'), headers={'apikey': publishable_key}, timeout=10)
        self.cache, self.cache_seconds, self.lock = {}, cache_seconds, threading.Lock()

    def get_user(self, token: str):
        # Cheap rejection of junk before any network call: Supabase access tokens are JWTs.
        if len(token) > 4096 or token.count('.') != 2:
            return None
        key = hashlib.sha256(token.encode()).hexdigest()
        now = time.monotonic()
        with self.lock:
            hit = self.cache.get(key)
            if hit and hit[0] > now:
                return hit[1]
        try:
            response = self.http.get('/auth/v1/user', headers={'Authorization': 'Bearer ' + token})
        except httpx.HTTPError:
            raise HTTPException(503, 'Sign-in is temporarily unavailable. Please try again.')
        if response.status_code != 200:
            with self.lock:  # remember rejected tokens briefly so floods of bad tokens stay cheap
                self.cache[key] = (now + self.cache_seconds, None)
            return None
        data = response.json()
        user = {'id': data['id'], 'email': (data.get('email') or '').lower(),
                'email_confirmed': bool(data.get('email_confirmed_at') or data.get('confirmed_at'))}
        with self.lock:
            if len(self.cache) > 5000:
                self.cache.clear()
            self.cache[key] = (now + self.cache_seconds, user)
        return user


class NoAuth:
    """Used when Supabase is not configured: every request is a guest."""

    def get_user(self, token):
        return None


def seller_emails():
    return {e.strip().lower() for e in os.environ.get('SELLER_EMAILS', '').split(',') if e.strip()}


def bearer(request: Request):
    header = request.headers.get('authorization', '')
    return header[7:].strip() if header.lower().startswith('bearer ') else ''


def with_role(user):
    return {**user, 'is_seller': bool(user['email_confirmed'] and user['email'] in seller_emails())}


def optional_user(request: Request):
    token = bearer(request)
    if not token:
        return None
    user = request.app.state.auth.get_user(token)
    return with_role(user) if user else None


def current_user(request: Request):
    user = optional_user(request)
    if not user:
        raise HTTPException(401, 'Sign in to access your account')
    return user


def seller_user(request: Request):
    user = current_user(request)
    if not user['is_seller']:
        raise HTTPException(403, 'This account does not have access to the seller workspace.')
    return user

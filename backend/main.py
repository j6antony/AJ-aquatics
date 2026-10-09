"""AJ Aquatics: FastAPI catalog, accounts and saved bags. No hosted services."""
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager, closing
from pathlib import Path
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent
DB = os.environ.get('AJ_DATABASE', str(ROOT / 'aquatics.sqlite3'))
app = FastAPI(title='AJ Aquatics', version='1.0.0')

@contextmanager
def database():
    with closing(sqlite3.connect(DB, timeout=15)) as conn, conn:
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA foreign_keys = ON')
        yield conn

with database() as db:
    db.executescript('''
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, password TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS bags (user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, product_id TEXT, quantity INTEGER CHECK(quantity BETWEEN 1 AND 99), PRIMARY KEY(user_id,product_id));
    CREATE TABLE IF NOT EXISTS attempts (ip TEXT PRIMARY KEY, count INTEGER NOT NULL, started INTEGER NOT NULL);
    ''')

from backend.catalog import install_catalog
get_products, get_product = install_catalog(app, database, ROOT)

@app.middleware('http')
async def same_origin(request: Request, call_next):
    if request.method in {'POST','PUT','PATCH','DELETE'}:
        # JSON and same-origin browser requests protect cookie-authenticated writes.
        origin = request.headers.get('origin')
        from urllib.parse import urlsplit
        if request.headers.get('sec-fetch-site') == 'cross-site' or (origin and urlsplit(origin).netloc != request.headers.get('host')):
            from fastapi.responses import JSONResponse
            return JSONResponse({'detail':'Cross-origin request rejected'}, status_code=403)
    response = await call_next(request)
    if request.url.path.startswith('/api/'):
        response.headers['Cache-Control'] = 'no-store'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    return response

class Credentials(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=10, max_length=128)

class BagChange(BaseModel):
    product_id: str
    delta: int = Field(ge=-1, le=1, strict=True)
    remove: bool = False

class Merge(BaseModel):
    items: dict[str, int] = Field(default_factory=dict, max_length=100)

def password_hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1).hex()

def current_user(request: Request):
    token = hashlib.sha256(request.cookies.get('aj_session','').encode()).hexdigest()
    with database() as db:
        row = db.execute('SELECT users.id, email FROM users JOIN sessions ON users.id=sessions.user_id WHERE token=? AND expires>?', (token, int(time.time()))).fetchone()
    if not row:
        raise HTTPException(401, 'Sign in to access your account')
    return dict(row)

def limit_auth(request):
    ip = request.client.host if request.client else 'local'
    now = int(time.time())
    with database() as db:
        db.execute('DELETE FROM attempts WHERE started < ?', (now-900,))
        row = db.execute('SELECT count FROM attempts WHERE ip=?', (ip,)).fetchone()
        if row and row['count'] >= 30:
            raise HTTPException(429, 'Too many attempts. Please try again in 15 minutes.')
        db.execute('INSERT INTO attempts VALUES (?,1,?) ON CONFLICT(ip) DO UPDATE SET count=count+1', (ip, now))

def session(response, user_id):
    token = secrets.token_urlsafe(32)
    with database() as db:
        db.execute('DELETE FROM sessions WHERE expires<=?', (int(time.time()),))
        db.execute('INSERT INTO sessions VALUES (?,?,?)', (hashlib.sha256(token.encode()).hexdigest(), user_id, int(time.time())+604800))
    response.set_cookie('aj_session', token, max_age=604800, httponly=True, samesite='lax', secure=os.environ.get('AJ_COOKIE_SECURE') == '1', path='/')

@app.get('/api/health')
def health():
    return {'status':'ok'}

@app.get('/api/products')
def products(q: str = '', category: str | None = None):
    return [p for p in get_products() if (not category or p['category']==category) and q.casefold() in (p['name']+' '+p['sub']+' '+p['description']).casefold()]

@app.get('/api/products/{product_id}')
def product(product_id: str):
    return get_product(product_id)

@app.post('/api/auth/signup', status_code=201)
def signup(data: Credentials, request: Request, response: Response):
    limit_auth(request)
    email=data.email.strip().lower()
    if not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', email):
        raise HTTPException(422, 'Enter a valid email address')
    salt=secrets.token_hex(16)
    hashed=password_hash(data.password,salt)
    try:
        with database() as db:
            user_id=db.execute('INSERT INTO users(email,salt,password) VALUES (?,?,?)',(email,salt,hashed)).lastrowid
    except sqlite3.IntegrityError:
        raise HTTPException(409, 'Unable to create this account. Try signing in.')
    session(response,user_id)
    return {'id':user_id,'email':email}

@app.post('/api/auth/login')
def login(data: Credentials, request: Request, response: Response):
    limit_auth(request)
    with database() as db:
        row=db.execute('SELECT * FROM users WHERE email=?',(data.email.strip().lower(),)).fetchone()
    actual=password_hash(data.password,row['salt'] if row else '00'*16)
    if not row or not hmac.compare_digest(actual,row['password']):
        raise HTTPException(401,'Incorrect email or password')
    session(response,row['id'])
    return {'id':row['id'],'email':row['email']}

@app.get('/api/auth/me')
def me(user=Depends(current_user)):
    return user

@app.post('/api/auth/logout')
def logout(request: Request, response: Response):
    token=hashlib.sha256(request.cookies.get('aj_session','').encode()).hexdigest()
    with database() as db:
        db.execute('DELETE FROM sessions WHERE token=?',(token,))
    response.delete_cookie('aj_session',path='/')
    return {'ok':True}

def read_bag(db,user_id):
    return {row['product_id']:row['quantity'] for row in db.execute('SELECT product_id,quantity FROM bags WHERE user_id=?',(user_id,))}

@app.get('/api/bag')
def bag(user=Depends(current_user)):
    with database() as db:
        return read_bag(db,user['id'])

@app.post('/api/bag/merge')
def merge(data: Merge,user=Depends(current_user)):
    available = {p['id'] for p in get_products() if p['status'] == 'available'}
    if any(k not in available or isinstance(v,bool) or not 1<=v<=99 for k,v in data.items.items()):
        raise HTTPException(422,'Invalid bag items')
    with database() as db:
        for pid,qty in data.items.items():
            db.execute('INSERT INTO bags VALUES (?,?,?) ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=MAX(quantity,excluded.quantity)',(user['id'],pid,qty))
        return read_bag(db,user['id'])

@app.post('/api/bag/change')
def change(data: BagChange,user=Depends(current_user)):
    item = get_product(data.product_id, include_hidden=True)
    if data.delta > 0 and not data.remove and item['status'] != 'available':
        raise HTTPException(409, 'This product is currently unavailable')
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        qty=read_bag(db,user['id']).get(data.product_id,0)
        qty=0 if data.remove else max(0,min(99,qty+data.delta))
        if qty:
            db.execute('INSERT INTO bags VALUES (?,?,?) ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=excluded.quantity',(user['id'],data.product_id,qty))
        else:
            db.execute('DELETE FROM bags WHERE user_id=? AND product_id=?',(user['id'],data.product_id))
        return read_bag(db,user['id'])

DIST = ROOT.parent/'frontend'/'dist'
if DIST.exists():
    app.mount('/',StaticFiles(directory=DIST,html=True),name='frontend')

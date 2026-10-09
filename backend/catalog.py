"""Persistent catalog and loopback-only seller tools."""
import io
import ipaddress
import json
import os
import secrets
import warnings
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.staticfiles import StaticFiles
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field, field_validator

class ProductInput(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    category: Literal['plants', 'shrimp', 'essentials'] = 'plants'
    price: float = Field(ge=0, le=100000, allow_inf_nan=False)
    sub: str = Field(default='', max_length=300)
    badge: str = Field(default='', max_length=60)
    image: str = Field(default='', max_length=2000)
    description: str = Field(default='', max_length=12000)
    care_steps: list[str] = Field(default_factory=list, max_length=30)
    status: Literal['available', 'sold_out', 'hidden'] = 'available'
    revision: int = Field(default=0, ge=0)

    @field_validator('name')
    @classmethod
    def name_not_blank(cls, value):
        if not value.strip():
            raise ValueError('Enter a product name')
        return value.strip()

    @field_validator('image')
    @classmethod
    def safe_image(cls, value):
        value = value.strip()
        parsed = urlsplit(value)
        if value and not (parsed.scheme in ('http', 'https') and parsed.hostname and not parsed.username):
            import re
            if not re.fullmatch(r'/uploads/[a-f0-9]{32}\.webp', value):
                raise ValueError('Use an http(s) image URL or upload a photo')
        return value

    @field_validator('care_steps')
    @classmethod
    def care_limits(cls, value):
        if any(not step.strip() or len(step) > 2000 for step in value):
            raise ValueError('Each care step must contain 1–2000 characters')
        return [step.strip() for step in value]


def local_seller(request: Request):
    """Never grant seller access based on a customer account or forwarded IP."""
    try:
        local = ipaddress.ip_address(request.client.host).is_loopback
    except (ValueError, AttributeError):
        local = False
    host = urlsplit('http://' + request.headers.get('host', '')).hostname
    if (not local or host not in ('127.0.0.1', 'localhost', '::1')
        or request.headers.get('x-aj-seller') != 'local'
        or request.headers.get('sec-fetch-site') == 'cross-site'
        or any(h in request.headers for h in ('forwarded', 'x-forwarded-for', 'x-forwarded-host'))):
        raise HTTPException(403, 'Seller tools are available only on this computer through localhost.')


def install_catalog(app, database, root):
    uploads = Path(os.environ.get('AJ_UPLOADS', str(root / 'uploads')))
    uploads.mkdir(parents=True, exist_ok=True)
    with database() as db:
        db.execute('CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, data TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1)')
        db.execute('CREATE TABLE IF NOT EXISTS catalog_migrations (name TEXT PRIMARY KEY)')
        if not db.execute("SELECT 1 FROM catalog_migrations WHERE name='seed-v1'").fetchone():
            for original in json.loads((root/'products.json').read_text()):
                p = ProductInput(**original).model_dump()
                category = p['category']
                p['description'] = ('A living accent for your underwater landscape. Build texture, add depth, and make a small world feel a little wilder.' if category == 'plants' else 'Small in size, full of character. Bring movement and detail to an established freshwater aquarium.' if category == 'shrimp' else 'Make every detail count. A purposeful addition to your aquascaping toolkit, from the first planting to the finishing trim.')
                db.execute('INSERT OR IGNORE INTO products VALUES (?,?,1)', (original['id'], json.dumps(p)))
            db.execute("INSERT INTO catalog_migrations VALUES ('seed-v1')")

    def decode(row):
        return {**json.loads(row['data']), 'id': row['id'], 'revision': row['revision']}

    def get_products(include_hidden=False):
        with database() as db:
            result = [decode(row) for row in db.execute('SELECT * FROM products ORDER BY rowid')]
        return result if include_hidden else [p for p in result if p['status'] != 'hidden']

    def get_product(product_id, include_hidden=False):
        with database() as db:
            row = db.execute('SELECT * FROM products WHERE id=?', (product_id,)).fetchone()
        if not row or (not include_hidden and json.loads(row['data'])['status'] == 'hidden'):
            raise HTTPException(404, 'Product not found')
        return decode(row)

    router = APIRouter(prefix='/api/seller', dependencies=[Depends(local_seller)])

    @router.get('/products')
    def list_all():
        return get_products(True)

    @router.post('/products', status_code=201)
    def create_product(data: ProductInput):
        product_id = secrets.token_hex(8)
        with database() as db:
            db.execute('INSERT INTO products VALUES (?,?,1)', (product_id, data.model_dump_json()))
        return get_product(product_id, True)

    @router.put('/products/{product_id}')
    def update_product(product_id: str, data: ProductInput):
        get_product(product_id, True)
        with database() as db:
            changed = db.execute('UPDATE products SET data=?, revision=revision+1 WHERE id=? AND revision=?', (data.model_dump_json(), product_id, data.revision)).rowcount
            if not changed:
                raise HTTPException(409, 'This product changed in another window. Reload the saved version before editing again.')
        return get_product(product_id, True)

    @router.post('/images', status_code=201)
    async def upload_image(request: Request):
        content = bytearray()
        async for chunk in request.stream():
            content.extend(chunk)
            if len(content) > 8 * 1024 * 1024:
                raise HTTPException(413, 'Choose an image smaller than 8 MB')
        try:
            with warnings.catch_warnings():
                warnings.simplefilter('error', Image.DecompressionBombWarning)
                with Image.open(io.BytesIO(content)) as picture:
                    if picture.format not in ('JPEG', 'PNG', 'WEBP') or picture.width * picture.height > 25000000:
                        raise ValueError()
                    from PIL import ImageOps
                    picture = ImageOps.exif_transpose(picture)
                    picture.thumbnail((2000, 2000))
                    picture = picture.convert('RGBA' if 'A' in picture.getbands() else 'RGB')
                    filename = secrets.token_hex(16) + '.webp'
                    picture.save(uploads / filename, 'WEBP', quality=88)
        except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
            raise HTTPException(422, 'Choose a valid JPG, PNG or WebP image under 25 megapixels')
        return {'url': '/uploads/' + filename}

    app.include_router(router)
    app.mount('/uploads', StaticFiles(directory=uploads), name='uploads')
    return get_products, get_product

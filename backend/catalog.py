"""Product validation and the seller workspace API (Supabase-authenticated sellers only)."""
import io
import re
import secrets
import warnings
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field, field_validator

from backend.auth import seller_user
from backend.security import RateLimit

MAX_IMAGE_BYTES = 4 * 1024 * 1024  # under Vercel (4.5 MB) and AWS Lambda (6 MB) request limits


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
    stock: int | None = Field(default=None, ge=0, le=100000)
    revision: int = Field(default=0, ge=0)

    @field_validator('name')
    @classmethod
    def name_not_blank(cls, value):
        if not value.strip():
            raise ValueError('Enter a product name')
        return value.strip()

    @field_validator('price')
    @classmethod
    def whole_cents(cls, value):
        return round(value, 2)

    @field_validator('image')
    @classmethod
    def safe_image(cls, value):
        value = value.strip()
        parsed = urlsplit(value)
        if value and not (parsed.scheme == 'https' or (parsed.scheme == 'http' and parsed.hostname in ('localhost', '127.0.0.1'))):
            raise ValueError('Use an https image URL or upload a photo')
        if value and (not parsed.hostname or parsed.username):
            raise ValueError('Use an https image URL or upload a photo')
        return value

    @field_validator('care_steps')
    @classmethod
    def care_limits(cls, value):
        if any(not step.strip() or len(step) > 2000 for step in value):
            raise ValueError('Each care step must contain 1–2000 characters')
        return [step.strip() for step in value]


def process_image(content: bytes) -> bytes:
    """Validate an upload and re-encode it as a metadata-free WebP (max 2000px)."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(content)) as picture:
                if picture.format not in ('JPEG', 'PNG', 'WEBP') or picture.width * picture.height > 25_000_000:
                    raise ValueError()
                picture = ImageOps.exif_transpose(picture)
                picture.thumbnail((2000, 2000))
                picture = picture.convert('RGBA' if 'A' in picture.getbands() else 'RGB')
                out = io.BytesIO()
                picture.save(out, 'WEBP', quality=88)
                return out.getvalue()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise HTTPException(422, 'Choose a valid JPG, PNG or WebP image under 25 megapixels')


class OrderStatus(BaseModel):
    status: Literal['paid', 'fulfilled', 'cancelled']


router = APIRouter(prefix='/api/seller', dependencies=[Depends(seller_user), Depends(RateLimit('seller', 600, 600))])


def store(request: Request):
    return request.app.state.store


@router.get('/products')
def list_all(request: Request):
    return store(request).list_products(include_hidden=True)


@router.post('/products', status_code=201)
def create_product(data: ProductInput, request: Request):
    return store(request).create_product(data.model_dump())


@router.put('/products/{product_id}')
def update_product(product_id: str, data: ProductInput, request: Request):
    s = store(request)
    if not s.get_product(product_id):
        raise HTTPException(404, 'Product not found')
    updated = s.update_product(product_id, data.model_dump(), data.revision)
    if not updated:
        raise HTTPException(409, 'This product changed in another window. Reload the saved version before editing again.')
    return updated


@router.post('/images', status_code=201)
async def upload_image(request: Request, _=Depends(RateLimit('upload', 60, 600))):
    content = bytearray()
    async for chunk in request.stream():
        content.extend(chunk)
        if len(content) > MAX_IMAGE_BYTES:
            raise HTTPException(413, 'Choose an image smaller than 4 MB')
    webp = process_image(bytes(content))
    return {'url': store(request).upload_image(webp, secrets.token_hex(16) + '.webp')}


@router.get('/stats')
def stats(request: Request, days: int = Query(30, ge=7, le=366)):
    from backend.stats import sales_stats
    return sales_stats(store(request), days)


@router.get('/orders')
def list_orders(request: Request):
    return store(request).list_orders(limit=200)


@router.post('/orders/{order_id}/status')
def set_order_status(order_id: str, data: OrderStatus, request: Request):
    if not re.fullmatch(r'[0-9a-f-]{36}', order_id):
        raise HTTPException(404, 'Order not found')
    from backend.store import now_iso
    changes = {'status': data.status, 'fulfilled_at': now_iso() if data.status == 'fulfilled' else None}
    order = store(request).update_order(order_id, changes)
    if not order:
        raise HTTPException(404, 'Order not found')
    return order

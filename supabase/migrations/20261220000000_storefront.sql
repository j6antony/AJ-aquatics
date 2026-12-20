-- AJ Aquatics storefront schema: catalog, saved bags, orders (Stripe) and product images.
-- The FastAPI backend uses the service-role key; browsers only read the public catalog directly.

create table if not exists public.products (
  id text primary key,
  name text not null check (length(btrim(name)) between 1 and 160),
  category text not null default 'plants' check (category in ('plants','shrimp','essentials')),
  price numeric(10,2) not null check (price >= 0 and price <= 100000),
  sub text not null default '',
  badge text not null default '',
  image text not null default '',
  description text not null default '',
  care_steps jsonb not null default '[]'::jsonb,
  status text not null default 'hidden' check (status in ('available','sold_out','hidden')),
  stock integer check (stock is null or stock >= 0),
  revision integer not null default 1,
  position bigint generated always as identity,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.bags (
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id text not null references public.products(id) on delete cascade,
  quantity integer not null check (quantity between 1 and 99),
  updated_at timestamptz not null default now(),
  primary key (user_id, product_id)
);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  email text,
  status text not null default 'pending' check (status in ('pending','paid','fulfilled','cancelled','expired')),
  currency text not null default 'cad',
  subtotal_cents integer not null check (subtotal_cents >= 0),
  shipping_cents integer not null default 0,
  tax_cents integer not null default 0,
  total_cents integer,
  stripe_session_id text unique,
  stripe_payment_intent text,
  shipping_name text,
  shipping_address jsonb,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  fulfilled_at timestamptz
);
create index if not exists orders_user_idx on public.orders(user_id, created_at desc);

create table if not exists public.order_items (
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id text not null references public.products(id),
  name text not null,
  unit_price_cents integer not null check (unit_price_cents >= 0),
  quantity integer not null check (quantity between 1 and 99),
  primary key (order_id, product_id)
);
create index if not exists order_items_product_idx on public.order_items(product_id);

-- Row level security: everything is locked down except reading the visible catalog.
alter table public.products enable row level security;
alter table public.bags enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;

drop policy if exists "Visible products are public" on public.products;
create policy "Visible products are public" on public.products
  for select to anon, authenticated using (status <> 'hidden');

-- Marks a Stripe-paid order exactly once, decrements tracked stock and clears the buyer's bag.
create or replace function public.complete_order(
  p_session_id text, p_payment_intent text, p_email text, p_total_cents integer,
  p_tax_cents integer, p_shipping_cents integer, p_shipping_name text, p_shipping_address jsonb)
returns public.orders
language plpgsql security definer set search_path = public as $$
declare o public.orders;
begin
  update public.orders set status = 'paid', paid_at = now(), stripe_payment_intent = p_payment_intent,
    email = coalesce(p_email, email), total_cents = p_total_cents, tax_cents = coalesce(p_tax_cents, 0),
    shipping_cents = coalesce(p_shipping_cents, shipping_cents), shipping_name = p_shipping_name,
    shipping_address = p_shipping_address
  where stripe_session_id = p_session_id and status in ('pending','expired')
  returning * into o;
  if not found then
    select * into o from public.orders where stripe_session_id = p_session_id;
    return o;
  end if;
  update public.products p set stock = greatest(p.stock - i.quantity, 0),
    status = case when p.stock - i.quantity <= 0 and p.status = 'available' then 'sold_out' else p.status end,
    revision = p.revision + 1, updated_at = now()
  from public.order_items i where i.order_id = o.id and i.product_id = p.id and p.stock is not null;
  if o.user_id is not null then
    delete from public.bags b using public.order_items i
    where b.user_id = o.user_id and i.order_id = o.id and b.product_id = i.product_id;
  end if;
  return o;
end $$;
revoke all on function public.complete_order(text,text,text,integer,integer,integer,text,jsonb) from public, anon, authenticated;

-- Public bucket for seller-uploaded product photos (uploads go through the backend).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 8388608, array['image/webp'])
on conflict (id) do nothing;

-- Seed the original ten-product sample catalog (once).
insert into public.products (id, name, category, price, sub, badge, image, description, status) values
  ('anubias', 'Anubias “Var King”', 'plants', 24, 'Rhizome plant · Variegated leaves', 'RARE FIND', 'https://cdn11.bigcommerce.com/s-zdr7z7ycdt/images/stencil/532x532/products/4436/27249/Untitled_-_September_27_2026_at_08.19.54_2__29709.1790907973.jpg?c=2', 'A living accent for your underwater landscape. Build texture, add depth, and make a small world feel a little wilder.', 'available'),
  ('red-cherry', 'Red Cherry Shrimp', 'shrimp', 5, 'Neocaridina davidi · Sold individually', 'A LITTLE COLOUR', 'https://cdn11.bigcommerce.com/s-zdr7z7ycdt/images/stencil/532x532/products/4381/27055/RedCherry_Aquascaperoom__00903.1786192018.jpg?c=2', 'Small in size, full of character. Bring movement and detail to an established freshwater aquarium.', 'available'),
  ('java-fern', 'Java Fern · XL', 'plants', 18, 'Microsorum pteropus · XL pot', 'EASY GROWER', 'https://cdn11.bigcommerce.com/s-zdr7z7ycdt/images/stencil/532x532/products/2963/27177/java_fern_xl__55260.1789174630.jpg?c=2', 'A living accent for your underwater landscape. Build texture, add depth, and make a small world feel a little wilder.', 'available'),
  ('buce-trio', 'Bucephalandra Trio', 'plants', 32, 'Three plants · Rhizome collection', 'THE COLLECTOR’S PICK', 'https://cdn11.bigcommerce.com/s-zdr7z7ycdt/images/stencil/532x532/products/4162/26165/Untitled_-_2025-10-25T072147.912__67193.1761392425.jpg?c=2', 'A living accent for your underwater landscape. Build texture, add depth, and make a small world feel a little wilder.', 'available'),
  ('wave-scissors', 'Wave Scissors · Black', 'essentials', 22, 'Precision aquascaping tool', 'SCAPING ESSENTIAL', 'https://cdn11.bigcommerce.com/s-zdr7z7ycdt/images/stencil/532x532/products/4395/27095/Scissors_Wave_Black1__09485.1787832336.png?c=2', 'Make every detail count. A purposeful addition to your aquascaping toolkit, from the first planting to the finishing trim.', 'available'),
  ('water-lettuce', 'Dwarf Water Lettuce', 'plants', 8, 'Pistia stratiotes · Floating plant', 'FLOATING GREEN', 'https://cdn11.bigcommerce.com/s-zdr7z7ycdt/images/stencil/532x532/products/3118/21266/dwarflettuce__06589.1655736696.JPG?c=2', 'A living accent for your underwater landscape. Build texture, add depth, and make a small world feel a little wilder.', 'available'),
  ('crypt', 'Cryptocoryne “Nari”', 'plants', 16, 'Slender leaves · Midground plant', 'TISSUE CULTURE', 'https://cdn11.bigcommerce.com/s-zdr7z7ycdt/images/stencil/532x532/products/4392/27083/narii__38126.1787790932.jpg?c=2', 'A living accent for your underwater landscape. Build texture, add depth, and make a small world feel a little wilder.', 'available'),
  ('tweezers', 'Straight Tweezers · Black', 'essentials', 16, 'Planting & maintenance tool', 'THE FINISHING TOUCH', 'https://cdn11.bigcommerce.com/s-zdr7z7ycdt/images/stencil/532x532/products/2844/20437/straight1__69888.1639598731.jpg?c=2', 'Make every detail count. A purposeful addition to your aquascaping toolkit, from the first planting to the finishing trim.', 'available'),
  ('nerite', 'Striped Pumpkin Nerite', 'shrimp', 7, 'Freshwater snail · Sold individually', 'TINY CLEANUP CREW', 'https://cdn11.bigcommerce.com/s-zdr7z7ycdt/images/stencil/532x532/products/4434/27242/tiger_pumpkin__18565.1790727693.jpg?c=2', 'Small in size, full of character. Bring movement and detail to an established freshwater aquarium.', 'available'),
  ('blue-jelly', 'Blue Jelly Shrimp', 'shrimp', 7, 'Neocaridina davidi · Sold individually', 'COOL LITTLE CREATURE', 'https://cdn11.bigcommerce.com/s-zdr7z7ycdt/images/stencil/532x532/products/4383/27059/BlueJelly_Aquascaperoom__60414.1786195940.jpg?c=2', 'Small in size, full of character. Bring movement and detail to an established freshwater aquarium.', 'available')
on conflict (id) do nothing;

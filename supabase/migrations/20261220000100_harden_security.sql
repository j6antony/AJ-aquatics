-- Security hardening (applied after the storefront migration). Security advisor: 0 findings.
-- Functions: only the server (service role) may call them. Event triggers still fire without EXECUTE grants.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
revoke execute on function public.aj_mutate_bag(uuid, text, text, integer, jsonb) from public, anon, authenticated;

-- Explicit read-only policies: signed-in customers may read only their own rows. All writes go through the backend.
drop policy if exists "Customers read own bag" on public.bags;
create policy "Customers read own bag" on public.bags for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Customers read own orders" on public.orders;
create policy "Customers read own orders" on public.orders for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Customers read own order items" on public.order_items;
create policy "Customers read own order items" on public.order_items for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_id and o.user_id = (select auth.uid())));

drop policy if exists "Customers read own legacy bag mutations" on public.aj_bag_mutations;
create policy "Customers read own legacy bag mutations" on public.aj_bag_mutations for select to authenticated using ((select auth.uid()) = user_id);

-- Remove write grants the public API roles never need (RLS already blocks them; defence in depth).
revoke insert, update, delete, truncate on public.products, public.bags, public.orders, public.order_items,
  public.aj_products, public.aj_bag_items, public.aj_bag_mutations from anon, authenticated;

create index if not exists bags_product_idx on public.bags(product_id);

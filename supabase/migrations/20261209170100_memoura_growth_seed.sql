-- Memoura's December plan, watched Instagram shops and targets, from the
-- "Memoura Instagram: benchmarks and posting plan" doc (9 Dec 2026).
-- Needs 20261209170000_brand_growth. Safe to run twice: rows already there
-- (same shop, same day + title, same target) are left alone.
begin;

with b as (select id from public.brands where slug = 'memoura')
insert into public.brand_benchmarks (brand_id, ig_username, base, is_self, display_order)
select b.id, v.u, v.base, v.self, v.ord from b, (values
  ('memoura.gifts',          'Malappuram', true,  0),
  ('gulbonda',               'Calicut',    false, 1),
  ('giftale.store',          'Kerala',     false, 2),
  ('leenclub_gift',          'Kerala',     false, 3),
  ('hamper_gift_malappuram', 'Malappuram', false, 4),
  ('malappuram_craft_shop_', 'Malappuram', false, 5),
  ('polaroid.alchemy',       'Kerala',     false, 6)
) as v(u, base, self, ord)
on conflict (brand_id, ig_username) do nothing;

with b as (select id from public.brands where slug = 'memoura')
insert into public.brand_growth_targets (brand_id, metric, target, due_on)
select b.id, v.m, v.t, date '2027-01-01' from b, (values
  ('followers', 100.0),
  ('reel_views', 300.0),
  ('interactions_28d', 51.0),
  ('posts_28d', 22.0)
) as v(m, t)
on conflict (brand_id, metric) do nothing;

with b as (select id from public.brands where slug = 'memoura'),
rows(d, t, kind, title, offer) as (values
  (date '2026-12-09', time '19:30', 'carousel', 'Office Christmas gifts under ₹500 (post 5)', '₹199, ₹249, ₹299, ₹449'),
  (date '2026-12-09', time '20:00', 'story',    'Smile Drop ends tomorrow, with free gift wrap', 'Mini polaroid pack ₹199'),
  (date '2026-12-10', time '13:30', 'story',    'Last day of the Smile Drop', 'Mini polaroid pack ₹199'),
  (date '2026-12-10', time '22:00', 'reel',     'R1: Living abroad? Send them a memory (share to story after posting)', 'Memory magazine ₹449'),
  (date '2026-12-11', time '19:30', 'reel',     'R3: How we pack your gift', 'Gift wrap ₹49, note ₹29'),
  (date '2026-12-12', time '20:30', 'reel',     'Free design preview: your photos turning into a design before we print', 'Song frame ₹249'),
  (date '2026-12-13', time '22:00', 'post',     'Far from home this Christmas? (post 7)', 'Any gift sent home'),
  (date '2026-12-14', time '19:30', 'reel',     'R2: Four photos, one strip', 'Photo strip frame ₹299'),
  (date '2026-12-15', time '13:30', 'carousel', 'One gift for each person you love (post 8)', 'All 4 gifts, ₹199 to ₹449'),
  (date '2026-12-16', time '19:30', 'reel',     'Wall makeover with Memoura prints, before and after', 'Wall prints from ₹15'),
  (date '2026-12-17', time '13:30', 'post',     'Last day for Christmas delivery: approve your design by 18 Dec [confirm] (post 9)', 'All gifts'),
  (date '2026-12-19', time '20:30', 'reel',     'R4: Their song, in a frame', 'Song frame ₹249'),
  (date '2026-12-21', time '13:30', 'carousel', 'Your 2026 in gifts (post 11)', 'Magazine ₹449, polaroids ₹199, photo strip ₹299'),
  (date '2026-12-23', time '19:30', 'reel',     'R5: 2026 in 12 pages', 'Memory magazine ₹449'),
  (date '2026-12-24', time '13:30', 'post',     'Last day for New Year delivery: approve your design by 24 Dec [confirm] (post 13)', 'All gifts'),
  (date '2026-12-25', time '13:30', 'post',     'Christmas greeting (post 14)', 'No product'),
  (date '2026-12-27', time '19:30', 'carousel', 'Thank you for your first December (post 15)', 'Real orders, with permission'),
  (date '2026-12-30', time '19:30', 'reel',     'R6: One year, twenty little photos', 'Mini polaroid pack ₹199'),
  (date '2027-01-01', time '13:30', 'post',     'New Year greeting (post 17)', 'No product')
)
insert into public.brand_content_plan (brand_id, post_date, post_time, content_type, title, offer)
select b.id, r.d, r.t, r.kind, r.title, r.offer from b, rows r
where not exists (
  select 1 from public.brand_content_plan p
   where p.brand_id = b.id and p.post_date = r.d and p.title = r.title and p.deleted_at is null
);
commit;

-- Home banner: "ติดตั้งแอ็บ LAOS UNION" (install the app), tapping it opens the install guide /install.
-- The pictures are already in Storage (bucket "banners", public). Run once in the Supabase SQL editor; running it again
-- changes nothing (it only adds the banner when no banner with this title exists).
-- Remove it later from admin > Banners (image_path stays null, so deleting the banner keeps the picture files).
insert into ld_banners (title, image_url, mobile_image_url, link_type, link_url, sort_order, is_active)
select
  'Install the LAOS UNION app',
  'https://ivhnimpiphctzabyrjco.supabase.co/storage/v1/object/public/banners/2026-11/LAOS-UNION-install-desktop-1600x540.png',
  'https://ivhnimpiphctzabyrjco.supabase.co/storage/v1/object/public/banners/2026-11/LAOS-UNION-install-mobile-1080x1350.png',
  'URL',
  '/install',
  coalesce((select max(sort_order) + 1 from ld_banners), 0),
  true
where not exists (select 1 from ld_banners where title = 'Install the LAOS UNION app');

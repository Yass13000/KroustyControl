-- =============================================================================
-- Rangement de la bibliothèque : Restaurant › Campagne › format (une case par format).
-- PROPOSITION, à relire avant d'exécuter. Les murs ne changent pas : seules les fiches
-- de la bibliothèque (campagne, format, nom) bougent ; les vidéos et leurs liens restent.
-- À exécuter dans Supabase → SQL Editor, au moment de mettre en ligne le nouvel écran.
-- =============================================================================
begin;

-- Hot · Commune
insert into public.albums (name, group_id) values ('Hot', null);
update public.videos set album_id = (select id from public.albums where name = 'Hot' order by created_at desc limit 1), format = '2x2', name = 'Hot · 2×2' where id = '5ff36832-93d4-4142-877a-25129f91a057'; -- HOT (4X1)
update public.videos set album_id = (select id from public.albums where name = 'Hot' order by created_at desc limit 1), format = '1x1', name = 'Hot · 1 écran' where id = 'd07e31c3-4e6e-4145-b2f0-e3b2032b612c'; -- HOT VITRINE (Vitrines)

-- Nouveautés · Commune
insert into public.albums (name, group_id) values ('Nouveautés', null);
update public.videos set album_id = (select id from public.albums where name = 'Nouveautés' order by created_at desc limit 1), format = '2x2', name = 'Nouveautés · 2×2' where id = '65ca60a7-1bf5-4315-b38d-81ef26b93301'; -- NEW (4X1)

-- Ninho · Commune
insert into public.albums (name, group_id) values ('Ninho', null);
update public.videos set album_id = (select id from public.albums where name = 'Ninho' order by created_at desc limit 1), format = '1x1', name = 'Ninho · 1 écran' where id = 'af9bb6d7-de47-4c1c-a175-89f83312664a'; -- Ninho 1x1 (1x1)
update public.videos set album_id = (select id from public.albums where name = 'Ninho' order by created_at desc limit 1), format = '2x2', name = 'Ninho · 2×2' where id = 'de97cec4-2e28-470d-98a2-04bc295d158e'; -- Ninho 4 (4X1)
update public.videos set album_id = (select id from public.albums where name = 'Ninho' order by created_at desc limit 1), format = '1x1', name = 'Ninho · 1 écran · 2' where id = 'c0e56a90-bfd1-4f2f-bbea-a2f2bbebc0fb'; -- Ninho vitrine (Vitrines)

-- Summer · Commune
insert into public.albums (name, group_id) values ('Summer', null);
update public.videos set album_id = (select id from public.albums where name = 'Summer' order by created_at desc limit 1), format = '2x2', name = 'Summer · 2×2' where id = '9676f09c-d3f4-4cfc-9f3b-795c449f328d'; -- Summer (4X1)
update public.videos set album_id = (select id from public.albums where name = 'Summer' order by created_at desc limit 1), format = '1x2', name = 'Summer · 2 écrans' where id = '4575d17e-0940-457d-9e23-8b6b285edfb0'; -- summer opti 2 (2X1)

-- Rentrée · Commune
insert into public.albums (name, group_id) values ('Rentrée', null);
update public.videos set album_id = (select id from public.albums where name = 'Rentrée' order by created_at desc limit 1), format = '2x2', name = 'Rentrée · 2×2' where id = '3e3b487b-68ba-4b0a-a2cd-a3142a0a56ed'; -- Rentree (Vertical 2x2)
update public.videos set album_id = (select id from public.albums where name = 'Rentrée' order by created_at desc limit 1), format = '1x3', name = 'Rentrée · 3 écrans' where id = '29d22795-9858-4af0-b588-a4b23b8b90d5'; -- Rentre 3x1 (4X1)
update public.videos set album_id = (select id from public.albums where name = 'Rentrée' order by created_at desc limit 1), format = '1x1', name = 'Rentrée · 1 écran' where id = '680d77d3-f065-4679-b734-0d1874865c2e'; -- offre-rentree-9-16plan-de-travail-1-copi (1x1)

-- Opti · Commune
insert into public.albums (name, group_id) values ('Opti', null);
update public.videos set album_id = (select id from public.albums where name = 'Opti' order by created_at desc limit 1), format = '1x2', name = 'Opti · 2 écrans' where id = 'c675d310-de93-414d-b133-8aa168eca364'; -- opti 1X2 (2X1)
update public.videos set album_id = (select id from public.albums where name = 'Opti' order by created_at desc limit 1), format = '2x2', name = 'Opti · 2×2' where id = '1254380d-ee88-44bc-b93d-a5d910da8869'; -- Opti 2X2 (4X1)
update public.videos set album_id = (select id from public.albums where name = 'Opti' order by created_at desc limit 1), format = '2x2', name = 'Opti · 2×2 · 2' where id = 'e61b41bf-264e-4883-b401-314973295b00'; -- Vertical Opti (Vertical 2x2)

-- Compil · Commune
insert into public.albums (name, group_id) values ('Compil', null);
update public.videos set album_id = (select id from public.albums where name = 'Compil' order by created_at desc limit 1), format = '1x2', name = 'Compil · 2 écrans' where id = '1679f9d5-1064-4fad-85db-554fd817c065'; -- Compil 2X1 (2X1)

-- Menu vertical · Commune
insert into public.albums (name, group_id) values ('Menu vertical', null);
update public.videos set album_id = (select id from public.albums where name = 'Menu vertical' order by created_at desc limit 1), format = '2x2', name = 'Menu vertical · 2×2' where id = '53826aee-cf41-427b-acfd-ab1085152944'; -- 4v-bobun (Vertical 2x2)
update public.videos set album_id = (select id from public.albums where name = 'Menu vertical' order by created_at desc limit 1), format = '2x2', name = 'Menu vertical · 2×2 · 2' where id = '569c1d9f-2bc0-45cc-ad75-d863528d1756'; -- 4v-wok (1) (Vertical 2x2)
update public.videos set album_id = (select id from public.albums where name = 'Menu vertical' order by created_at desc limit 1), format = '2x2', name = 'Menu vertical · 2×2 · 3' where id = '4cc832b6-5912-4b85-a633-b3500b809014'; -- 4v-krousty (Vertical 2x2)
update public.videos set album_id = (select id from public.albums where name = 'Menu vertical' order by created_at desc limit 1), format = '2x2', name = 'Menu vertical · 2×2 · 4' where id = '94ab6ee4-0909-440d-9bdb-6b524481b317'; -- 4v-baos (Vertical 2x2)

-- GTA · Commune
insert into public.albums (name, group_id) values ('GTA', null);
update public.videos set album_id = (select id from public.albums where name = 'GTA' order by created_at desc limit 1), format = '1x1', name = 'Restaurant_promotes_GTA_VI_contest_2cf678c9_2K' where id = 'f3c41880-1615-476c-b88c-1390e6c7c72b'; -- Restaurant_promotes_GTA_VI_contest_2cf67 (gta)
update public.videos set album_id = (select id from public.albums where name = 'GTA' order by created_at desc limit 1), format = '1x1', name = 'Crispy_chicken_bowl_menu_board_190133c1_2K' where id = '2e2703b5-7a14-4337-9aef-e81ad7198e44'; -- Crispy_chicken_bowl_menu_board_190133c1_ (gta)
update public.videos set album_id = (select id from public.albums where name = 'GTA' order by created_at desc limit 1), format = '1x1', name = 'Restaurant_promotion_poster_with…_f621cf3a_2K' where id = 'a5d044f9-6b51-4679-bf0b-c8bc329ba5e0'; -- Restaurant_promotion_poster_with…_f621cf (gta)
update public.videos set album_id = (select id from public.albums where name = 'GTA' order by created_at desc limit 1), format = '1x1', name = 'Promotional_poster_for_Asian_Kit…_4cafe367_2K' where id = '0c1e1a74-9272-4d3a-a11f-64409a445488'; -- Promotional_poster_for_Asian_Kit…_4cafe3 (gta)
update public.videos set album_id = (select id from public.albums where name = 'GTA' order by created_at desc limit 1), format = '2x2', name = 'mb-gta-cramer-3hplan-de-travail-1' where id = 'd3e0a1f4-50dc-4938-9916-d3130972b0d3'; -- mb-gta-cramer-3hplan-de-travail-1 (gta)

-- À trier · Commune
insert into public.albums (name, group_id) values ('À trier', null);
update public.videos set album_id = (select id from public.albums where name = 'À trier' order by created_at desc limit 1), format = '1x1', name = 'IMG-20261112-WA0008' where id = '1ba9e55c-d167-4ae8-a5f9-be4a8a060d29'; -- IMG-20261112-WA0008 (1x1)
update public.videos set album_id = (select id from public.albums where name = 'À trier' order by created_at desc limit 1), format = '1x1', name = 'Sans titre-1' where id = 'f4032ccc-44af-4aa0-8dc5-04ee528587a5'; -- Sans titre-1 (1x1)
update public.videos set album_id = (select id from public.albums where name = 'À trier' order by created_at desc limit 1), format = '1x1', name = '1796828668001-Sans-titre-1~2' where id = '0a990969-0787-4748-ab11-4fdbed324358'; -- 1796828668001-Sans-titre-1~2 (1x1)

-- Carte · QualitéandCO-paris09
insert into public.albums (name, group_id) values ('Carte', '3bae86a8-7613-4a73-9497-71cc37af76e2');
update public.videos set album_id = (select id from public.albums where name = 'Carte' order by created_at desc limit 1), format = '1x1', name = 'MenuBoard_01_Boissons_chaudes' where id = '9f067365-bf4f-4e1b-a919-9ff2353cb0e7'; -- MenuBoard_01_Boissons_chaudes (1x1)
update public.videos set album_id = (select id from public.albums where name = 'Carte' order by created_at desc limit 1), format = '1x1', name = 'MenuBoard_02_Signatures_de_saison' where id = '4741a18b-4f49-4126-a162-abe48ec1e289'; -- MenuBoard_02_Signatures_de_saison (1x1)
update public.videos set album_id = (select id from public.albums where name = 'Carte' order by created_at desc limit 1), format = '1x1', name = 'MenuBoard_03_Patisseries_maison' where id = '7d08dc01-1fdf-4bf0-9cfb-bed7f9217c86'; -- MenuBoard_03_Patisseries_maison (1x1)
update public.videos set album_id = (select id from public.albums where name = 'Carte' order by created_at desc limit 1), format = '1x1', name = 'MenuBoard_04_Miam_Salad_Latino' where id = '301d71ae-7a34-462f-9628-353d1f47f682'; -- MenuBoard_04_Miam_Salad_Latino (1x1)

-- Menu de la semaine · QualitéandCO-paris09
insert into public.albums (name, group_id) values ('Menu de la semaine', '3bae86a8-7613-4a73-9497-71cc37af76e2');
update public.videos set album_id = (select id from public.albums where name = 'Menu de la semaine' order by created_at desc limit 1), format = '1x1', name = 'MenuBoard_05_A_la_carte_Lundi_16' where id = '39e5dd8b-8a94-4221-a750-214077057f55'; -- MenuBoard_05_A_la_carte_Lundi_16 (1x1)
update public.videos set album_id = (select id from public.albums where name = 'Menu de la semaine' order by created_at desc limit 1), format = '1x1', name = 'MenuBoard_06_A_la_carte_Mardi_17' where id = '420f930a-cefc-4051-a10f-4005a9f055d2'; -- MenuBoard_06_A_la_carte_Mardi_17 (1x1)
update public.videos set album_id = (select id from public.albums where name = 'Menu de la semaine' order by created_at desc limit 1), format = '1x1', name = 'MenuBoard_07_A_la_carte_Mercredi_18' where id = 'cf0f5a52-4a9a-4087-bec7-62cfc8085503'; -- MenuBoard_07_A_la_carte_Mercredi_18 (1x1)
update public.videos set album_id = (select id from public.albums where name = 'Menu de la semaine' order by created_at desc limit 1), format = '1x1', name = 'MenuBoard_08_A_la_carte_Jeudi_19' where id = '04391774-9db8-46a7-aef8-1659c20b9704'; -- MenuBoard_08_A_la_carte_Jeudi_19 (1x1)
update public.videos set album_id = (select id from public.albums where name = 'Menu de la semaine' order by created_at desc limit 1), format = '1x1', name = 'MenuBoard_09_A_la_carte_Vendredi_20' where id = 'c25fd4c9-8f1a-4d00-8e00-b6e7f75df61a'; -- MenuBoard_09_A_la_carte_Vendredi_20 (1x1)

-- QR code · QualitéandCO-paris09
insert into public.albums (name, group_id) values ('QR code', '3bae86a8-7613-4a73-9497-71cc37af76e2');
update public.videos set album_id = (select id from public.albums where name = 'QR code' order by created_at desc limit 1), format = '1x1', name = 'QR code · 1 écran' where id = '12450f06-868c-4c43-96da-7a2740c24f08'; -- qr code q&co (1x1)

-- Bordeaux · Original Farmer
insert into public.albums (name, group_id) values ('Bordeaux', '594eb659-9705-4b29-834d-fd049a54074d');
update public.videos set album_id = (select id from public.albums where name = 'Bordeaux' order by created_at desc limit 1), format = '1x1', name = 'TV1-ORIGINAL FARMER BORDEAUX' where id = '9ab9485f-6633-4234-a807-c9896f399df8'; -- TV1-ORIGINAL FARMER BORDEAUX (Original Farmer)
update public.videos set album_id = (select id from public.albums where name = 'Bordeaux' order by created_at desc limit 1), format = '1x1', name = 'TV2 ORIGINAL FARMER BORDEAUX' where id = 'ad20e142-9213-4252-b285-e20fa923a9cf'; -- TV2 ORIGINAL FARMER BORDEAUX (Original Farmer)
update public.videos set album_id = (select id from public.albums where name = 'Bordeaux' order by created_at desc limit 1), format = '1x1', name = 'TV3 ORIGINAL FARMER BORDEAUX' where id = '491e858b-4ea5-474a-a559-799b0dc44fe9'; -- TV3 ORIGINAL FARMER BORDEAUX (Original Farmer)
update public.videos set album_id = (select id from public.albums where name = 'Bordeaux' order by created_at desc limit 1), format = '1x1', name = 'TV4 ORIGINAL FARMER BORDEAUX' where id = '8bdf9839-fb7a-4500-9eef-e223d6965722'; -- TV4 ORIGINAL FARMER BORDEAUX (Original Farmer)

-- Anciens dossiers, désormais vides
delete from public.albums where id in ('1013a05d-7b72-4588-920c-926b241de376', '20dbcb01-4526-440a-8f5b-ea86b842b458', '50a054b1-01fa-41de-acdb-e560d63b1827', '5c73c6cc-f9f3-47ae-9e84-f61bd54bdcf3', '688d0e82-a29a-45f7-84ca-979da478e023', 'ac8bbd21-f7d8-4847-ba0a-f8a31b77cccb', 'b2528657-ee02-4db3-9028-a08f9f9407dc', 'c86d1834-320a-4852-a838-990c451e37ad')
  and not exists (select 1 from public.videos where album_id = albums.id);

commit;

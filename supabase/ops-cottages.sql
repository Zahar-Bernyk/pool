-- Add three staff-managed cottages. Public website inventory is unchanged.
begin;
alter table public.ops_rooms add column if not exists display_name text;
insert into public.ops_rooms(hotel,number,description,capacity,display_name) values
  ('manor',901,'Будиночок 1 · 1+1+1',3,'Будиночок 1'),
  ('manor',902,'Будиночок 2 · 1+1',2,'Будиночок 2'),
  ('manor',903,'Будиночок 3 / Бруніцький · 1+1+1+1',4,'Будиночок 3 / Бруніцький')
on conflict(hotel,number) do nothing;
commit;

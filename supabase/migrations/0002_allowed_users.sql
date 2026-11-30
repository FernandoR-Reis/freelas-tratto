insert into public.tratto_allowed_users (email) values
  ('fernando.zippy4@gmail.com'),
  ('joao.zippy@gmail.com'),
  ('pedrot.zippy@gmail.com')
on conflict (email) do nothing;

ALTER TABLE users ADD COLUMN IF NOT EXISTS account_number TEXT UNIQUE;

CREATE OR REPLACE FUNCTION gen_account_number() RETURNS TEXT AS $$
DECLARE n TEXT;
BEGIN
  LOOP
    n := '9' || lpad(floor(random() * 1000000000)::bigint::text, 9, '0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM users WHERE account_number = n);
  END LOOP;
  RETURN n;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION set_account_number() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.account_number IS NULL THEN NEW.account_number := gen_account_number(); END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS users_account_number ON users;
CREATE TRIGGER users_account_number BEFORE INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION set_account_number();

UPDATE users SET account_number = gen_account_number() WHERE account_number IS NULL;

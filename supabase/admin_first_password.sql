-- Admins choose their own password at the first sign-in.
-- Run once in the Supabase SQL editor BEFORE deploying the API that uses it; running it again changes nothing.
-- true = the account still has the password a Super Admin gave it (new account or reset). Admins who already have an
-- account start at false, so nobody who is working now is asked.
alter table ld_admins add column if not exists must_change_password boolean not null default false;
notify pgrst, 'reload schema';

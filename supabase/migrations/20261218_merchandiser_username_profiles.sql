-- Support personal Usernames on shared-email Merchandiser accounts
-- Each merchandiser signs up with the shared Hyperfeeds team email + a unique Username
-- (mapped internally via email+username@domain) so Finance & CRM track who did what.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_unique
  ON public.profiles (lower(username))
  WHERE username IS NOT NULL AND btrim(username) <> '';

INSERT INTO public.roles (code, name, description, is_system, is_active)
VALUES (
  'merchandiser',
  'Merchandiser',
  'Field Merchandiser: Customer CRM & Official Hyperfeeds Quotations (shared email + personal username).',
  true,
  true
)
ON CONFLICT (code) DO UPDATE
SET name = EXCLUDED.name,
    description = EXCLUDED.description,
    is_active = true,
    updated_at = now();

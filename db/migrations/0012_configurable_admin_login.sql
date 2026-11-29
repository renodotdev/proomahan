ALTER TABLE app_private.admin_login_identifiers
 DROP CONSTRAINT admin_login_identifiers_identifier_check,
 ADD CONSTRAINT admin_login_identifiers_identifier_check CHECK (identifier ~ '^[a-z0-9-]{1,25}$');

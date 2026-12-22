-- Only instances with PASSWORD_SELF_SERVICE use this row. No default password.
CREATE TABLE instance_password (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision TEXT NOT NULL,
  salt TEXT NOT NULL,
  verifier TEXT NOT NULL
);

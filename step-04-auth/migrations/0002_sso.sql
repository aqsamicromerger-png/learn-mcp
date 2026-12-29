-- The companies' own sign-in services (the ssoProvider table of Better Auth's SSO plugin).
create table "ssoProvider" ("id" text not null primary key, "issuer" text not null, "oidcConfig" text, "samlConfig" text, "userId" text not null references "user" ("id") on delete cascade, "providerId" text not null unique, "organizationId" text, "domain" text not null, "domainVerified" integer);

-- Every sign-in with a company looks its domain up here.
CREATE INDEX "ssoProvider_domain_idx" ON "ssoProvider" ("domain");

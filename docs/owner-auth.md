# Owner-only magic links

The Pendant web entry point and future /api/archive routes require a verified
Supabase session matching both APP_OWNER_EMAIL and APP_OWNER_ID. Existing
time-tracking integrations keep their current credential handling.

The pinned Supabase SDK requires Node.js 22 or newer.

## Private configuration

Keep these settings in ignored runtime configuration, never in source:

- SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY: the selected project.
- SUPABASE_SECRET_KEY: provisioning tools only, never the browser or middleware.
- APP_OWNER_EMAIL: the one exact permitted email, compared case-insensitively.
- APP_OWNER_ID: the corresponding pre-created Supabase Auth user's UUID.
- APP_AUTH_ORIGIN: the exact production HTTPS origin, without a path.
- Development sessions use their versioned launcher's APP_ORIGIN instead.

Provision the Auth user through the admin API without a password or invitation.
Never reset or replace an existing matching user's ID. Reuse that ID for imports.
Disable public signup in the dedicated project's Authentication settings.
Allow the exact /auth/callback URL on each intended origin in Supabase's redirect
allowlist. The default magic-link template must retain ConfirmationURL so the
PKCE code is returned to that callback. Do not replace it with an implicit-token
template. The sign-in request always uses shouldCreateUser: false.

## Sessions

Only server code uses Supabase. The browser holds HttpOnly, Secure, SameSite=Lax
cookies with a 400-day Max-Age; token refresh replaces them. Access JWTs retain
the provider's short expiry. Middleware and the session endpoint verify signed
claims with getClaims, which refreshes expired access tokens. Callback exchanges
a one-time PKCE code, verifies the user with Supabase, and rejects every other
email/account. Open links in the browser that requested them.

Cookie lifetime is not a promise of permanent access: clearing browser storage,
refresh-token revocation, project session limits, or browser retention policies
can require another sign-in. There is no browser Supabase client, so HttpOnly
cookies are intentional. API consumers will need a separate explicit client
authentication design rather than reading these cookies from JavaScript.

POST routes require the configured Origin. Other emails never trigger provider
requests. Callback redirects have a fixed destination and failures clear cookies.
Auth responses are private/no-store. Logout revokes only the current session and
clears browser cookies; it reports an error if remote revocation is unconfirmed.

Run npm run test:auth. Tests mock the provider and never send email. A real
magic-link delivery and return through the callback still requires the owner to
request and open a link. The database migrations and historical import remain
independent work.

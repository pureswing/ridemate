// Caller check for Edge Functions. Functions are deployed WITH JWT
// verification (the default), so by the time this runs the gateway has
// already validated the token's signature — this only reads its `role`
// claim to decide who may call:
//   - 'service_role': pg_cron jobs and DB triggers (pg_net passes the
//     service-role key from Vault).
//   - 'authenticated': a signed-in app user.
//   - 'anon': the public key every app install ships with — anyone can
//     extract it, so it must never be enough for server-only functions.
export function callerRole(req: Request): string | undefined {
  try {
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))).role;
  } catch {
    return undefined;
  }
}

// Returns a 403 Response when the caller's role isn't allowed, else null.
export function requireRole(req: Request, allowed: string[]): Response | null {
  const role = callerRole(req);
  if (role && allowed.includes(role)) return null;
  return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
}

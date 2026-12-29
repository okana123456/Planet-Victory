// Public registration endpoint. The database validates the key before any Auth account is created.
const origins = ['https://planet-victory.pages.dev', 'https://planet-victory.vercel.app'];

async function register(request: Request) {
  const origin = request.headers.get('origin');
  const headers = {
    'Access-Control-Allow-Origin': origin && origins.includes(origin) ? origin : origins[0],
    'Access-Control-Allow-Headers': 'apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
    'Vary': 'Origin'
  };
  const reply = (status: number, message: string) => Response.json({message}, {status, headers});
  if (!origin || !origins.includes(origin)) return reply(403, 'Open Planet Victory to register.');
  if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
  if (request.method !== 'POST') return reply(405, 'Use POST.');
  if (!request.headers.get('content-type')?.startsWith('application/json')) return reply(415, 'Use JSON.');

  const data = await request.json().catch(() => null);
  if (!data || !['email', 'password', 'business_name', 'admin_name', 'registration_key']
      .every(name => typeof data[name] === 'string' && data[name].length > 0)) {
    return reply(400, 'Complete all registration fields.');
  }
  const email = data.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || data.password.length < 8) {
    return reply(400, 'Enter a valid email and a password of at least eight characters.');
  }
  const url = Deno.env.get('SUPABASE_URL');
  const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !secret) return reply(503, 'Registration is temporarily unavailable.');
  const post = (path: string, body: object) => fetch(url + path, {
    method: 'POST',
    headers: {apikey: secret, Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json'},
    body: JSON.stringify(body)
  });
  try {
    const prepared = await post('/rest/v1/rpc/pv_prepare_business', {
      email, business_name: data.business_name, admin_name: data.admin_name,
      registration_key: data.registration_key
    });
    if (!prepared.ok) {
      const error = await prepared.json();
      if (error.code === 'P0001') return reply(400, error.message);
      return reply(503, 'Could not verify business registration.');
    }
    const ticket = await prepared.json();
    if (typeof ticket !== 'string' || !/^[a-f0-9-]{36}$/i.test(ticket)) {
      return reply(503, 'Could not prepare business registration.');
    }
    const created = await post('/auth/v1/admin/users', {
      email, password: data.password, email_confirm: true, user_metadata: {pv_ticket: ticket}
    });
    if (!created.ok) {
      const error = await created.json();
      if (['email_exists', 'user_already_exists'].includes(error.code || error.error_code)) {
        return reply(409, 'This email is already registered. Sign in or use a different email.');
      }
      if (created.status === 422 || created.status === 400) {
        return reply(400, 'Check the email and password or use a different administrator email.');
      }
      return reply(503, 'Could not create the administrator. Try again later.');
    }
    return reply(201, 'Administrator created.');
  } catch {
    return reply(503, 'Could not confirm registration. Try signing in with the same details.');
  }
}

Deno.serve(register);

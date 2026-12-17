// Entry point on Cloudflare Workers. Workers don't run "node server.js" as a long-lived
// process: Cloudflare starts a small copy of this code near each visitor and calls
// fetch() once per request. So instead of a disk, we plug in Cloudflare's storage:
//   env.DB     D1 database   -> subcontractors, projects, certificates, policies, connections
//   env.FILES  KV namespace  -> the uploaded certificate PDFs
//   env.ASSETS static files  -> the website itself (public/)
// and hand sign-in and API requests to the same Express app that runs on Node.
import { env } from 'cloudflare:workers';
import { httpServerHandler } from 'cloudflare:node';
import { createApp } from './server.js';
import { D1Store } from './lib/store.js';
import { isSignedIn } from './lib/auth.js';

const PORT = 8080; // internal only: links Express to the Workers request handler

let started = false;
function start() {
  if (started) return;
  if (!env.APP_PASSWORD) throw new Error('Set the APP_PASSWORD secret before using the site.');
  if (!env.APP_SECRET) throw new Error('Set the APP_SECRET secret before using the site.');
  const app = createApp({
    dataDir: null,
    db: new D1Store(env.DB),
    files: {
      put: (id, buf) => env.FILES.put(id, buf),
      get: (id) => env.FILES.get(id, 'arrayBuffer'),
      del: (id) => env.FILES.delete(id),
    },
    secret: env.APP_SECRET,
    password: env.APP_PASSWORD,
    serveStatic: false,
    secureCookies: true,
  });
  app.listen(PORT);
  started = true;
}

const expressHandler = httpServerHandler({ port: PORT });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return new Response('ok');
    try {
      start();
    } catch (e) {
      return new Response(e.message, { status: 500 });
    }
    // Sign-in pages and the API go to Express, which checks the session itself.
    if (url.pathname === '/login' || url.pathname === '/logout' || url.pathname.startsWith('/api/')) {
      return expressHandler.fetch(request, env, ctx);
    }
    // Every page and script needs a signed-in visitor, not only the data.
    const headers = { cookie: request.headers.get('cookie'), authorization: request.headers.get('authorization') };
    if (!isSignedIn(headers, env.APP_PASSWORD, env.APP_SECRET)) {
      return Response.redirect(new URL('/login', url).toString(), 303);
    }
    return env.ASSETS.fetch(request);
  },
};

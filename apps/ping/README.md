# ping

Pings the backend's `/healthz` every 10 minutes so Render's free web service
doesn't sleep and deadline draws and refunds run on time.

Deploy once (needs a Cloudflare account):

    cd apps/ping
    npx wrangler@4 login
    npx wrangler@4 deploy

Config is in `wrangler.jsonc`. If you deploy from the Cloudflare dashboard with a
connected Git repo, set the root directory to `apps/ping`.

Test locally with `npx wrangler@4 dev --test-scheduled`, then open
`http://localhost:8787/__scheduled`.

Check it under Workers > raffle-ping > Observability.

Pause it (let the Render backend sleep): Workers > raffle-ping > Settings >
Variables, set `PAUSED` to `true`. Set back to `false` to resume. No
redeploy needed for dashboard changes; editing `wrangler.jsonc` needs one.
While paused, deadline draws/refunds wait for the next real request to wake
the backend.

Render gives each workspace 750 free instance hours a month, and one service
kept awake uses up to 744. A second free web service in the same workspace
would exhaust them. Delete this Worker after moving to a paid plan.

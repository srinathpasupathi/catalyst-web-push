# Web push notifications on Catalyst by Zoho

Browser push notifications with VAPID on [Catalyst by Zoho](https://catalyst.zoho.com/): visitors subscribe without an account, and a background job sends your message to all of them.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

- Works with the open Web Push standard. No Firebase project and no app store.
- The send job works through the subscribers in batches and goes on in a new job when its time runs out.
- Expired subscriptions are removed when the push service reports them.
- A subscriber never gets the same message twice on purpose, also when jobs overlap or are repeated.
- The server only calls known push services, whatever address someone sends to it.

```text
browser (client/)                     Catalyst web client hosting
   |  POST /server/push_api/subscriptions
   v
push_api                              Advanced I/O function, Node 24
   |  saves the message, submits a job
   v
push_sender                           Job function, Node 24, holds the VAPID private key
   |  takes each subscriber's turn in PushDeliveries, then sends
   v
push service of the browser  ->  service worker (client/sw.js)  ->  notification
```

## Status

Tested locally with 40 automated tests, and on 25 December 2026 on a live Catalyst project (Development environment, India data centre). Commands and outputs are in [RESULTS.md](RESULTS.md).

**No real browser has received a message from this example yet.** That needs a person who allows notifications. In the live test, a small function on the same project stood in for the push service.

- **Live:** both functions, the job with its parameters, its retry and its follow-up job, overlapping jobs, encrypted messages with a valid VAPID signature, the removal of expired subscriptions, and waiting after a 429. Two made-up subscriptions also went to the real push services of Google and Mozilla, which reported them as expired.
- **Live, but not through web client hosting:** the test project's one web client was in use, so the page was served by a separate test function on the project's own domain. The service worker started there, and the Content Security Policy did its work.
- **Only local:** what happens when an answer gets lost. The local tests use the real `@zcatalyst` and `web-push` packages against small fakes of the Catalyst API and a push service.
- **Not tested:** a notification on a real device, subscribing in the page, deploying `client/` to web client hosting, more than 45 subscribers, and the Production environment.

## Quickest way

Give [PROMPT.md](PROMPT.md) to your coding agent.

## Try it without Catalyst

You need Node 22 or later.

```bash
npm run setup
npm test
npm run dev
```

`npm run dev` serves the page on `http://127.0.0.1:3000`, with data in memory and new keys on every start. It prints an admin key for sending. The sender is the real one: if your browser subscribes, it calls the push service of your browser.

## Set it up yourself

### 1. Tables

Create three tables in Data Store. Tick Is Unique when you create the column: it [cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/). Make every column mandatory.

`PushSubscriptions`

| Column | Type | Settings |
|---|---|---|
| `endpoint_hash` | Var Char, 64 | **Is Unique** |
| `endpoint` | Text | |
| `p256dh` | Var Char, 100 | |
| `auth` | Var Char, 40 | |
| `created_ms` | BigInt | |

`PushMessages`

| Column | Type | Settings |
|---|---|---|
| `message_id` | Var Char, 32 | **Is Unique** |
| `title` | Var Char, 100 | |
| `body` | Var Char, 255 | |
| `url` | Var Char, 255 | |
| `created_ms` | BigInt | |
| `finished_ms` | BigInt | 0 until everyone had a turn |

`PushDeliveries`

| Column | Type | Settings |
|---|---|---|
| `delivery_key` | Var Char, 100 | **Is Unique**, message and subscriber |
| `message_id` | Var Char, 32 | |
| `claim_token` | Var Char, 36 | |
| `outcome` | Var Char, 10 | `sending`, `sent`, `expired`, `failed` or `unknown` |
| `updated_ms` | BigInt | |

For all three, open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) and clear every permission for `App User`. A new table can have Select switched on for that role. Whoever has an endpoint can address that browser.

### 2. Job pool

In Job Scheduling, create a [job pool](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/create-jobpool/) of type Function with the name `push_jobs`. Its memory [must be higher](https://docs.catalyst.zoho.com/en/job-scheduling/help/jobpool/key-concepts/) than the memory of `push_sender`.

### 3. Keys

```bash
npm run keys -- mailto:you@example.com
```

This makes a VAPID key pair and an admin key on your computer and writes `catalyst-config.json` for both functions. Git ignores these files. The address is sent to the push services, so that they can reach you if your messages cause trouble. The admin key is printed once: keep it.

**Back up `functions/push_sender/catalyst-config.json`.** Every subscription belongs to this key pair. If you lose it, all visitors have to subscribe again.

| Variable | Function | Meaning |
|---|---|---|
| `VAPID_PUBLIC_KEY` | both | Given to browsers |
| `VAPID_PRIVATE_KEY` | `push_sender` | Signs the messages. Never logged, and not known to the public function |
| `VAPID_SUBJECT` | `push_sender` | `mailto:` address or `https:` page |
| `ADMIN_KEY_HASH` | `push_api` | SHA-256 of the admin key. If it is missing, sending is closed |
| `JOB_POOL` | both | Name of the job pool |

### 4. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
npm install -g zcatalyst-cli
catalyst login
npm run setup
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
catalyst deploy
```

Check afterwards that the content of `catalyst.json` is unchanged. The page is at the address of your web client, which ends in `/app/index.html`.

A project has one web client, and it keeps its first name. If yours already has one, this deploy replaces that page. To add push to your own page instead, copy `sw.js` and `app.js` into your client folder and deploy only the functions from here.

### 5. Send

```bash
API=https://YOUR_APP_DOMAIN/server/push_api
ADMIN=the-admin-key

curl $API/messages -H "x-admin-key: $ADMIN" -H 'Content-Type: application/json' \
  -d '{"id":"opening-2027","title":"We are open","body":"Come and see the new shop.","url":"/app/index.html"}'

curl $API/messages/opening-2027 -H "x-admin-key: $ADMIN"
# {"id":"opening-2027","finished":true,"counts":{"sending":0,"sent":0,"expired":0,"failed":0,"unknown":0}}
```

Subscribe with your own browser and send yourself a message first. If `failed` goes up, the log of `push_sender` shows the status that the push service answered. If several jobs worked on one message, `finished` can be true while another job still waits for its last answer. The counts settle shortly after.

## API

| Route | Who | Result |
|---|---|---|
| `GET /config` | everyone | the public key |
| `POST /subscriptions` | everyone | saves what `PushSubscription.toJSON()` returns |
| `POST /subscriptions/remove` | whoever knows the endpoint | removes it. Also 200 if it was not there |
| `POST /messages` | admin key | 202 when a job was started, 200 when this message is finished, 409 if the id has another text |
| `GET /messages/ID` | admin key | progress, counted from the rows |

`id` has 1 to 32 lower case letters, digits or hyphens. `title` has up to 100 characters, `body` up to 255. `url` is a path on your own site.

You choose the `id`, and it decides what "the same message" is. If you are not sure whether a request worked, or if `finished` stays false, **send the same request again**. It never makes a second message. It starts a job that reaches those who had no turn yet.

## How "never twice" works, and what it costs

Before a message goes out, the job inserts a row into `PushDeliveries`. Its key is the message and the subscriber, and the column is unique. Only the job whose insert succeeds may send. A job that finds the row goes on to the next subscriber. Do not replace this with an UPDATE: a conditional UPDATE is not a lock, an insert into a unique column is what decides.

The turn is taken before sending, so the error goes in one direction: **a subscriber may miss a message, but does not get it twice.**

| What happens | Result |
|---|---|
| The push service accepts it | `sent`. It means accepted, not seen |
| 404 or 410 | `expired`, and the subscription is removed |
| 429 | waits as long as the service asks, if that is 30 seconds or less, and tries up to 3 times. The service said it did not take the message |
| Another error, for example 403 | `failed`. The subscription stays |
| No answer | `unknown`. It may have arrived, so it is not sent again |
| The job stops between taking the turn and sending | stays `sending`. That subscriber misses this message |

"On purpose" is there for a reason: what a push service or a browser does with a message is outside this code. To limit that, each message has its id as [Topic](https://datatracker.ietf.org/doc/html/rfc8030#section-5.4), so a service keeps only one copy for a browser that is offline, and as notification `tag`, so a browser replaces instead of stacking.

## The endpoint is untrusted input

A subscription holds an address that your server will call. Anyone can post one, so without a check your server could be made to call any address, also internal ones. `subscription.js` therefore allows only:

- `fcm.googleapis.com` (Chrome and others)
- `updates.push.services.mozilla.com` ([Firefox](https://mozilla-services.github.io/autopush-rs/))
- `*.push.apple.com` ([Safari](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/))
- `*.notify.windows.com` ([Edge](https://learn.microsoft.com/en-us/windows/apps/develop/notifications/push-notifications/wns-overview))

It must be `https`, without a port, user name or fragment. The keys must have the right length and be a valid curve point. The job checks the address again before each call, and redirects are not followed.

A browser with another push service is refused. Its host has to be added in both copies of the file.

## Things that can catch you out

- **iPhone and iPad.** Web push works there [only for web apps on the Home Screen](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/), from iOS 16.4. The page says so.
- **Anyone can subscribe, and anyone can post made-up subscriptions** to an allowed host. They cost a row and one failed call at the next message, and are removed if the service answers 404 or 410. There is no limit per visitor. Look at throttling in the [API Gateway](https://docs.catalyst.zoho.com/en/cloud-scale/help/api-gateway/key-concepts/).
- **Old SDK versions on Node 20.** `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, `npm install @zcatalyst/auth` without a version quietly installs 0.0.4. The versions here are pinned; keep them pinned.
- **Upper and lower case.** `=` in a ZCQL query ignores it, a unique column does not (measured on 25 December 2026 in the Development environment). Endpoints use both, so they are looked up by a SHA-256 hash in lower case hex.
- **A forgotten Is Unique.** `push_api` checks the three columns before it saves anything, and names the missing one in the function log.
- **Turning notifications off** can overlap with a job that is running. One last message is possible on the server side, but the browser no longer shows it.
- **New subscribers do not get old messages.** A message goes to those who had subscribed when it was created.
- **The tables grow.** There is one row in `PushDeliveries` for each message and subscriber. You can delete the rows of a finished message: its jobs stop at once. Never delete those of an unfinished one.
- **A deploy replaces the environment variables** with those in `catalyst-config.json`. Keep the files complete.
- **A new VAPID key pair** makes all subscriptions useless. The page notices this on the next visit and offers to subscribe again.

## When not to use this

- Your users sign in to a Catalyst app: look at the built-in [Push Notifications](https://docs.catalyst.zoho.com/en/cloud-scale/help/push-notifications/introduction/) first. They also cover iOS and Android apps, and you keep no subscriptions yourself. This example is for visitors without an account and for full control of the service worker.
- The message must arrive. Push is a hint, not a guarantee: send an email for anything important.
- Every subscriber gets something different. This example sends one text to all.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-cron-heartbeat](https://github.com/srinathpasupathi/catalyst-cron-heartbeat): get an alert when a scheduled job did not run
- [catalyst-feed-digest](https://github.com/srinathpasupathi/catalyst-feed-digest): read RSS and Atom feeds and make one digest a day
- [catalyst-page-analytics](https://github.com/srinathpasupathi/catalyst-page-analytics): count page views on a small website without storing who came
- [catalyst-scheduled-reports](https://github.com/srinathpasupathi/catalyst-scheduled-reports): email a daily or weekly report from a table, once per period

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT

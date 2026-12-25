# Test results

What was run against a live Catalyst project, with the parts that were not covered.
I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**No real browser received a message.** That needs a person who allows notifications. See [Stand-in for the push service](#stand-in-for-the-push-service).

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development, India data centre |
| Functions | `push_api` (Advanced I/O) and `push_sender` (Job), stack `node24` |
| Job pool | `push_jobs`, type Function, 1,024 MB |
| Data | Made-up subscriptions, with a VAPID key pair made for this test |

These are observations from one day, not documented guarantees.

## Local tests

```text
$ npm run setup && npm test
tests 40
pass 40
fail 0
```

To see that the tests can fail, the sender was changed to send even when another job already had the subscriber's turn. Four tests failed. The change was then undone.

## Deploy

```text
$ npm run keys -- mailto:you@example.com
$ catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
$ catalyst deploy --only functions:push_api --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
DEPLOYMENT SUCCESSFUL: push_api
$ catalyst deploy --only functions:push_sender --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
DEPLOYMENT SUCCESSFUL: push_sender
```

## Stand-in for the push service

A small extra function on the same project played the push service. It checked the VAPID signature and stored the encrypted body. It is not part of this repo. For it, the deployed copy differed from the repo in three ways:

- The host of the test function was added to the list of allowed push services.
- The VAPID token went to that host in a header with another name, because Catalyst answered 401 to an `Authorization` header of the type `vapid` before the function ran. This concerns only a push service that runs on Catalyst, not this example.
- For the message in the time-out test, the job was told that it had 765 seconds less than it really had, and it read 10 subscribers at a time.

## API

| Request | Answer |
|---|---|
| `GET /config` | 200 with the public key |
| Subscribe with `http:`, an internal address, a lookalike host, a user name or a port in the endpoint | 400 each |
| Subscribe with a broken key | 400 |
| Subscribe twice, then 10 times at once | 200, one row |
| Remove, twice | 200 both times, no row left |
| `POST /messages` with no key and with a wrong key | 401 |
| `POST /messages` with a `url` on another site | 400 |
| `POST /messages` | 202 |
| The same finished message again | 200, nothing sent |
| The same id with another text | 409 |

`getAllColumns()` reports `is_unique` as `true` for the three key columns and as `false` for the others, so the check before saving works.

## Sending

One message to 34 made-up subscribers finished within 7 seconds:

```json
{"id":"main-2","finished":true,"counts":{"sending":0,"sent":31,"expired":2,"failed":1,"unknown":0}}
```

| Subscribers | The stand-in answered | Result |
|---|---|---|
| 30 | 201 | Each called once. All 30 messages could be decrypted with the subscriber's key and had the right text |
| 1 | 404 | `expired`, subscription removed |
| 1 | 410 | `expired`, subscription removed |
| 1 | 429 with `Retry-After: 2`, twice, then 201 | Three calls, 2.1 seconds apart, then `sent` |
| 1 | 403 | `failed`, subscription kept |

The VAPID signature was valid in all 36 calls.

**Real push services:** in an earlier message, two subscriptions with made-up tokens pointed to `fcm.googleapis.com` and `updates.push.services.mozilla.com`. Both came back as `expired`, which means 404 or 410, and both rows were removed. So the job function can reach them.

## Never twice

| Test | Result |
|---|---|
| 20 claims for the same message and subscriber, started together in one function, 6 runs | One claim won in each run, 19 were skipped, one row |
| The same message requested 4 times at once, so 4 jobs for 32 subscribers, 3 runs | No subscriber was called twice, apart from the one that had answered 429 |

Right after these runs, `finished` was already true while one subscriber was still `sending`: one job was waiting after a 429. A little later it was `sent`.

## Retry and follow-up job

| Test | Result |
|---|---|
| A job was started for a message that did not exist, so it failed. The message was added 20 seconds later | The job ran again about 5 minutes after the first run, as set in `retry_interval`, and both subscribers got the message once |
| 45 subscribers, 3 seconds for each answer, about 14 seconds of usable time for each job | The first job started another one and stopped. All 45 were called once, over 26 seconds, and the message was finished |

Deleting a subscriber row that is already gone gives no error.

## Page and service worker

The web client of the test project was in use by something else. So a separate test function served the files of `client/` on the project's domain, with the same Content Security Policy tag.

- In Chrome without a window, the page loaded the key, registered `sw.js` and showed "Notifications are off for this browser." The worker became active for the folder of the page. A wider scope was refused, as expected.
- An inline script and a request to another site were blocked by the policy.
- In a browser that blocks notifications, the page says so. It has no sideways scrolling at 1280 and at 375 pixels width.
- Nobody clicked "Turn on notifications".

## Not tested

- A notification on a real device, and the handlers for `push` and `notificationclick` in a real browser (they have local tests)
- Deploying `client/` to web client hosting
- Many subscribers, and a job that runs into its real limit of 15 minutes
- Production environment and other data centres

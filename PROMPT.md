# Prompt

Paste this into your coding agent, in an empty folder.

```text
Set up web push notifications in my Catalyst by Zoho project:
https://github.com/srinathpasupathi/catalyst-web-push

1. Clone the repo. Read AGENTS.md and README.md before you change anything.
2. Check that Node is version 22 or later, then run "npm run setup" and "npm test". Stop if a test fails.
3. Check that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run. Do not ask me for passwords.
4. Show me my Catalyst projects and ask which one to use. Do not pick one yourself. Ask if the project already has a web client, because a deploy replaces it.
5. Walk me through README steps 1 and 2 in the console: three tables with every column, Is Unique on PushSubscriptions.endpoint_hash, PushMessages.message_id and PushDeliveries.delivery_key, no table permissions for App User, and the job pool. Create these for me only if you have a tool for it, and show me the list first.
6. Ask me to run "npm run keys -- mailto:MY_ADDRESS" myself, to keep the admin key, and to back up functions/push_sender/catalyst-config.json. Do not read or print the files it writes.
7. Run "catalyst init" for the project I chose. Keep the catalyst.json from the repo.
8. Show me what you are about to deploy and wait for my yes. Then run "catalyst deploy".
9. Ask me to open the page and turn notifications on. Then give me the curl command for a first message, so that I can send it with my admin key.
10. Check with me that it arrived and that the counts are right.

Keep the unique columns, the endpoint allow list and the pinned versions as they are.

Changes I want: (none)
```

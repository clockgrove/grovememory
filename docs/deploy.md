# Deploying the server

The details behind [installing the web app](web-app.md#install-it).

`grovememory deploy --owner <email address>` makes the buckets, the keys, the Worker with its settings and the search index's server, and the Access application, and then looks at the server from outside. It changes nothing that is right already, so run it again after a stop, or to deploy newer code.

Use the [installed command](../README.md#quick-start) on Linux or macOS (x64 or arm64). The first deployment command for each release (including `deploy --check`) fetches Wrangler, the Cloudflare SDK, GroveIndex and their dependencies into `~/.grovememory/parts/deploy` (about 1.3 GB on disk). If the download fails, rerun the command. The settings folder defaults to `~/.grovememory/settings`. For another location, export `GROVEMEMORY_CONFIG_DIR` for `grovememory deploy` and the sessions that use it.

**Once, in Cloudflare's dashboard.** A phone will do:

1. Choose [the Workers Paid plan](https://dash.cloudflare.com/?to=/:account/workers/plans): $5 a month. The free plan stops a request after 10 ms of computing.
2. Add [R2](https://dash.cloudflare.com/?to=/:account/r2/overview). Check the [storage and operations rates](https://developers.cloudflare.com/r2/pricing/) for your subscription.
3. Open [this link](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_r2%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22access%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22access_acct%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_api_tokens%22%2C%22type%22%3A%22read%22%7D%5D&name=GroveMemory), which fills in a token's permissions. Add **Workers Containers: Edit**, which the link leaves out. Let it expire after 7 days: only the two commands here need it.
4. Tap **Create token** and copy the token. It is shown once.

The token has these permissions for the account, and the command names any that is missing:

| Permission | Level | What it is for |
| --- | --- | --- |
| Workers Scripts | Edit | The Worker, its settings and its address |
| Workers R2 Storage | Edit | The buckets |
| Workers Containers | Edit | The search index's server and its image |
| Access: Apps and Policies | Edit | The application in front of the page |
| Access: Organizations, Identity Providers, and Groups | Edit | The team, and the codes by email |
| API Tokens | Read | To say which of the others the token lacks |

**Then, on the computer** that the feeder and the sessions run on:

```sh
read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN   # paste the token, then Enter
grovememory deploy --owner <email address> --dry-run
grovememory deploy --owner <email address>
```

- The first run stops once the index's bucket is there, and asks for a second token, which the index's server keeps. Make it at [R2's tokens](https://dash.cloudflare.com/?to=/:account/r2/api-tokens): an Account API token with Object Read & Write for the bucket `grovememory-index` alone. Put its value in `index-token` in the settings' folder (`umask 077; cat > index-token`), and run the command again. It does not take a token that opens another bucket.
- It copies the index's image, 0.8 GB, from GitHub's registry to the account's own, as a Container starts only from there. It needs no Docker: the installed command downloads the image to `~/.grovememory/cache` first, and then sends it with [regctl](https://github.com/regclient/regclient), of a fixed version and checksum. An image that is there already is not copied again.
  - **It takes 0.8 GB of disk** until Cloudflare has the image, and is then deleted.
  - **At 1 MB a second** it takes about 14 minutes to send, and as long before that to download at the same speed. It says at the beginning how much is left of both, and then how far it is after every 52 MB, so about once a minute at that speed. Without a new line for some minutes, stop it with Ctrl-C and run it again.
  - **After a stop** the download goes on from the last byte that is here. The sending goes on with the layers that Cloudflare does not have yet, and begins the one that it was at again: the largest has 374 MB. A connection that breaks off in between is made up for without that, unless it breaks off again and again.
- The index's bucket is made in the area of the record's, and its server is asked for there too. It stops when the two buckets are in different areas. Cloudflare chooses the place of a Container at each start, so at the end it says when the server runs elsewhere.
- After a change of the index's server, its image or its settings, GroveIndex starts the new one beside the old one and moves the requests once it is ready. The command waits for that, and says so. When the new one is not ready within 10 minutes, the old one goes on and the command fails. Run it again to have the update tried again.
- `grovememory deploy --check` builds the Worker locally and reads the index Dockerfile. It needs no Cloudflare account and deploys nothing.
- `--dry-run` lists what it would make or change, with what it costs a month, and changes nothing.
- `--subdomain <name>` is for an account that has no address under `workers.dev` yet.
- The feeder's key goes into `server-key` in the settings' folder and the sessions' into `session-key`, for their owner alone. Neither is printed. The server gets their hashes. On a computer without these files it stops, as new keys would shut out the ones in use. `--new-keys` replaces them.
- The page is open to nobody at any step: the Worker goes up with the hashes of its keys at once, and refuses everyone at the page until it has all the settings of the sign-in.
- After checking the deployment, `grovememory deploy` saves the origin alone in `server` in the settings folder. Rerun `grovememory deploy` to populate it on an existing installation. [Connected sessions](tools.md) read it directly. The feeder still needs its own `GROVEMEMORY_SERVER`. To include it in the managed service, export the printed setting before running `grovememory setup` and keep it set on subsequent runs. The deployment command prints the page address, the feeder setting, a command to connect one session, and an optional command for giving every session the tools. Skip that last command for per-session use.
- Then start the feeder [as a service](reading.md#by-itself), with that setting among its `Environment`. For a memory that starts empty, give it `--since` with the time from which on it may learn. Use `--all` to read the whole past. An empty first start without either choice is refused.

## What it costs a month

Budget **about $61 a month idle or $166 at continuous full load** for the default server, plus [model calls](costs.md) and any overages. Like `--dry-run`, this uses a 730-hour month and rounds each line before adding. It ignores included container usage, which can lower the bill. The R2 estimate in the command uses the higher storage rate.

| What | Cost |
| --- | --- |
| [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) | $5 |
| The index's server, `standard-3`, always on | $56 for 8 GiB of memory and 16 GB of disk, by [Cloudflare's prices](https://developers.cloudflare.com/containers/platform/pricing/) for 730 hours |
| Its processor, only while it works | $0.144 per hour at full use of both CPUs, about $105 in this example |
| The Durable Object that runs it, which never sleeps | Nothing more: 0.33 of the 0.4 million GB-s that [the plan includes](https://developers.cloudflare.com/durable-objects/platform/pricing/). $12.50 for each million above that |
| The image, and its copy in Cloudflare's registry | GitHub gives a public image for nothing. Cloudflare names no price for the copy, only a limit of [50 GB of images](https://developers.cloudflare.com/containers/platform/limits/) in all |
| Both buckets | [R2 Standard](https://developers.cloudflare.com/r2/pricing/) includes 10 GB-month across the account. Each extra GB-month costs $0.015 or $0.0185 depending on subscription date. Operations above the allowance cost extra |

## The first sign-in

Open the page's address on the phone, type the owner's email address, and type the code from the email.

| What you see | What to look at |
| --- | --- |
| No code comes | The address given with `--owner`. Cloudflare says that it sent one either way |
| Only the words "Sign in" | Run the command again. The Worker's log says `sign-in: ZodError` for a setting that is missing or not whole, and `sign-in: JWTClaimValidationFailed` for the wrong team or tag. Each verifier logs each failure kind once, so look back in the log for the first failure. Another email address produces no log line |

## Moving to another computer

1. Let sync finish. Stop the feeder on the old computer and disable its automatic start. Leave it switched off. The page switch only pauses reading and leaves the feeder running. Close sessions that write to the folders.
2. Copy the entire record (`GROVEMEMORY_DIR`) including `record-id`, and the entire settings folder (`GROVEMEMORY_CONFIG_DIR`) including the private keys. Transfer them privately and keep settings readable only by their owner. Copy the index (`GROVEMEMORY_INDEX_DIR`), usage (`GROVEMEMORY_USAGE_DIR`) and briefs (`GROVEMEMORY_BRIEF_DIR`) if used.
3. Install the same code and dependencies on the new computer. Update the absolute folder and log paths in the [feeder service](reading.md#by-itself) and session settings. Keep the same `GROVEMEMORY_SERVER` and start the feeder only on the new computer. Check that the page shows it syncing. Both copies have the same id, so the server cannot tell them apart.

## Taking it all down

`grovememory take-down` does it, with the same settings and account token. It deletes the Worker, the search index with its server and bucket, the Access application and this computer's keys and saved server address, and asks before it deletes the bucket with the record. It deletes the copies of the image too. It says to delete the token of the index's bucket, and where, as it can't. The account's address, its Zero Trust team and the codes by email stay, as other things may use them. They cost nothing.

If you added the shared MCP tools, run `claude mcp remove --scope user grovememory`. Unset `GROVEMEMORY_SERVER` in your shell and remove any startup export. To keep reading locally, run `grovememory setup` now. It removes the server address from the managed service and restarts it. The `local-only` file in settings makes setup ignore even a stale export until a successful deployment clears it. To remove the local tools too, skip setup and follow [Remove](install.md#remove).

**What stays after that,** and for how long:

| What | How long |
| --- | --- |
| The bucket with the record, unless its name was typed | Until you delete it. What is deleted from a bucket [is gone](https://developers.cloudflare.com/r2/objects/delete-objects/) |
| The Durable Objects' databases | Deleting a class of them [deletes its data for good](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/). Cloudflare doesn't say when that is done, nor whether the 30 days that a database can be restored for end with it |
| The disk of the index's server | It [goes when the server stops](https://developers.cloudflare.com/containers/faq/). Cloudflare doesn't say how it is wiped |
| The logs of the Worker and of the index's server | [7 days at most](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#limits). Cloudflare doesn't say that they go with the Worker |
| What Access wrote down of each sign-in | [24 hours on the Free plan](https://developers.cloudflare.com/cloudflare-one/insights/logs/): the owner's email address, the time and the network address |
| The token of the index's bucket | Until you delete it. The token for these two commands ends on the day you chose |
| The record, the search index and the briefs here | Until you delete their folders. The server had a copy |

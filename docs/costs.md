# What it costs

GroveMemory is free and open source, all of it. What can cost money is what it runs on: the hosted models that read your messages when decisions are on, and Cloudflare if you install the web app. You pay those services directly.

| | Cost |
| --- | --- |
| Reading | About $4.27 for every 1,000 messages you type |
| Checking whether the memory helped | Up to $0.50 a day by default, inside your daily limit. Set [`judging-limit`](settings.md) to change it, or to 0 to stop |

**You set a daily limit** during setup, and reading stops when it is reached. To change it, edit `limit` in `feeder.json` in the [settings folder](settings.md) and run `grovememory setup` again. Saving messages goes on and takes out names first, which costs about $0.11 for every 1,000 messages.

Reading old history costs the same for each message. Setup shows the price before you choose how far back to go.

- [How the price of reading was measured](measuring.md#the-list-of-what-holds)
- [The price of checking whether it helped](score.md#cost-of-judging)

## With the optional web app

The [web app](web-app.md) adds about $61 a month in your Cloudflare account, and up to $166 if its processors never rest. [Line by line](deploy.md#what-it-costs-a-month)

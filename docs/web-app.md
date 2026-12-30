# The web app

An optional way to look after your memory from a phone or any browser. GroveMemory works fully without it. You install it separately, in your own Cloudflare account, and only you can sign in.

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/today-dark.png"><img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/today-light.png" width="250" alt="Today asks whether the hold on publishing Harbor is still true, with the words it came from"></picture>
<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/decisions-dark.png"><img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/decisions-light.png" width="250" alt="Decisions lists what is in force, with project and date"></picture>
<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/score-dark.png"><img src="https://raw.githubusercontent.com/clockgrove/grovememory/main/docs/img/score-light.png" width="250" alt="Score shows 77 out of 100 and the four parts that make it up"></picture>

## What it adds

- **Today** shows one decision at a time that needs a second look. Swipe to say whether it still holds.
- **Decisions** has everything in force, and what is over. Search it, open the words behind a decision, edit it or add one.
- **Score** shows how much the memory helps you, and what would raise it.
- **Activity** shows what each session was told, and what it used.
- **Settings** pauses the memory or a single session.

It also gives your MCP clients [one address](server.md) to ask over HTTPS.

## Before you start

- **GroveMemory works on your computer.** [Install](install.md) it first, and check it with `grovememory setup --check`.
- **It costs about $61 a month**, and up to $166 if its processors never rest. Most of it is a small server that is always on. [Line by line](deploy.md#what-it-costs-a-month)
- **A copy of your memory goes to your Cloudflare account**, with its search index. What you type on the page reaches that server before your computer checks it for names. [Privacy](privacy.md)
- **One app serves one computer.**

## Install it

1. **In Cloudflare**, choose the Workers Paid plan, add R2 and create a token. [The exact clicks and permissions](deploy.md#deploying-the-server)
2. **On your computer**, look at what it will make, then make it:

   ```sh
   read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN   # paste the token, then Enter
   grovememory deploy --owner <email address> --dry-run
   grovememory deploy --owner <email address>
   ```

   The first run stops once, to ask for a second token for the search index. It says where to put it. Then run the command again. Sending the index's image takes a while on a slow connection, and goes on where it stopped.
3. **Connect the two.** Export the `GROVEMEMORY_SERVER` setting that the command prints, then run `grovememory setup` again.
4. **On your phone**, open the address that it prints, type your email address, and then the code that you get. Add the page to your home screen to keep it at hand.

If the sign-in fails, see [the first sign-in](deploy.md#the-first-sign-in).

## Update it

After you update GroveMemory, run `grovememory deploy --owner <email address>` again. It changes only what is out of date.

## Remove it

```sh
grovememory take-down
unset GROVEMEMORY_SERVER
grovememory setup
```

Your memory stays on your computer, and GroveMemory goes on without the web app. The command asks before it erases the copy in Cloudflare. [What stays afterwards](deploy.md#taking-it-all-down)

## More

- [Every view and gesture](page.md)
- [Everything about deploying](deploy.md)
- [How the server works](server.md)

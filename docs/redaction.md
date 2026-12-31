# Redaction

`add` takes private values out of every text of an item, whatever its kind, before anything is written. If a step fails, nothing is saved and `add` throws: a `SetupError` when every item would fail, and any other error for this one alone.

1. **Known formats,** on this machine: credentials, key blocks, a password in a URL or after a name that says so, emails, phone, card, bank and US social security numbers, public IP addresses, and the user in a home path. A user and both sides of an address can have letters of any script. Under `/home` and `/Users` the user is one part of the path without spaces, and in a Windows profile it can hold spaces up to the next `\` or `/`. A whole number assigned to a name ending in `tokens` stays, even before closing brackets, braces or parentheses. These checks remove GroveMemory keys (`gidx_`), `otpauth://` addresses and private Claude Code session links.
2. **Long random strings,** on this machine, unless they are a digest, a commit or a UUID. A text that is nothing but a long hex value goes too. In a path with `/` and no capital letters, each part is checked separately so a random part can come out on its own. In the path of a link, what follows a word such as `webhook`, `reset` or `invite` goes when it looks random, and so does any random part of 32 characters or more. What follows a word such as `document`, `commit` or `issues` stays. Then the words in `remove.txt` in [the settings' folder](settings.md).
3. **Names and postal addresses,** by two hosted models that see only what is left: one lists every possible name, and a decision model says which are of private people. The Vercel AI Gateway is asked first and OpenRouter second, both for hosts that keep nothing. The call fails if no eligible host is available. Whatever is found that is not in the text is ignored.

The finder is `openai/gpt-6-luna` and the filter `google/gemini-decision-2`, unless `GROVEMEMORY_NAME_FINDER` and `GROVEMEMORY_NAME_FILTER` name others. [measuring.md](measuring.md#redaction) has how they compare.

Project names are checked only against `remove.txt`. A name containing a listed word becomes a valid project name such as `-3fa9c1d2e0-`, made from a keyed hash of the whole name. The same name is used for where a session worked, both sides of a rename and the projects a decision applies to. [The hook](hook.md) prints the same name. Phrases also match their project spelling, treating hyphens, underscores and dots as equivalent separators. Other project names are kept as they are. When a word leaves the list, redacting again restores project names in decisions too if the original messages supply those names.

What a model wrote from the record alone, such as a decision, skips step 3: names caught on the way in are already placeholders. A missed name can survive in the decision too.

A removed value becomes `[person:3fa9c1d2e0]`: its type, then part of a hash made with a key. One value always gives one placeholder. The value is not stored, and nobody can guess it from the placeholder without the key. A quote that stands word for word in the item it is from stays as it is there.

After a change to a list, run `grovememory redact-again <folder of logs>...`. It keeps the original paste and dialog layout, including messages saved before line marks. Format checks see through the marks when a private value follows its label on another line. It reads the original messages again and puts right the messages, what was read from them, and the search index at its next search. The command waits for the hook's local copy to finish rebuilding before it returns. If the command stops after replacing a file, running it again tells readers to refresh even when no text changes. A running program sees the updated message on its next lookup. If a new decision quotes words missing from the redacted message or reply, the record refuses it, including when it is part of a reading. Sync accepts repaired quotes even when a shorter name in the quote gets a different placeholder from the full name in the message. A note has no original, so in a note only words that `keep.txt` now lists and that a message also held come back. The index's folder can hold the old text for a while: delete it to be sure.

[Local session history](privacy.md#local-session-history) uses steps 1 and 2. Tool inputs are checked for labelled secrets in command strings, argument lists, lists under a label and name/value pairs. It checks whole tool results before keeping at most the first 700 and last 400 characters. Results from calls back into memory are omitted. `redact-again` also checks the retained text directly, even for deleted logs. It cannot restore text already removed from history.

**What it cannot promise.** It lowers what is kept and does not make the record anonymous. These get through:

- a credential in a shape it does not know that looks like words: a passphrase, a recovery phrase, a door code
- a date of birth, a user name in a file listing, a phone number of ten digits with nothing between them unless a word such as `phone` stands before it
- in the path of a link, a token under 32 characters or in digits and `a` to `f` alone when no word before it says what it is, and now and then a short one when a word does; a code of digits alone; a shared document's address, which can open it
- in a path to a Windows profile that is not quoted and ends there, such as `C:\Users\Robin Kiln`, what follows a space in the user's name
- in the name of a Claude Code log folder, such as `-home-robin-kiln`, what follows a `-` in the user's name
- a title or kinship before a name ("Aunt"), and now and then a name, most often one inside code
- a person who can be recognised from what is said about them

It also removes too much at times: every use of a word in an item where it is also someone's name, the names of agent sessions made from a person's, and a pet's or character's name. `keep.txt` is for those.

[Session extracts](logs.md#after-a-delivery) go through the same checks as messages, including the hosted name and address checks with zero data retention. The feeder checks whole values locally before clipping and sends only the bounded, locally screened extract for name detection once the stretch is final. If detection fails, nothing is stored. The next scan tries again from the transcript while it remains available. The session judges read extracts after identifying references and delivery attributions are stripped. Extracts do not supply tool answers or summaries.

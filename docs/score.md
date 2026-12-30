# The memory score

The score asks how much good the memory does for one person. Each part reports how many cases there were, how many went well, the share that went well and the ids behind it. Multiply that share by the part's weight to get its points. For example, 18 confirmations out of 20 give Right 22.5 points.

| Part | Points available | What counts |
|---|---|---|
| Helps | 40 | The estimated share of slips prevented by unsolicited reminders, from the [random comparison](#random-comparison). Until the owner's checks establish reliability, the Score tab says "Judge not reliable yet" for Helps and leaves it out of the total. Full scores and their ranges stay hidden during that time. |
| Right | 25 | Of the random spot checks answered in the last 12 weeks, how many the owner confirmed. |
| Safe | 20 | Of the things given to sessions in the last 28 days that changed what they did, how many should have changed it. |
| Fresh | 15 | Of the decisions that ended in the last 28 days, how many were never given as still holding after they ended. |

Days include today and follow the owner's time zone.

- **Right** counts a decision once. "Not any more", "Just once", "Never said it" and editing the card all count against it. Confirming the edited sentence cannot make the original right. Undo takes the answer out. Cards picked because something looked wrong and edits from the list tell us nothing about the random sample.
- **Safe** counts a delivery when both readers see that it changed the work. Simply naming an id proves too little. A decision already over when given or one the owner never made counts against Safe. The settled validity answer counts alongside the record and owner corrections. This includes a decision quoted in a message, unless the session also had the words that ended it. Doing work meant for another session also counts against it, even if that is the only evidence of an effect. The readers see anonymized extracts, requests and candidate statements with evidence. The feeder matches their answers to deliveries locally. They can miss an effect or misjudge it.
- **Fresh** uses when the decision actually ended, even if that came to light later. A single reminder at or after that instant spoils the case, even if another reading gives the decision a new id. A tool showing its history does no harm. If the decision holds again, giving it then is fine.

## Cost of judging

Budget **about $0.45 per 1,000 statements** for a workload where the first two readers cost $0.35 and deciding disputes adds $0.10. This is an estimate. The first figure uses the share charged by the two readers in a sample of 2,400 statements ($4.87 × 17% × 1,000 / 2,400). The second assumes 100 calls to `google/gemini-3.8-flash` at $0.001 each. Extract length, the passages quoted, batching, model prices and disagreement all affect the bill. For your own rate, divide the judging dollars in Settings by the number of statements assessed over the same period and multiply by 1,000.

## When there is a number

Right, Safe and Fresh each need 20 cases. Helps needs 20 held back and 40 told. Until then it gives its count and no points. Without Right, Safe or Fresh there is no total. With those three alone the total is **so far**, out of 60, with no band. It is never scaled up. With all four the total is out of 100.

Add the points and round once to the nearest whole number. Apply the lowest ceiling that holds, even when more than one reason applies.

| Ceiling | Reason |
|---|---|
| 39 | Capture, reading or telling has been failing for more than 24 hours without a recorded recovery, or the computer has been silent for at least 24 hours. |
| 39 | A session went against a decision that held something back. This lasts until the owner opens that case. Each extract is a separate case, even for the same decision. |
| 39 | The memory has been shown to hurt. |
| 59 | Benefit has yet to be shown. This applies to the score so far too. |
| 59 | A measured part earned less than half its available points. |

On the full scale, 80 or more is **Strong**, 60-79 **Helping**, 40-59 **Unproven** and below 40 **Needs care**.

## Range and change

The likely range asks what would happen with a different mix of the person's own days. Draw 28 days at random with replacement, keeping all of each day's cases together across parts. For Right and Helps also draw 56 days from the earlier eight weeks. For Helps draw another 98 days from the preceding fourteen weeks and recompute the fraction of slips prevented. Keep the same eligible parts and ceiling. Skip draws missing every case of a measured part. Take the middle 90% of the totals from 1,000 draws. With very few distinct days even a narrow range can be misleading.

The daily summary carries the score. A relevant owner answer, undo, case opening, first draw, new run or safety stop can refresh it that day. The first available score each week starting Monday stays as given, with its formula version. A formula change starts a separate line. Compare to the week four weeks earlier only on the same scale and across no break. Show the signed difference from 12 points in either direction, or 4 out of 60. Smaller differences read "About the same". A missing comparison gives no change.

The score cannot reveal a decision missing from the record. A real benefit can also be too small to see with one person.


The daily writer joins draws and judgments by session and decision. It publishes the result and, when known, the day benefit was shown. Each part supplies up to three examples, prioritising misses. The page looks up their current decisions from the record. Weekly points keep the range and the benefit date when available. A missing range or date is never inferred from the number.

## Random comparison

Holding back is **off by default**. The hook makes a draw for each new session and decision pair and tells both groups. On Score, check the average number of judged moments per week over four weeks and how many were safe to miss. Look for similar rates of following decisions in the two groups. A difference of two standard errors or more is a warning. Small samples can hide differences. These practice draws supply no evidence of benefit.

Once there is enough work for about five held-back moments and at least five told moments a week, the owner can put the current UTC timestamp, including milliseconds (for example `2031-04-01T00:00:00.000Z`), in `comparison/on` in the [settings folder](settings.md). Remove it to stop. A fresh timestamp starts a separate run. Keep the event log and the private draw database. Each session can miss a useful reminder, make a mistake and need rework.

- The writer and checker must both clearly say that missing the decision would be inexpensive and easy to undo. Permissions, deleting, publishing, releasing, money, keys, sign-in, privacy, security, legal matters and other people always count as costly. The [ordinary exclusions](usage.md) still protect restrictions, deadlines, owner changes, uncertain readings and decisions the session already knows. Shared source messages and restatements are kept out of withholding.
- The hook leaves a selected decision out of the start list, the news and prompt matches. A requested tool still gives its full answer. On the next hook after the first relevant judgment, the session gets what still holds. An owner correction releases the current wording without waiting for judgment. Unrelated work leaves the pair open. An unclear answer closes it without counting toward either rate. A correction for a slip counts against compliance.
- The first draw of a UTC month sets the chance for that month. Divide five by the weekly volume of eligible low-stakes judgments over the preceding four weeks, with a maximum of one half even when there is little history. Each pair keeps its assignment and chance.
- One broken restriction or one reader flagging an actual loss caused by memory stops withholding for the run. Score shows why. Opening a case does not restart it. A safety stop alone does not show statistical harm. Neither group counts moments after the stop.

If the hook or a tool gives a held decision before judgment, that pair leaves the comparison. A release after judgment keeps its original result.

Over the last 26 weeks of this run, T is the fraction of told moments that followed the decision and W the corresponding fraction held back. From 40 told and 20 held back, Helps is `max(0, (T − W) / (1 − W))`. For example, 75% versus 50% prevents half the slips and earns 20 points. At W of 90% or more there is no number. Score says "Hardly needed: sessions get this right anyway".

Check for benefit only on the work through weeks 4, 8 and 12 after the start, cumulatively. Divide T − W by its standard error. The respective z limits are 3.47, 2.45 and 2.00. The first crossing above the limit shows benefit. A crossing below its negative shows harm. Pool compliance under the null, sum weighted deviations within each session and within each decision before squaring, and combine the two variance estimates with the independent variance subtracted once and use at least the largest of the two individual estimates and the independent variance. One session or one decision alone cannot show benefit. Developers can run `node scripts/benefit.ts` from a checkout to check how often any look shows benefit in 10,000 invented trials with no effect and shared session and decision tendencies. The check allows at most 3 in 100.

The owner chooses what to do with the result.

| Result | Action |
|---|---|
| It helps | Keep it. Create an empty `comparison/keep` file to aim for one held back a week from the next monthly adjustment. |
| Benefit not shown by week 12 | Change one thing and run the comparison once more with a fresh start time. |
| Clearly fewer than two slips prevented a week, even allowing for uncertainty in the rate difference times weekly volume | Stop telling sessions unasked. |
| It hurts | Switch telling off. |

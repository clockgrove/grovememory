# Briefs

`what_holds` with `show: brief` gives what holds for one project, shortened, for a session to carry. A model joins and shortens decisions into lines, and a decision model checks each line against the sentences and the exact words of those it cites.

- Code decides what is shown, from the record, on every call. A line goes as soon as a decision it cites stops holding.
- A decision with no good line is given as its own sentence: the line said more or less, was no shorter, cited something it was not given, or was never written.
- A sentence the owner added or reworded goes into the brief as written. Any kept line that cites it is left out.
- One that lasts until an event, or is to be asked about first, is never shortened, and comes first.
- A brief is as long as what holds needs. Nothing is left out to reach a length. One longer than a page of `what_holds` has pages too.

`GROVEMEMORY_BRIEF_DIR` names the folder of the kept lines, by its full path, apart from the record's: the record is written once, and lines are replaced. One file is for each project and one for what applies everywhere, so projects share its cost. Delete the folder and the next brief is made again.

- Models are asked only when a brief is, and only about decisions that are new to it or whose line has gone. When they give no answer, the brief has the decisions' own sentences and says why, and the next one tries again.
- `GROVEMEMORY_BRIEF_WRITER` is `openai/gpt-6-luna` and `GROVEMEMORY_BRIEF_CHECKER` is `google/gemini-decision-2` unless set. Another model makes every line again.

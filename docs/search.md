# Search

`GROVEMEMORY_INDEX_DIR` names the folder of the GroveIndex index, by its full path, apart from the record's. The index is a copy: delete the folder and the next search builds it again. The first use downloads GroveIndex's text models, about 260 MB, to its models folder; everything runs on this machine.

`search(items, words)` indexes any decision, message or note that is new or was redacted again, then ranks them all. How each hit stands is worked out from `items` at that moment, never from the index. A message has the standings of the decisions read from it. A note is a session's own words, so it has none. `keep` picks the items to search among.

The same words over the same items give the same hits in the same order, also after the index is built again or from items in another order. Only where some 100 texts or more are exactly as near as each other can the choice among them change.

## Better ordering for past_find

If you often search long histories by meaning, a graphics card can help put the right exchange first. In a trial on 50 questions the right message came first 31 times with local scoring and 22 times without it. Exact searches with `past_grep` are unchanged.

Setup offers this in either mode on Apple silicon or a Linux x64 computer (including WSL) with a working NVIDIA driver and card. It defaults to yes, including without a terminal. Use `grovememory setup --search-only --no-rerank` to install offline. To enable it later run `grovememory rerank on` (add `--yes` without a terminal). No account or key is needed.

- Linux downloads 713 MB of NVIDIA libraries and the 300 MB model. Allow about 1.2 GB of card memory.
- A Mac downloads the 600 MB model.
- If needed, setup also gets GroveIndex and its dependencies from npm (allow about 350 MB to download, 1 GB on disk). It uses the same session history.

The model is `gte-reranker-modernbert-base`. A warm trial chooses the largest pool that fits in one second. It tests 34 typed messages, 33 statements and 33 runs, then 20 of each, then 10 of each, allowing one distinct final reply per candidate. After the scored matches, ordinary results fill any remaining space. If none fits, ordering stays off. Each candidate and its exchange's last reply get a score for the 1,200-character window with the most distinct question words, at up to 256 tokens. The higher score counts.

A separate thread handles scoring requests while the history service saves entries. The feeder finishes the excerpt in progress, then waits for pending scores before starting another excerpt, up to the cold request limit. The scoring service shares the model across sessions, loads it on demand and frees it after ten idle minutes. The first search after a pause waits up to 6 seconds in total for loading and scoring. Searches during loading share that load. On an RTX 2060 SUPER, expect about 4.5 seconds for the first search after the service starts and about 1.5 seconds after an idle pause. Once the model is loaded, the limit is 1.5 seconds. If the service is unavailable, loading or scoring fails, or the limit expires, you get the usual results. The next search can try loading again.

`grovememory status` reports the route (CUDA or Core ML), pool and last scoring time. Run `grovememory rerank off` to stop using it or add `--remove` to delete the files in `~/.grovememory/rerank` and packages used only for ordering.

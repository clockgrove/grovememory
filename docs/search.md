# Search

`GROVEMEMORY_INDEX_DIR` names the folder of the GroveIndex index, by its full path, apart from the record's. The index is a copy: delete the folder and the next search builds it again. The first use downloads GroveIndex's text models, about 260 MB, to its models folder; everything runs on this machine.

`search(items, words)` indexes any decision, message or note that is new or was redacted again, then ranks them all. How each hit stands is worked out from `items` at that moment, never from the index. A message has the standings of the decisions read from it. A note is a session's own words, so it has none. `keep` picks the items to search among.

The same words over the same items give the same hits in the same order, also after the index is built again or from items in another order. Only where some 100 texts or more are exactly as near as each other can the choice among them change.

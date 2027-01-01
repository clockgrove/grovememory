"""recall-eval around ask.ts: recall.py logs, before it, and recall.py score <run>..., after it.
recall.py logs larger adds the 715 sessions that larger.jsonl names, and gets them first.

A run is a file of replies, {"id", "text"} on each line, named after its tool: funes.jsonl, cass-10.jsonl.
docs/benchmark.md has the call that gives each tool's replies.

recall.py hits <run> writes a run of ask.ts for the benchmark's own score.py."""
import collections, datetime, hashlib, itertools, json, os, random, re, shutil, sqlite3, statistics, sys, urllib.request
import pyarrow.parquet

os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../results/recall"))
questions = [json.loads(line) for line in open("questions.jsonl")]


def read(file):
    rows = pyarrow.parquet.read_table(file, columns=["session_id", "messages", "sent_at"]).to_pylist()
    return [s | {"messages": [json.loads(m) if isinstance(m, str) else m for m in s["messages"]]} for s in rows]


sessions = read("traces.parquet")


def uid(value):
    h = hashlib.sha256(value.encode()).hexdigest()
    return f"{h[:8]}-{h[8:12]}-4{h[13:16]}-8{h[17:20]}-{h[20:32]}"


def text_of(message):
    content = message.get("content") or ""
    return content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)


def given(arguments):
    try:
        arguments = json.loads(arguments) if isinstance(arguments, str) else arguments
    except ValueError:
        pass
    return arguments if isinstance(arguments, dict) else {"input": arguments}


def started(n, session=None):
    if sent := (session or sessions[n])["sent_at"]:
        return datetime.datetime.fromisoformat(sent.replace("Z", "+00:00")).replace(microsecond=0)
    return datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc) + datetime.timedelta(hours=n)


def larger():
    """The sessions that larger.jsonl names, each once."""
    named = [json.loads(line) for line in open("larger.jsonl")]
    wanted = {s["session_id"] for s in named}
    for repo, revision, path in sorted({(s["repo"], s["revision"], s["path"]) for s in named}):
        file = f"larger/{repo.replace('/', '-')}.parquet"
        if not os.path.exists(file):
            os.makedirs("larger", exist_ok=True)
            urllib.request.urlretrieve(f"https://huggingface.co/datasets/{repo}/resolve/{revision}/{path}", f"{file}.part")
            os.replace(f"{file}.part", file)
        for s in read(file):
            if s["session_id"] in wanted:
                wanted.remove(s["session_id"])
                yield s


def logs(more=()):
    """Each session as a log in Claude Code's form, its messages a second apart."""
    shutil.rmtree("projects", ignore_errors=True)
    os.makedirs("projects/work")
    for n, s in enumerate(itertools.chain(sessions, more)):
        sid, start = uid(s["session_id"]), started(n, s)
        with open(f"projects/work/{sid}.jsonl", "w") as out:
            for k, m in enumerate(s["messages"]):
                at = (start + datetime.timedelta(seconds=k)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
                row = {"uuid": uid(f"{sid} {k}"), "timestamp": at, "sessionId": sid, "cwd": "/work", "entrypoint": "cli"}
                text, role = text_of(m), m["role"]
                if role == "user" and text:
                    row |= {"type": "user", "origin": {"kind": "human"}, "message": {"role": "user", "content": text}}
                elif role == "assistant":
                    parts = [{"type": "text", "text": text}] if text else []
                    parts += [{"type": "tool_use", "id": sid[:8] + str(t["id"]), "name": t["function"]["name"],
                               "input": given(t["function"]["arguments"])} for t in m.get("tool_calls") or []]
                    if not parts:
                        continue
                    row |= {"type": "assistant", "message": {"role": "assistant", "content": parts}}
                elif role == "tool":
                    result = {"type": "tool_result", "tool_use_id": sid[:8] + str(m.get("tool_call_id")), "content": text}
                    row |= {"type": "user", "message": {"role": "user", "content": [result]}}
                else:
                    continue
                out.write(json.dumps(row) + "\n")


def plain(text):
    """Letters and digits only. A JSON reply's escapes are read as what they stand for."""
    text = re.sub(r"\\+[nrt]", " ", text)
    text = re.sub(r"\\+u([0-9a-fA-F]{4})", lambda m: chr(int(m[1], 16)), text)
    return re.sub(r"[\W_]+", "", text.lower())


def stretches(text):
    return {text[i:i + 40] for i in range(len(text) - 39)}


def results(run, text):
    """A reply's results in their order, each with all that it shows."""
    if run.startswith("funes"):
        return re.split(r"(?m)^\[\d{4}-[^\]]+\] \S+ \S+ \S+ +score=.*$", text)[1:]
    if run.startswith("agentsview"):
        return [match["snippet"] for match in json.loads(text)["matches"]]
    if run.startswith("cass"):
        try:
            return ["\n".join([hit["content"], hit["snippet"], hit["title"]]) for hit in json.loads(text)["hits"]]
        except ValueError:  # cut at 30,000 characters
            return re.split(r'\n    \{\n      "title"', text)[1:]
    if run.startswith("mempalace"):
        return [hit["text"] for hit in json.loads(text)["results"]]
    if run.startswith("memex"):
        parts = ("before", "text", "after")
        return ["\n".join([hit["snippet"], *("".join(m.get(p) or "" for p in parts) for m in hit["matches"])])
                for hit in json.loads(text)["results"]]
    return re.split(r"(?m)^#\d+ .* · (?:person|agent) · \w+$", text)[1:]


def score(runs):
    """Found: shown are 40 letters and digits in a row of a right message, which at most 5 messages have."""
    random.seed(1231)
    told = {(g["session_id"], g["message"]) for q in questions for g in q["gold"]}
    right, everything = {}, []
    for s in sessions:
        for k, m in enumerate(s["messages"]):
            calls = [json.dumps(t, ensure_ascii=False) for t in m.get("tool_calls") or []]
            # Escapes stay in the message here: they are read as in a reply, by plain().
            everything.append(plain(" ".join([text_of(m), *calls, m.get("reasoning_content") or ""])))
            if (s["session_id"], k) in told:
                right[s["session_id"], k] = stretches(everything[-1])
    wanted, seen = set().union(*right.values()), collections.Counter()
    for text in everything:
        seen.update(stretches(text) & wanted)
    found = collections.defaultdict(list)
    for run in runs:
        replies = {r["id"]: r["text"] for r in map(json.loads, open(f"{run}.jsonl"))}
        for q in questions:
            text = replies.get(q["id"], "")
            listed = results(run, text) if text else []
            right_ones = [right[g["session_id"], g["message"]] for g in q["gold"]]
            for depth in (1, 3, 8, None):
                shown = [text] if depth is None else listed[:depth]
                pieces = set().union(*(stretches(plain(x)) for x in shown))
                found[run, depth].append(any(seen[x] <= 5 for ones in right_ones for x in ones & pieces))
        first, third, eighth, whole = (sum(found[run, depth]) for depth in (1, 3, 8, None))
        size = statistics.median(len(text) for text in replies.values())
        print(f"{run}: of {len(questions)}, in the first result {first}, the first 3 {third}, the first 8 {eighth}, "
              f"the whole reply {whole}; median reply {size:.0f} characters")
    for other in runs[1:]:
        for depth in (1, 3, 8, None):
            gaps = [a - b for a, b in zip(found[runs[0], depth], found[other, depth])]
            draws = sorted(sum(random.choices(gaps, k=len(gaps))) for _ in range(10000))
            lead, low, high = (100 * x / len(gaps) for x in (sum(gaps), draws[250], draws[9749]))
            print(f"{runs[0]} - {other}, {depth or 'whole'}: {lead:.1f} points ({low:.1f} to {high:.1f})")


def hits(run):
    """The messages that each result shows, by their place in the session, which the time of an entry tells."""
    places = {uid(s["session_id"]): (s["session_id"], started(n), len(s["messages"])) for n, s in enumerate(sessions)}
    store = sqlite3.connect("file:record.sessions/history.sqlite?mode=ro", uri=True)
    look = "SELECT session, at, durationMs, answeringAt FROM entries WHERE rowid = ?"

    def shown(number, answered=False):
        log, at, took, answering = store.execute(look, (number,)).fetchone()
        session, start, count = places[log]
        second = lambda when: round((datetime.datetime.fromisoformat(when.replace("Z", "+00:00")) - start).total_seconds())
        at = second(at)
        every = [at] + ([at + round(took / 1000)] if took else []) + ([second(answering)] if answered and answering else [])
        return [{"session_id": session, "message": k} for k in every if 0 <= k < count]

    with open(f"{run}-hits.jsonl", "w") as out:
        for reply in map(json.loads, open(f"{run}.jsonl")):
            listed = []
            for line in reply["text"].split("\n"):
                if own := re.match(r"#(\d+) .* · (?:person|agent) · \w+$", line):
                    listed.append(shown(int(own[1])))
                    number = int(own[1])
                elif beside := re.match(r"(?:Opening typed|Last reply|Next typed) #(\d+) ", line):
                    listed[-1] += shown(int(beside[1]))
                elif listed and line.startswith("Answering "):
                    listed[-1] += shown(number, answered=True)
            out.write(json.dumps({"id": reply["id"], "hits": listed, "chars": len(reply["text"])}) + "\n")


if sys.argv[1:] == ["logs"]:
    logs()
elif sys.argv[1:] == ["logs", "larger"]:
    logs(larger())
elif sys.argv[1:2] == ["hits"] and sys.argv[2:]:
    for run in sys.argv[2:]:
        hits(run)
elif sys.argv[1:2] == ["score"] and sys.argv[2:]:
    score(sys.argv[2:])
else:
    print(__doc__)

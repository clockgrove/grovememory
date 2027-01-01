"""recall-eval around ask.ts: recall.py logs, before it, and recall.py score <run>..., after it.

A run is a file of replies, {"id", "text"} on each line, so any tool's replies can be scored."""
import collections, datetime, hashlib, json, os, random, re, statistics, sys
import pyarrow.parquet

os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../results/recall"))
questions = [json.loads(line) for line in open("questions.jsonl")]
sessions = pyarrow.parquet.read_table("traces.parquet", columns=["session_id", "messages", "sent_at"]).to_pylist()
for s in sessions:
    s["messages"] = [json.loads(m) if isinstance(m, str) else m for m in s["messages"]]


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


def logs():
    """Each session as a log in Claude Code's form, its messages a second apart."""
    os.makedirs("projects/work", exist_ok=True)
    for n, s in enumerate(sessions):
        sid = uid(s["session_id"])
        start = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc) + datetime.timedelta(hours=n)
        if s["sent_at"]:
            start = datetime.datetime.fromisoformat(s["sent_at"].replace("Z", "+00:00"))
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


def score(runs):
    """Found: the reply shows 40 letters and digits in a row of a right message, which at most 5 messages have."""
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
    found = {}
    for run in runs:
        replies = {r["id"]: r["text"] for r in map(json.loads, open(f"{run}.jsonl"))}
        found[run] = []
        for q in questions:
            shown = stretches(plain(replies.get(q["id"], "")))
            found[run].append(any(seen[x] <= 5 for g in q["gold"] for x in right[g["session_id"], g["message"]] & shown))
        kinds = collections.Counter(q["kind"] for q, hit in zip(questions, found[run]) if hit)
        size = statistics.median(len(t) for t in replies.values())
        print(f"{run}: {sum(found[run])} of {len(questions)} {dict(kinds)}, median reply {size:.0f} characters")
    for other in runs[1:]:
        gaps = [a - b for a, b in zip(found[runs[0]], found[other])]
        draws = sorted(sum(random.choices(gaps, k=len(gaps))) for _ in range(10000))
        lead, low, high = (100 * x / len(gaps) for x in (sum(gaps), draws[250], draws[9749]))
        print(f"{runs[0]} leads {other} by {lead:.1f} points ({low:.1f} to {high:.1f})")


if sys.argv[1:] == ["logs"]:
    logs()
elif sys.argv[1:2] == ["score"] and sys.argv[2:]:
    score(sys.argv[2:])
else:
    print(__doc__)

"""The MEME benchmark for GroveMemory and three other systems. docs/benchmark.md has the whole run.

meme.py convert | read | context dense|md|whole | answer <system> <model> <round> | judge <system> <model> <round> | score | spent
Systems: grovememory, md (the lines picked from a notes file), whole (that file as it is), dense (search by meaning), full (the whole conversation).
Each step goes on from what is on disk, under evals/results/meme.
SET=used takes the 20 conversations that GroveMemory was built with, SET=final (the default) the 80 others.
"""
import collections, datetime as D, fcntl, glob, json, os, random, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.join(HERE, "../results/meme"); os.chdir(ROOT)
CODE = os.path.abspath("MEME-public/code"); sys.path.insert(0, CODE)
SET = os.environ.get("SET", "final"); RUN = f"run-{SET}"; os.makedirs(RUN, exist_ok=True)
# The two kinds take turns, so that a run stopped by its limit has as many of each.
IDS = [f"{p}_{i:03d}" for i in (range(1, 11) if SET == "used" else range(11, 51)) for p in ("pl", "sw")]
if os.environ.get("ONLY"): IDS = os.environ["ONLY"].split(",")
KEY = os.environ.get("AI_GATEWAY_API_KEY", ""); URL = "https://ai-gateway.vercel.sh/v1"
MOST = float(os.environ.get("MOST", "2"))  # dollars for this set, over all steps
MODELS = {"luna": "openai/gpt-6-luna", "mini": "openai/gpt-4.1-mini"}
JUDGE = os.environ.get("JUDGE", "anthropic/claude-haiku-5.5"); WRITER = "google/gemini-3.8-flash"
# Dollars for a million tokens: in, in from the cache, out.
PRICE = {MODELS["luna"]: (.1, .01, .5), MODELS["mini"]: (.4, .1, 1.6), "openai/gpt-4o": (2.5, 1.25, 10), "anthropic/claude-haiku-5.5": (.1, .01, .5),
         WRITER: (.825, .0825, 4.125)}
PARTS = ("before_questions", "after_questions")
TASKS = {"ER": "Recall", "Agg": "Combine", "Tr": "History", "Del": "Taken back", "Cas": "Rule applied", "Abs": "Left in doubt"}

def total():
    try: return sum(json.loads(l)["usd"] for l in open(f"{RUN}/spent.jsonl"))
    except FileNotFoundError: return 0.0
def spend(what, usd):
    with open(f"{RUN}/spent.jsonl", "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX); f.write(json.dumps({"what": what, "usd": usd}) + "\n")
def check():
    if total() >= MOST: raise SystemExit(f"stopped: ${total():.2f} of ${MOST} spent")
def cost(model, u):
    p = PRICE[model]; d = getattr(u, "prompt_tokens_details", None); c = (getattr(d, "cached_tokens", 0) or 0) if d else 0
    return ((u.prompt_tokens - c) * p[0] + c * p[1] + (getattr(u, "completion_tokens", 0) or 0) * p[2]) / 1e6
def client():
    from openai import OpenAI
    return OpenAI(api_key=KEY, base_url=URL, max_retries=6, timeout=240)
def episodes(): return {e["episode_id"]: e for e in json.load(open("meme_filler32k.json"))}
def save(path, value):
    os.makedirs(os.path.dirname(path), exist_ok=True); json.dump(value, open(path + ".part", "w")); os.replace(path + ".part", path)
def each(todo, n, work):
    with ThreadPoolExecutor(n) as x:
        for f in [x.submit(work, i) for i in todo]: f.result()

def convert():
    iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%S.000Z")
    ts = lambda s: D.datetime.strptime(re.sub(r" \(\w+\)", "", s), "%Y/%m/%d %H:%M")
    all_ = episodes()
    for i in IDS:
        e = all_[i]; out, upto = [], []
        for n, s in enumerate(e["sessions"]):
            last = None
            for k, t in enumerate(s["conversation"], 1):
                if t["role"] == "user" and t["content"].strip():
                    out.append(dict(id=f"session-{n}-{k}", saidAt=iso(ts(s["timestamp"]) + D.timedelta(seconds=k)), session=f"session-{n}",
                                    project="work", text=t["content"], **({"answering": last} if last else {})))
                elif t["role"] != "user": last = t["content"]
            upto.append(len(out))
        stages = [dict(upTo=upto[min(e[k]["position_after_session"], len(upto) - 1)], at=iso(ts(e[k]["timestamp"])),
                       questions=[q["question"] for q in e[k]["questions"]]) for k in PARTS]
        save(f"{RUN}/in/{i}.json", dict(messages=out, stages=stages))
    print(len(IDS), "conversations")

def read():
    os.makedirs(f"{RUN}/read", exist_ok=True)
    def one(i):
        o = f"{RUN}/read/{i}.json"
        if os.path.exists(o): return
        check(); r = subprocess.run(["node", f"{HERE}/read.ts", f"{RUN}/in/{i}.json", o, "0.4"], capture_output=True, text=True, timeout=1700)
        # A conversation that stopped counts as its whole limit.
        m = re.search(r"\$([\d.]+)", r.stdout) if r.returncode == 0 else None; spend(f"read {i}", float(m[1]) if m else 0.4)
        print(i, r.stdout.strip() or r.stderr[-300:], flush=True)
    each(IDS, int(os.environ.get("AT_ONCE", "2")), one)

def context(kind):
    C = client()
    class Wrap:
        """The authors' notes-file agent on the gateway. A model that thinks gets 8,000 tokens a call in place of 2,000."""
        def __init__(s): s.chat = s; s.completions = s
        def create(s, **k):
            check(); k["max_tokens"] = 8000; r = C.chat.completions.create(**k); spend(f"context {kind}", cost(k["model"], r.usage)); return r
    def make():
        os.environ.update(OPENAI_API_KEY=KEY, OPENAI_BASE_URL=URL)
        if kind == "dense":
            from agents.dense_memory import DenseMemory
            a = DenseMemory(embedding_model="openai/text-embedding-3-small"); a._client = C; return a
        import agents._model_utils as mu; mu.make_openai_client = lambda m, api_key=None: Wrap()
        from agents.md_file import MDFlatMemory
        return MDFlatMemory(model="x", client=C, internal_model=WRITER)
    all_ = episodes()
    def one(i):
        o = f"{RUN}/context-{kind}/{i}.json"
        if os.path.exists(o): return
        e = all_[i]; a = make(); at = 0; out = {}
        for k in PARTS:
            to = e[k]["position_after_session"] + 1
            for s in e["sessions"][at:to]: a.ingest_session(s)
            at = to
            if kind == "whole": out[k] = [a.fs.get_all()] * len(e[k]["questions"]); continue
            with ThreadPoolExecutor(4) as x: out[k] = list(x.map(a.retrieve, [q["question"] for q in e[k]["questions"]]))
        if kind == "dense": spend("context dense", .001)  # about 40,000 tokens at $0.02 a million
        save(o, out); print(i, flush=True)
    each(IDS, 20, one)

def flat(sessions, n):
    return "\n".join(l for s in sessions[:n] for l in [f"[Session: {s['timestamp']}]"] +
                     [("User" if t["role"] == "user" else "Assistant") + f": {t['content']}" for t in s["conversation"]])
def answer(system, model, round_):
    from agents.base import UNIFIED_ANSWER_PROMPT as P
    C = client(); m = MODELS[model]; name = f"{system}-{model}-{round_}"; all_ = episodes()
    k = {"max_completion_tokens": 6000} if model == "luna" else {"temperature": 0, "max_tokens": 6000}
    def ask(ctx, q):
        check(); r = C.chat.completions.create(model=m, messages=[{"role": "user", "content": P.format(context=ctx, question=q["question"])}], **k)
        spend(f"answer {name}", cost(m, r.usage)); return {**q, "agent_answer": (r.choices[0].message.content or "").strip()}
    def one(i):
        o = f"{RUN}/answers/{name}/agent_{i}.json"
        if os.path.exists(o): return
        e = all_[i]; res = {}
        src = json.load(open(f"{RUN}/read/{i}.json" if system == "grovememory" else f"{RUN}/context-{system}/{i}.json")) if system != "full" else None
        for n, part in enumerate(PARTS):
            def ctx(j):
                if system == "full": return flat(e["sessions"], e[part]["position_after_session"] + 1)
                if system == "grovememory": return src["stages"][n]["holds"] + "\n\n---\n\n" + src["stages"][n]["found"][j]
                return src[part][j]
            res[part.split("_")[0] + "_answers"] = [ask(ctx(j), q) for j, q in enumerate(e[part]["questions"])]
        save(o, dict(episode_id=int(i[3:]), domain=e["domain"], config=dict(agent_type=name, agent_model=m), **res))
    each(IDS, 10, one)

def judge(system, model, round_):
    name = f"{system}-{model}-{round_}"; check(); out = f"{RUN}/judged/{name}"
    if len(glob.glob(f"{out}/eval_*.json")) >= len(IDS): return
    r = subprocess.run([sys.executable, f"{HERE}/judge.py", "-d", f"{RUN}/answers/{name}", "-o", out, "--judge-model", JUDGE, "-w", "4", "--check-workers", "4"],
                       env={**os.environ, "OPENAI_API_KEY": KEY, "OPENAI_BASE_URL": URL, "MEME_CODE": CODE}, capture_output=True, text=True)
    if r.returncode: raise SystemExit(r.stderr[-600:])
    u = [json.load(open(f)).get("judge_usage") or {} for f in glob.glob(f"{out}/eval_*.json")]
    spend(f"judge {name}", sum(x.get("input_tokens", 0) * PRICE[JUDGE][0] + x.get("output_tokens", 0) * PRICE[JUDGE][2] for x in u) / 1e6)

def score():
    """A conversation's cases are taken together over the rounds, and intervals come from drawing conversations again."""
    A = collections.defaultdict(lambda: collections.defaultdict(lambda: collections.defaultdict(list))); rounds = collections.Counter()
    for d in sorted(p for p in glob.glob(f"{RUN}/judged/*")):
        system, model, _ = os.path.basename(d).rsplit("-", 2); rounds[system, model] += 1
        for f in glob.glob(d + "/eval_*.json"):
            for a in json.load(open(f))["after_answers"]:
                t = a["task_type"].split(" (")[0]
                A[system, model][re.search(r"(pl|sw)_\d+", os.path.basename(f))[0]][t].append(bool(a["u_pass"] and (t not in ("Cas", "Abs", "Del") or a.get("pass_type") == "real")))
    share = lambda E, t: (lambda v: sum(v) / len(v) if v else 0)([x for e in E for x in e.get(t, [])])
    mean = lambda E: sum(share(E, t) for t in TASKS) / 6
    rnd = random.Random(1); out = {}
    for (system, model), E in sorted(A.items(), key=lambda x: (x[0][1], -mean(x[1].values()))):
        b = sorted(mean([E[i] for i in rnd.choices(list(E), k=len(E))]) for _ in range(4000))
        r = out[f"{system} {model}"] = dict(conversations=len(E), rounds=rounds[system, model], overall=mean(E.values()), low=b[100], high=b[3899], tasks={TASKS[t]: share(E.values(), t) for t in TASKS})
        ours = A.get(("grovememory", model))
        if ours and system != "grovememory":
            ids = [i for i in ours if i in E]; diff = lambda s: mean([ours[i] for i in s]) - mean([E[i] for i in s])
            b = sorted(diff(rnd.choices(ids, k=len(ids))) for _ in range(4000)); r["lead"] = dict(on=len(ids), by=diff(ids), low=b[100], high=b[3899])
        print(f"{model:5}{system:12} n={len(E)} x{r['rounds']} {r['overall']:.3f} ({r['low']:.2f} to {r['high']:.2f}) " + " ".join(f"{k} {v:.2f}" for k, v in r["tasks"].items())
              + (f" | GroveMemory leads by {r['lead']['by']:.2f} ({r['lead']['low']:.2f} to {r['lead']['high']:.2f})" if "lead" in r else ""))
    save(f"{RUN}/scores.json", out)
def spent():
    c = collections.Counter()
    for l in open(f"{RUN}/spent.jsonl"): x = json.loads(l); c[" ".join(x["what"].split()[:2]) if not x["what"].startswith("read") else "read"] += x["usd"]
    for k, v in c.most_common(): print(f"${v:.3f}  {k}")
    print(f"${total():.2f} of ${MOST}")

if __name__ == "__main__":
    STEP, *ARGS = sys.argv[1:]
    dict(convert=convert, read=read, context=context, answer=answer, judge=judge, score=score, spent=spent)[STEP](*ARGS)

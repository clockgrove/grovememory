"""Plain search: 256-token windows, the 128 nearest by meaning, 15 kept by a reranker, shown as whole messages.

Writes passages.json for run.ts answer plain. Needs a graphics card with 8 GB.
"""
import hashlib, json, os
import numpy as np, tiktoken, torch
from transformers import AutoModel, AutoModelForSequenceClassification, AutoTokenizer

HERE = os.path.dirname(os.path.abspath(__file__)); os.chdir(os.path.join(HERE, "../results/longmemeval"))
cases = json.load(open("longmemeval_s_cleaned.json")); tokens = tiktoken.get_encoding("cl100k_base")
torch.set_grad_enabled(False)

def split(date, turns):
    """Windows of 256 tokens, 32 shared, each with the first and last message it touches."""
    ids, message = [], []
    for i, turn in enumerate(turns):
        part = tokens.encode(f"[{date}] {turn['role']}: {turn['content']}\n", disallowed_special=())
        ids += part; message += [i] * len(part)
    found, start = [], 0
    while True:
        end = min(start + 256, len(ids)); found.append((tokens.decode(ids[start:end]), message[start], message[end - 1]))
        if end >= len(ids): return found
        start += 224

# Many questions share sessions, so each different one is read once.
windows, places, per_case = [], {}, []
for case in cases:
    mine = []
    for s, (date, turns) in enumerate(zip(case["haystack_dates"], case["haystack_sessions"])):
        if not turns: continue
        key = hashlib.sha256(json.dumps([date, [[t["role"], t["content"]] for t in turns]]).encode()).hexdigest()
        if key not in places:
            found = split(date, turns); places[key] = range(len(windows), len(windows) + len(found)); windows += found
        mine += [(s, w) for w in places[key]]
    per_case.append(mine)

def load(kind, name): return AutoTokenizer.from_pretrained(name), kind.from_pretrained(name, torch_dtype=torch.float16).cuda().eval()
def batches(texts, size):
    order = np.argsort([len(t) for t in texts])
    for i in range(0, len(texts), size): yield order[i:i + size]
def inputs(tokenizer, *texts): return tokenizer(*texts, padding=True, truncation=True, max_length=512, return_tensors="pt").to("cuda")

tokenizer, model = load(AutoModel, "BAAI/bge-base-en-v1.5")
def embed(texts):
    out = np.zeros((len(texts), 768), np.float32)
    for some in batches(texts, 96):
        first = model(**inputs(tokenizer, [texts[i] for i in some])).last_hidden_state[:, 0].float()
        out[some] = torch.nn.functional.normalize(first, dim=-1).cpu().numpy()
    return out
vectors = embed([text for text, _, _ in windows])
questions = embed(["Represent this sentence for searching relevant passages: " + c["question"] for c in cases])
del model; torch.cuda.empty_cache()

tokenizer, ranker = load(AutoModelForSequenceClassification, "BAAI/bge-reranker-v2-m3")
passages, marked, whole = [], 0, 0
for case, mine, question in zip(cases, per_case, questions):
    near = [mine[i] for i in np.argsort(-(vectors[[w for _, w in mine]] @ question))[:128]]
    texts = [windows[w][0] for _, w in near]; scores = np.zeros(len(near))
    for some in batches(texts, 32):
        pairs = inputs(tokenizer, [case["question"]] * len(some), [texts[i] for i in some])
        scores[some] = ranker(**pairs).logits[:, 0].float().cpu().numpy()
    shown, seen = [], set()
    for i in np.argsort(-scores)[:15]:
        s, w = near[i]; _, first, last = windows[w]; turns = case["haystack_sessions"][s][first:last + 1]
        seen |= {(s, m) for m in range(first, last + 1)}
        shown.append(f"[{len(shown) + 1}] Conversation of {case['haystack_dates'][s]}\n" + "\n".join(f"{t['role']}: {t['content']}" for t in turns))
    passages.append("\n\n".join(shown))
    evidence = {(s, m) for s, turns in enumerate(case["haystack_sessions"]) for m, t in enumerate(turns) if t.get("has_answer")}
    marked += bool(evidence); whole += bool(evidence) and evidence <= seen
json.dump(passages, open("passages.json", "w"))
print(f"{len(passages)} questions. Of {marked} with marked evidence, {whole} have all of it in their passages.")

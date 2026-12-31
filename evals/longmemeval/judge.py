"""The benchmark's own judge prompt for each answer of a run: judge.py <run>, before run.ts judge."""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__)); os.chdir(os.path.join(HERE, "../results/longmemeval"))
source = open("LongMemEval/src/evaluation/evaluate_qa.py").read()
# The file runs as a script, so only the function that writes the prompts is taken.
exec(source[source.index("def get_anscheck_prompt"):source.index("if __name__")])
cases = json.load(open("longmemeval_s_cleaned.json")); run = sys.argv[1]
prompts = {n: get_anscheck_prompt(c["question_type"], c["question"], c["answer"], a["answer"], abstention="_abs" in c["question_id"])
           for n, a in json.load(open(f"{run}.json")).items() for c in [cases[int(n)]]}
json.dump(prompts, open(f"{run}-prompts.json", "w"))

"""MEME's own judge.py, for a judge that takes no temperature."""
import os, runpy, sys
from openai.resources.chat import completions

ask = completions.Completions.create
def create(self, **k):
    if k["model"] != "openai/gpt-4o": k.pop("temperature", None)
    return ask(self, **k)
completions.Completions.create = create
code = os.environ["MEME_CODE"]; sys.path[:0] = [code + "/eval", code]
runpy.run_path(code + "/eval/judge.py", run_name="__main__")

/** Unredacted session history. Never persist entries directly. */
export interface EntrySource {
  id: string;
  at: string;
  session: string;
  harness: string;
  title?: string;
  project?: string;
  helper?: string;
  unattended?: boolean;
}

/** A future writer must check this entire text before cutting the redacted result.
 * A spread retains it, JSON does not. Uncut results need no extra field. */
export const wholeResult = Symbol("result before cutting");

export type Run = EntrySource & {
  kind: "run";
  name: string;
  input: unknown;
} & (
    | { running: true }
    | {
        running: false;
        durationMs: number;
        failed: boolean;
        result?: string;
        [wholeResult]?: string;
      }
  );

export type Entry =
  | (EntrySource & {
      kind: "typed";
      legacyIds?: string[];
      text: string;
      answering?: string;
      answeringAt?: string;
      model?: string;
    })
  | (EntrySource & { kind: "said" | "message"; text: string })
  | Run;

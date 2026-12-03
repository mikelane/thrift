# reread

When Claude reads a file it already read in the same context, and the file has not changed, the
full contents go into the context a second time. The first copy is still there. `reread` answers
that repeat `Read` with a short stub instead: Claude's own "this file is unchanged" result plus one
line saying where the contents are. The stub is a few hundred bytes where the repeat would be the
whole file, and a context that does not grow is a context that costs less on every later turn.

Success means fewer bytes of repeat file contents entering the context, measured by
`bytes_saved` summed per session in `decisions.jsonl` against the `bytes_would_save` baseline that
`off` mode logs.

> **Status:** early. The plugin runs on Claude Code 2.1.308 and newer, and the tests pass against
> 2.1.332. Live checks ran in `ask` mode on 2.1.308 in the Desktop app and on 2.1.330 and 2.1.332 in
> the terminal CLI; see [What has been verified live](#what-has-been-verified-live).

## Install

Type this at the prompt of a Claude Code terminal session:

```
/plugin install reread --marketplace mikelane/thrift
```

Answer `y` to add the marketplace, then choose a scope. To run it from a checkout instead:

```sh
claude --plugin-dir ~/dev/thrift/plugins/reread
```

## Modes

`readMode` is `off` by default. Change it in `/config`.

| Mode | What it does |
|---|---|
| `off` | Sends no stubs. Runs every `Read` as usual and logs what a stub would have saved, so you can see the saving before you turn it on. A repeat whose stub would not be smaller than the text it replaces is logged as a pass (`stub_not_smaller`), with no saving. |
| `ask` | Answers a repeat `Read` with the stub, and shows one dim line in the transcript for each stub, so you can watch it work before you switch to `act`. |
| `act` | Answers a repeat `Read` with the stub and says nothing. |

`ask` and `act` decide the same way. The difference is only the transcript line.

## How it decides

The plugin watches the `Read` calls the model makes, in the main conversation and in each subagent
or teammate separately. For each one that reads text, it remembers the file's real path (symbolic
links followed), the range read, the file's size and modified time, a SHA-256 of its bytes, and the
id of the tool call whose result is in the context.

When the same range is read again, or a range that sits inside an earlier read of the whole file,
it goes down this list and stops at the first answer:

1. **Not a candidate.** A `Read` with `pages` set, a file that cannot be statted or read, a call
   raised by another plugin, and any result that is not plain text (an image, a PDF, a notebook,
   page images), an error, or a result Claude Code already answered with its own `file_unchanged`.
   These pass through untouched and are never tracked.
2. **Nothing tracked covers it.** The first read of a file, or a range no earlier read covers, passes
   and is tracked. A read that Claude Code cut short at its token cap is tracked as that partial
   read: a repeat of the same request is still answered, but it never covers a range.
3. **The last answer to this request was a stub.** The model asked again after being told the file is
   unchanged, so it wants the contents. The read passes, is logged as an `override`, and is tracked
   afresh. A third identical request then gets a stub again.
4. **The file changed.** A different size or modified time passes. If both match, the file is read and
   hashed, and a different hash passes too. A file that cannot be read passes.
5. **The original result is gone.** The plugin looks for the tool call's result in the conversation
   (`$.session.messages()`, or `{ agentId }` for a subagent). If it is not there, is there as an
   error (a plugin above withheld or refused it), no longer begins with the text the model read (a
   plugin above answered in its place), or the conversation cannot be read, the read passes. Absence
   always means pass.
6. **The stub would not be smaller.** The stub's cost is its result as JSON, which holds the note, in
   UTF-8 bytes. The text it replaces is what the model read the first time (for a range inside a full
   read, the lower-bound sum of those lines). If the stub is not strictly smaller, as for a very short
   file or a range of a few lines, the read passes, is logged as a `stub_not_smaller` pass with the
   two sizes it compared, and reports no saving. It is not counted as a stub, so asking again is a
   plain pass, not an `override`. This is the same in all three modes.
7. **Otherwise it answers with the stub** in `ask` and `act`. In `off` it runs the tool and logs the
   saving it would have made.

The file is statted before the tool runs and again after it. If the two differ, the file changed
while it was being read and the read is not tracked. Nor is it tracked when the file, read by the
plugin after the tool ran, does not hold at the result's lines the exact content the tool returned:
a stat cannot see a rewrite that keeps the size within one modified-time tick, or a link that
pointed elsewhere while the tool ran.

### What the model sees

The result is an ordinary `Read` result of type `text`, with the note as its content:
`{ type: "text", file: { filePath, content: <note>, numLines: 1, startLine: 1, totalLines: 1 } }`.
Claude Code checks a resolved result against `Read`'s output schema, which lists `text`, `image`,
`notebook`, `pdf` and `parts`; the plugin's earlier `file_unchanged` result is not among them, and
Claude Code 2.1.335 refused it as a tool error. The plugin adds no separate context line: the note
is the result, so the model reads it once. For example:

> reread: /work/a.ts is unchanged since you read it at turn 3 (same content, 120 lines). Its
> contents are earlier in this conversation. Read it again only if you need it in full.

The turn is the number of prompts you had sent when the file was read. The line count is the lines
the repeat asked for. The "What has been verified live" runs below predate this shape: they saw
Claude Code render a `file_unchanged` result as its own text, with the note as a separate context
line. Claude Code 2.1.335 was run live with the `text` stub (`scripts/live/live.sh reread
dedupe-after-bash`): the repeat Read shows as `Read 1 file`, not as failed.

### What drops the tracked reads

| Event | What is dropped |
|---|---|
| The session ends, for any reason (`/clear`, resume, branch, exit) | Everything |
| A compaction of a loop, for any trigger including `precompute`, once it has run and was not vetoed | That loop's reads |
| `Write`, `Edit`, `MultiEdit` or `NotebookEdit`, from any loop | That path (its real path, and the path as given) in every loop |
| `Bash`, from any loop | Nothing. A file a command changed is caught by the size, modified-time and hash check on the next repeat read |

An invalidation that drops nothing writes no record, so a `Bash` command never writes one. Earlier
versions dropped every tracked read after each `Bash` call, which left almost no read to dedupe in
sessions that run commands often.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `readMode` | `off` | `off`, `ask` or `act`. Any other stored value is treated as `off`. |

## Decision log

One JSON object per line in `$THRIFT_HOME/decisions.jsonl` (default `~/.claude/thrift/decisions.jsonl`).
`THRIFT_HOME` must be an absolute path: a relative one, or one that starts with `~`, would resolve
against the session's working directory, so the plugin ignores it, writes a debug line, and uses the
default (or writes no log when `HOME` is not set either). The file is readable by its owner only,
whether the plugin created it or it already existed. A log that cannot be written goes to the debug
log and never touches the turn. Nothing from the log is written into the session.

The plugin writes one record per `Read` it evaluates (passes included, so you can compute a rate),
one per invalidation that dropped at least one read, and one `untested_engine` record per session on
a build older than 2.1.308 or not a release.

```json
{"ts":"2026-10-26T20:49:10.438Z","session_id":"abc","component":"reread","mode":"active","action":"dedupe","engine_version":"2.1.311","trigger_values":{"decision":"dedupe","reason":"exact_repeat","bytes_saved":6520,"gross_bytes":6910,"stub_bytes":390,"lines":120,"range_kind":"full","turns_since_read":3,"is_subagent":false,"path_hash":"3f2a9c1d7b0e4a58","effective_mode":"act","setting":"act"}}
```

| Field | Values |
|---|---|
| `ts` | ISO 8601 UTC |
| `session_id` | The session the decision is about. An invalidation at the end of a session carries the id of the session that ended. |
| `component` | Always `reread` |
| `mode` | `shadow` only when `action` is `none`, otherwise `active`. A plugin in `off`, or held in `off` by an unsupported build, writes `none` and `shadow`. |
| `action` | `dedupe` (answered with a stub), `pass` (let through), `override` (let through because the model asked again after a stub), `invalidate` (dropped tracked reads), `untested_engine`, or `none` (in `off`, whatever the logic decided) |
| `engine_version` | The Claude Code release (`base`), or the full version when there is no `base`, or `unknown` when it could not be read. |
| `trigger_values.decision` | What the logic decided: `dedupe`, `pass`, `override`, `invalidate`, or `untested_engine`. In `off` this is what `action` would have been. |
| `trigger_values.reason` | Why the decision came out as it did: `first_read`, `exact_repeat` (the same request again), `inside_full_read` (a range inside an earlier read of the whole file), `changed` (size, modified time or hash differ, or the file changed during the read), `different_range` (the file was read, but no earlier read covers this range), `not_text` (an image, PDF, notebook, page images or other non-text result), `pdf_pages` (a `pages` read), `error_result` (the tool refused or failed), `token_cap_truncated` (Claude Code cut the read short at its token cap, so it is tracked as partial), `not_in_context` (the original result is not in the conversation, is there as an error, no longer begins with the text the model read, or the conversation could not be read), `plugin_call` (another plugin raised the read), `override_after_stub` (the model asked again after a stub), `stub_not_smaller` (a stub would not have been smaller, in UTF-8 bytes, than the text it replaces, so the read passed), `core_dedup` (Claude Code answered with its own `file_unchanged`), `unreadable` (the file could not be statted, read or hashed, or tracking it failed), `untested_engine` (the build is older than 2.1.308, or is not a release), `compaction`, `clear` (the session ended), `edit` (a file-editing tool ran), or `bash` (a Bash command ran; only logs from before `Bash` stopped dropping reads contain it) |
| `trigger_values.bytes_saved` | `act` and `ask` only, on a `dedupe`: the net bytes the stub kept out of the context, `gross_bytes - stub_bytes`. Always positive: a stub that would not be smaller is not sent. |
| `trigger_values.bytes_would_save` | `off` only, on a `dedupe`: the same net figure, for the saving a stub would have made |
| `trigger_values.gross_bytes` | On a `dedupe` or a `stub_not_smaller` pass: the UTF-8 bytes of the text the model read the first time, line numbers included. For a range inside a full read, the bytes of those lines in the file's own text, which leaves out the line-number prefixes, so it is a lower bound. |
| `trigger_values.stub_bytes` | On a `dedupe` or a `stub_not_smaller` pass: the bytes of the stub result as JSON, note included. Claude Code's rendering of the result is not visible to a hook, so this is an estimate. |
| `trigger_values.lines` | On a `dedupe`: the lines the repeat asked for |
| `trigger_values.range_kind` | On a `dedupe`: `full` (the whole file), `range` (the same range as an earlier read) or `subrange` (a range inside an earlier read of the whole file) |
| `trigger_values.turns_since_read` | On a `dedupe`: prompts sent since the file was read |
| `trigger_values.is_subagent` | Whether the read, or the loop that was invalidated, was a subagent's or teammate's |
| `trigger_values.path_hash` | The first 16 hex digits of a SHA-256 over a random salt and the file's real path. The salt is made in memory when the plugin starts and again at each session end, and is never written down, so the same file hashes differently in different sessions and the value cannot be looked up against a list of paths. Absent where no path was resolved. |
| `trigger_values.dropped` | On an `invalidate`: how many tracked reads were dropped |
| `trigger_values.effective_mode` | The mode the plugin ran in: `off`, `ask` or `act`. It equals `setting` unless a build older than 2.1.308, or one that is not a release, held the plugin at `off`. |
| `trigger_values.setting` | The configured `readMode` |

To see whether it helped, sum `bytes_saved` per `session_id` after switching to `act`, and compare it
with the `bytes_would_save` the same kind of session logged in `off`. The `off` records also show
how often `core_dedup` fires, which tells you whether Claude Code's own dedup ever does this work
first.

## Compatibility

The plugin API is early access and changes between Claude Code releases, so an update can break a
plugin without any error. The plugin runs on Claude Code 2.1.308 and newer, the oldest release it
was verified live on. On the first `Read` of a session it reads `$.session.version()`. If the `base`
is missing, is not exactly `MAJOR.MINOR.PATCH` (a development build such as `2.1.332-dev`), or names
a release older than 2.1.308, it runs as `off` for the rest of the plugin's life and writes one
`untested_engine` record. It says nothing in the session. The record keeps the name
`untested_engine` so earlier logs stay comparable.

A newer release runs in the mode you set. There is no version cap, because the per-read checks
already fall back to an unchanged read when what `Read` returns no longer fits a stub: the earlier
result must still be in context and begin with the text the model read (`not_in_context`), the
result must be text and not an error (`not_text`, `error_result`), the stub must be smaller
(`stub_not_smaller`), and Claude Code's own `file_unchanged` is left alone (`core_dedup`). CI's
`latest` channel runs the tests against the newest release on pull requests into `main`, on pushes
to `main`, and every Monday. It never blocks a change, and only the Monday run opens an issue when
the tests fail. Every record carries `engine_version`, so a change in behavior shows up as a split
between versions.

State lives in memory. If the engine starts the plugin again mid-session (a change in `/config` did
on 2.1.299), the tracked reads are lost and the plugin starts again from empty. That is safe: it only
means fewer stubs until the files are read once more.

## Known limits

- **Rewind has no event.** After a rewind the conversation no longer holds some tool results the
  plugin still tracks. The only cover is step 5 above, which asks the conversation whether the
  original result is still there. Whether `$.session.messages()` reflects the live context after a
  rewind is something to verify live, not something this plugin assumes.
- **Installing a precomputed summary.** A `precompute` compaction installs nothing when it runs, and
  whether installing its summary later raises another `session.compact` is unverified. The plugin
  drops a loop's reads on every trigger, `precompute` included, which over-invalidates and costs a
  few stubs, never a wrong one.
- **Claude Code's own dedup.** Core has a `file_unchanged` path of its own. It did not fire in a live
  session on 2.1.311 (three reads of one file returned the full contents each time), nor in the
  2.1.308 Desktop check, so it is gated or conditional. When it does fire, the plugin logs `core_dedup`, counts no saving, and tracks
  nothing.
- **Subrange bytes are a lower bound.** A range inside an earlier whole-file read is costed from the
  file's own lines, without the line-number prefixes the model saw.
- **Subrange bytes can be overstated for a truncated line.** The lower bound above does not hold
  when Claude Code's `Read` truncates a line longer than its per-line limit: the subrange is costed
  from the file's full line, so its bytes, and `bytes_saved`, are overstated for that range. The
  limit was not reached live (a 5000-character line was shown in full; see "Not verified live").
- **The stub size is an estimate.** The comparison behind `stub_not_smaller` counts the stub as its
  result as JSON, note included, because a hook cannot see how Claude Code renders the
  result. For a subrange the replaced text is the lower-bound sum, which leaves out the line-number
  prefixes, so a borderline subrange may pass when a stub would just have won.
- **Read before Edit after a stub.** Claude Code refuses an `Edit` of a file the model has not read.
  Whether a stub counts as having read it is Claude Code's own check, which does not run under
  `claude plugin test`, so the tests cannot cover it. With the `text` stub, an `Edit` right after a
  stub was accepted and applied to the real file on Claude Code 2.1.335, and so was one after a stub
  and a further `Read` (`scripts/live/live.sh reread edit-after-stub`). In the 2.1.308 Desktop check,
  made with the earlier `file_unchanged` stub, an `Edit` right after a stub was accepted, and so was
  one after a stub and an override.
- **Files that change without a tool the plugin watches.** `Write`, `Edit`, `MultiEdit` and
  `NotebookEdit` drop the tracked reads. A file changed by anything else (a `Bash` command, an MCP
  tool, an editor, another process) is caught only by the size and modified-time check and the
  hash, which run on every candidate repeat. A file a `Bash` command changed and then restored to
  identical bytes is still stubbed, because its content is what the model already has.
- **Files over 4 MiB.** A file `$.fs.read` cannot return is not tracked (`unreadable`).
- **`MultiEdit`.** The 2.1.311 declarations list no `MultiEdit` tool. The plugin still matches it by
  name, which does nothing on that build.

## What has been verified live

The testing-kit tests cover every decision, every reason, both loops, every invalidation and the
log. Two live checks ran on top of them: the terminal CLI on 2.1.332 (the newest one checked) and on 2.1.330 (both below), and
before them the Code tab of the Claude Desktop app, with `engine_version` 2.1.308 in every record. The plugin was loaded from branch head `d91c138`, with
`readMode` set to `ask`. The main probe file had 80 lines (`Read` showed 81, the last one empty).
Every step ran in one user turn, and every record had `mode: active` and `effective_mode: ask`.

| Step | Outcome |
|---|---|
| A. Read the whole file | Full, `pass`, `first_read` |
| B. Read it again | Stub: `dedupe`, `exact_repeat`, `gross_bytes` 865, `stub_bytes` 271, `bytes_saved` 594 |
| C. Read it a third time | Full: `override`, `override_after_stub` |
| D. Read `offset` 10, `limit` 20 | Full: `pass`, `stub_not_smaller` (160 bytes of lines against a 271-byte stub) |
| E. `Edit` line 40 | Accepted, no "file not read" error. `invalidate`, `edit`, 2 dropped |
| F. Read the whole file | Full, with the edit: `pass`, `first_read` |
| G. Read it again, then `Edit` | Stub (868/271/597), then the edit was accepted. `invalidate`, `edit`, 1 dropped |
| H. A subagent reads the file twice | Full, then a stub (875/271/604). Both records carry `is_subagent: true` |
| I. `Bash` (`true`), then a read | Full: `pass`, `first_read`, then `invalidate`, `bash`, 2 dropped (see the note) |
| J1. Read with `limit` 0 | Full: `pass`, `first_read` (see the note) |
| J2. Read with `limit` 0 again | Stub (875/271/604), `range_kind: full` |
| K. A 30-line CRLF file, read twice | Full (31 lines), then a stub (465/269/196) |
| L. A 30-line file with a BOM, read twice | Full (31 lines, BOM not shown), then a stub (435/267/168) |
| M. A 20-line file whose line 5 is 5000 `x`, read twice | Full (21 lines, line 5 not truncated), then a stub (5294/277/5017) |

This table is from a run before `Bash` stopped dropping reads. Step I, and the `invalidate` records
with reason `bash` below, describe that earlier behavior, not the current one.

Stub byte counts are `gross_bytes`/`stub_bytes`/`bytes_saved`. A `Bash` call that created the K, L
and M files logged `invalidate`, `bash`, 1 dropped.

What the model read for a stub, verbatim, in the main context and the subagent alike. Claude Code
rendered the `file_unchanged` result as:

> Wasted call — file unchanged since your last Read. Refer to that earlier tool_result instead.

and the plugin's context line beside it was:

> reread: &lt;path&gt; is unchanged since you read it at turn 1 (same content, 81 lines). Its contents
> are earlier in this conversation. Read it again only if you need it in full.

The line has the same shape for every file. Only the line count changes (31 for the CRLF and BOM
files, 21 for the long-line file).

The same run also showed:

- The content-match check tracks LF, CRLF, BOM and 5000-character-line files. All four were stubbed
  on the repeat read, and none fell back to a pass.
- `lines` in the record and the context line counts the trailing empty line (81 for an 80-line
  file), the same as the `Read` tool's own numbering.
- An `Edit` after a stubbed read is accepted. Claude Code still treats the file as read.
- `Edit` invalidation works, and so did `Bash` invalidation at the time. `dropped` counts the entries
  cleared.
- Subagent reads are tracked and stubbed apart from the parent's, with the same stub text.
- All 17 path-specific records carry `path_hash`. The 4 `invalidate` records carry `dropped` and no
  `path_hash`. No record contains a raw path or file contents.
- `bytes_saved` is `gross_bytes` minus `stub_bytes` in every `dedupe` record.

Note on I and J1: the `Bash` call and the read in step I were sent in one message, as parallel tool
calls. The read was logged and tracked first, and the `Bash` hook's `invalidate` landed in the same
second and dropped it (2 entries: the main context's and the subagent's). That is why J1 came back
full as a `first_read` and not as a full-range repeat. Dropping a read that raced a `Bash` call was
the fail-safe result then. Now nothing is dropped, and the hash check at the next read decides.

An earlier live check, at `cba0844`, also passed steps A to J, before the content-match fix.

### Terminal CLI, Claude Code 2.1.332

The same scenario, `scripts/live/live.sh reread ask-mode-core-steps`, ran on 2.1.332 with the plugin
loaded from `plugins/reread` at head `4765874` and `readMode` set to `ask`. It passed (11 checks).
Every record has `engine_version` 2.1.332, `mode` active and `effective_mode` ask. The file has 80
lines (`Read` shows 81). The steps and byte counts are the ones of the 2.1.330 run below:

| Step | Outcome |
|---|---|
| A. Read the whole file | Full: `pass`, `first_read` |
| B. Read it again | Stub: `dedupe`, `exact_repeat`, `gross_bytes` 5265, `stub_bytes` 367, `bytes_saved` 4898 |
| C. Read it a third time | Full: `override`, `override_after_stub` |
| E. `Edit` line 40 | Applied, no "has not been read" refusal. `invalidate`, `edit`, 1 dropped |
| K. A 30-line CRLF file, read twice | Full, then a stub (1935/365/1570), `lines` 31 |
| L. A 30-line file with a BOM, read twice | Full, then a stub (1905/363/1542), `lines` 31 |

Before the constant moved, the same scenario on 2.1.332 (head `463a473`) failed 9 of 11 checks: the
plugin wrote one `untested_engine` record and then only `mode` shadow, `action` none records with
`effective_mode` off, so no stub was sent.

The `ask` line was drawn once with the plugin's name, as on 2.1.330. Steps D, F to J and M, `off` and
`act`, and a subagent were not run.

### Terminal CLI, Claude Code 2.1.330

`scripts/live/live.sh reread ask-mode-core-steps` drives one real terminal session in tmux, with
the plugin loaded from `plugins/reread` at head `7235c63` and `readMode` set to `ask`. Each step is
its own prompt (so each is its own turn), and the scenario judges the decision records the step
wrote. It passed (11 checks). Every record has `engine_version` 2.1.330, `mode` active and
`effective_mode` ask. The file has 80 lines (`Read` shows 81).

| Step | Outcome |
|---|---|
| A. Read the whole file | Full: `pass`, `first_read` |
| B. Read it again | Stub: `dedupe`, `exact_repeat`, `gross_bytes` 5265, `stub_bytes` 367, `bytes_saved` 4898 (`gross_bytes - stub_bytes`) |
| C. Read it a third time | Full: `override`, `override_after_stub` |
| E. `Edit` line 40 | Applied, no "has not been read" refusal. `invalidate`, `edit`, 1 dropped |
| K. A 30-line CRLF file, read twice | Full, then a stub (1935/365/1570), `lines` 31 |
| L. A 30-line file with a BOM, read twice | Full, then a stub (1905/363/1542), `lines` 31 |

The same run also showed:

- Claude Code's own dedup did not answer any of the repeat reads on 2.1.330 (no `core_dedup`
  record), so the plugin's stub was what the model got.
- The `ask`-mode transcript line was drawn as `reread: reread: <path> is unchanged, so the repeat
  Read got a stub instead of its contents (1542 bytes saved)`. The engine adds the plugin's name to
  the text the plugin logs, so the plugin now logs `<path> is unchanged, ...` without its own
  prefix and the name appears once. The `Read` line above it reads `Read 1 file ·
  1 failed`, which is how Claude Code renders the `file_unchanged` result.

Before the constant moved, the same scenario on 2.1.330 failed: the plugin wrote one
`untested_engine` record and then only `mode` shadow, `action` none records with `effective_mode`
off, so no stub was sent and none of the steps saw its decision.

Not run in this check: steps D, F to J and M, `off` and `act`, and a subagent.

### Not verified live

- `off` and `act` modes in a live session (only `ask` ran).
- Steps D, F to J and M on the terminal CLI (they ran on Desktop, 2.1.308).
- Compaction, `/clear` and resume invalidation, and `turns_since_read` above 0 (every step ran in
  one user turn, so every stub says "turn 1").
- Rewind, and whether `$.session.messages()` reflects it.
- `precompute` install.
- A file changed on disk by something other than `Edit` in the session.
- The `Bash` cases now that it drops nothing: an unchanged file stubbed after `Bash`, and a file a
  `Bash` command edited passed as `changed`.
- The content-mismatch path. No step produced a read that was not tracked, so the fail-safe pass for
  mismatched content was not seen live.
- A line longer than the `Read` tool's own per-line truncation limit (the 5000-character line was
  shown in full).

## Development

```sh
claude --plugin-dir ~/dev/thrift/plugins/reread   # edits apply after /reload-plugins
claude plugin validate plugins/reread             # what the engine would load or refuse
scripts/check.sh reread                           # validate, tsc, the checks, and the tests
```

The README's `trigger_values.reason` row is checked against `DECISION_REASONS` by
`checks/reasons-match-readme.ts`, which `scripts/check.sh` runs, so a reason added to the code and
missing here fails the check.

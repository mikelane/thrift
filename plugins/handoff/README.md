# handoff

Every model call re-reads the whole session, mostly as cache reads, and accuracy drops as the
context grows. `handoff` watches the context size. Past a size you set, at a good stopping point,
it has Claude write a short handoff over the warm cache, runs `/clear`, and seeds the fresh session
with that handoff. The old session stays resumable. You never lose a prompt, a draft, or the old
session.

Success means fewer cache-read tokens per turn in long sessions, measured against the shadow
baseline that `off` mode logs.

> **Status:** early. The tests pass against Claude Code 2.1.330. Parts of the handoff have been
> watched in live terminals (a hand run on 2.1.299, tmux harness runs on 2.1.299 through 2.1.302,
> the latest on 2026-10-17 after the `register.tsx` split); the rest has not. See
> [What has been verified live](#what-has-been-verified-live) and
> [What has not been verified](#what-has-not-been-verified).

## Install

Type this at the prompt of a Claude Code terminal session:

```
/plugin install handoff --marketplace mikelane/thrift
```

Answer `y` to add the marketplace, then choose a scope. To run it from a checkout instead:

```sh
claude --plugin-dir ~/dev/thrift/plugins/handoff
```

## Modes

`handoffMode` is `off` by default. Change it in `/config`.

| Mode | What it does |
|---|---|
| `off` | Acts on nothing. Logs a shadow record for every evaluation, so you can see what `ask` or `act` would have done. |
| `ask` | Shows a band above the prompt with buttons. Nothing happens until you press one. |
| `act` | Hands off or compacts on its own. |

`/handoff` hands off at any time, in every mode, including `off`.

## How it works

1. **It measures the context.** After each step of the main loop it takes the step's input, cache
   creation, and cache read tokens. A step that included advisor calls reports the main model's
   calls summed, so the total is divided by `1 + the advisor calls`, and the smaller of that and
   the session's reported size is the context size. Subagent steps are ignored.
2. **It finds a stopping point.** At the end of each answered turn, and when a prompt arrives, it
   asks whether this is a quiet moment to move on. See the signal table.
3. **It responds by mode.** Over the threshold, a quiet moment is a strong signal and anything else
   is a weak one.
4. **It hands off.** The steps, in order:
   1. Replace the band's content with a status line, "Writing a handoff note — this takes a few
      seconds…", with no buttons and no hotkeys, and show the same text as a toast. With
      `compactBeforeClear` on, the line stays up for the whole compaction, which took about 30 seconds
      on 2.1.299, so "a few seconds" understates it there. The status line shows
      whatever started the handoff: a band press, act mode, `/handoff`, or a held prompt handed off
      first. Presses and hotkeys do nothing while it is up.
      It comes down when the clear runs, when the handoff is abandoned, or when a step throws. If you
      type `/clear` before it goes up, it goes up in the fresh session and comes down just before
      the note is delivered there.
      While a turn is running (step 3) it reads "Handoff note written. The handoff continues when the
      current turn ends. Your prompts stay held.", and that text is a toast too.
   2. Fork the session with a fixed prompt. The fork reads the warm cache. It asks for the task and
      its goal, what is done (commits, branches, PRs, files, with paths), decisions and why, open
      threads, the next concrete step, and facts the next session would otherwise rediscover, in
      at most 400 words of plain Markdown.
   3. If a turn is running (one a peer or a finished background task started, or one that was queued
      before the handoff), wait for it to end, however long that takes. The wait has no limit. When
      the wait begins, the status line changes to the waiting text and a toast shows it once, unless
      the person has already cleared, in which case nothing shows. Person
      prompts stay held meanwhile, and presses and hotkeys still do nothing. The wait is written to
      the debug log when it begins and when it ends. The waiting text says "continues", not "clears",
      because the handoff can still stop after the wait (step 5).
      Only a main-thread turn counts as running, so a subagent's turn never holds the handoff. A
      subagent turn that starts after the note, or is still running when the note begins, does add
      the "A turn ran in the previous session" line in step 6.
   4. If `compactBeforeClear` is on, compact the old session now, after the wait, so the compaction
      never lands inside a turn. A failed or vetoed compaction is logged and the handoff goes on. A
      successful one writes no record of its own. The record that ends the handoff carries
      `compacted_before_clear` instead, so a handoff that stops later still shows the session was
      compacted. If a turn started during the compaction, go back to step 3.
   5. Check for background work again, because a turn may have started some while the handoff
      waited.
      - Work is running and the handoff did not come from a typed `/handoff`: stop. Nothing is
        cleared. A toast and a transcript line say the work's results would reach a fresh session without
        this conversation, whether the session was compacted, and that typing `/handoff` hands off anyway. Held prompts go back as they do on any failure, and a
        `none` record with reason `background_busy` is written.
      - Work is running and the handoff came from a typed `/handoff`: go on, as it does when it
        starts while work is busy.
      - A turn started during this check: go back to step 3.
      - Otherwise queue `/clear` after the last check for a running turn. `$.command.run`
        only queues the command, so the clear does not run in the same tick. A prompt the engine queued earlier (a peer's message, a task
        notification) runs first, in the old session, so a turn can still start before the clear
        takes effect. Such a turn is a late turn: it adds the "A turn ran in the previous session"
        line in step 6 and sets `late_turn` on the `cleared` record. The plugin reports a late turn; it
        does not prevent one. A person's `/clear` queued ahead of the plugin's counts too: the plugin
        sees it through its own `command.run` hook. On 2.1.302 the engine does not run that hook for the
        plugin's own clear (it logs a re-entry skip), so the hook sees only other clears. The hook
        still ignores a clear whose origin is `{ kind: 'plugin', name: 'handoff' }`, as a safeguard in
        case an engine release stops skipping it. The session end that
        clear causes is not taken for the plugin's, nor is the end of one that was still running when
        the plugin issued its clear, and a turn in the session either clear made is a late turn. The
        plugin's clear then wipes that session, and the record says `handoff`. A `/clear` that another
        hook answers in its place ends no session and is not counted. `command.run` takes no
        priority, and the declarations give no read of the prompt queue. A `session.receive` hook can
        take a delivery before it is queued (a peer's message, or a relay's event or trigger under
        origin `task-notification`) by returning `{ consumed }`, so one that arrives during the
        handoff could be held and sent after the clear. The plugin does not do that yet.
   6. Append the handoff as a message for the model, prefixed "Handoff from the previous session
      (&lt;id&gt;), written by Claude just before a /clear". If a turn ran in the old session after the
      note began to be written, the message ends with one more line saying so ("A turn ran in the previous session
      while or after this note was written, so the note may not cover it. To see that turn:
      `claude --resume <id>`"); the note itself is not rewritten.
   7. Say what happened to the note, in a transcript line and a toast with the same text. If it was
      appended, or the append was refused and it was submitted as a prompt: "Handed off. This session
      starts from a note summarizing the previous one. To reopen the full previous conversation:
      `claude --resume <id>`". If both were refused and it was put in the prompt box instead, the
      note is not sent until you press Enter: "Handed off. The note summarizing the previous session
      is in your prompt box. Press Enter to send it. To reopen the full previous conversation:
      `claude --resume <id>`". If nothing could carry it: "The handoff note could not be added to
      this session. To reopen the full previous conversation: `claude --resume <id>`". Claude Code puts
      the plugin's name in front of its toasts and transcript lines, so the plugin's own strings
      carry no `handoff:` prefix.
   8. Deliver any held prompts in the fresh session. If the note was not appended, it is submitted
      as a prompt. A scheduled handoff's note rides with the held scheduled prompts, and both go under
      the plugin's name. An attended handoff's note goes alone, and the held prompts follow it. Every
      held group that did not ride with the note is sent on its own: submitted first, then put in the
      prompt box if it was typed at this terminal, then written to the transcript. The
      `cleared` record's `held_other_delivery` field says how those groups went. This holds whether
      the handoff was started by handing it off first or by running `/handoff` while the prompt was
      held.
      A held prompt from a person (this terminal, the bridge, or the SDK) is submitted as their own
      words, so the model reads it bare, with no "The handoff plugin sent a message" in front. That
      goes for every way the plugin sends one again: after the clear, a prompt that arrived while the
      delivery ran, Hand off and send it, Send here, and the restore after an abandoned handoff. The
      plugin's own note keeps the plugin's name in front. A prompt the person did not type, such as
      a scheduled task's, is submitted under the plugin's name too. Its text starts with a line
      saying where it came from, so the model does not take it for the plugin's own instruction:
      "A scheduled task the person set up fired while the handoff was under way. The handoff plugin
      is passing its prompt on. The prompt:". Only a scheduled task's prompt gets this line. A
      peer's message is never held during a handoff, so it needs none. The prompt is not sent as the
      person's own words, because that would give the scheduler the person's authority. When a
      scheduled handoff's note rides with the scheduled prompts, only the scheduled part has the
      line; the note stays as it was. A prompt put in the
      prompt box or written to the transcript gets no line: it is not submitted, and the person
      reads it there. Hooks and the transcript still show the plugin as the sender of all of them.
      A person's prompt follows the note, so it is not submitted when the note did not enter the
      fresh session as a message (it was left in the prompt box or written to the transcript), for
      an attended and a scheduled handoff alike. It is held back after the note instead: in the prompt
      box if it was typed at this terminal, otherwise in the transcript. That includes a prompt that
      arrives while the delivery runs. Scheduled prompts are still submitted.
      A prompt that arrives while this step runs is held too. It is delivered after everything above,
      one prompt at a time in the order it arrived, the same way: submitted, then put in the prompt box
      if it was typed at this terminal, then written to the transcript. A prompt from the bridge, the SDK,
      or a scheduled trigger is never put in the box: its sender is not at the terminal, and filling the
      box could displace the draft of the person who is. It never enters ahead of the note or the held
      prompts, but one of them left in the prompt box waits for Enter, so a later prompt can run first.
      Claude Code leaves the text of a prompt it dropped in the prompt box, so the plugin takes that
      text back out of the box for every prompt typed at this terminal:
      - As each prompt is held, including one that arrives while the held prompts are being
        delivered. Otherwise the next prompt is typed after the leftover text: `one` then `two`
        would be held as `one` and `onetwo`. The clear is skipped for a prompt the handoff has
        already taken to deliver or put back, since a restore may have put its text back in the box.
        The clear can run before Claude Code has put the text back, so the plugin also remembers the
        text it left until a clear finds and removes it. If the next prompt arrives as that text
        followed by the new one (`five`, then `fivesix`), only the part after it is held (`six`).
        A prompt that merely starts like the earlier one is kept whole once a clear has removed the
        leftover, or once the plugin has put a held prompt back in the box for the person to send.
        One case is stripped wrongly: the clear never found the leftover, the person cleared the box
        by hand, and the next prompt really does start with the same text. `yes` is held, the box is
        cleared by hand, then `yes please` is typed, and it is held as ` please`, space first. The
        plugin cannot tell that from a joined prompt. `leftover_strips` in the record that ends the
        handoff counts every strip, so a handoff where this may have happened shows a value above 0.
      - Before a handoff started by a prompt in `act` runs, since the handoff sends that prompt itself.
        This clear can also run before Claude Code has put the text back, so the prompt is remembered
        and stripped from the front of the next one the same way, and counted in `leftover_strips`.
      - After a held prompt has been submitted in the fresh session, so Enter does not send it a
        second time. A group put back by an abandoned handoff and submitted rather than boxed is
        cleaned up the same way.

      Only the lines that match the prompt are removed: for a group, its last prompt typed at this
      terminal, even when a bridge or SDK prompt joined it. Any other text in the box is kept. A draft
      line that is word for word the same as the prompt just sent is removed too.

Every step that runs a command, a compaction, or a prompt submission is scheduled through the
clock, because Claude Code refuses them inside a hook that the turn is waiting on.

### Signals

The signal is `none` under the threshold. At or over it:

| Signal | When |
|---|---|
| strong | A finished task, or a prompt that names new work, and no background work is running |
| weak | Anything else over the threshold, including a stopping point while background work is running |

A **finished task** is a main-session `Bash` call in this turn that succeeded with `git commit`,
`git push`, `gh pr create`, or `gh pr merge`.

- `git -C <dir>` and leading `VAR=value` assignments are accepted.
- `--dry-run` is rejected. `-n` is rejected for `push` only, because `commit -n` still commits.
- The command is split at unquoted `;`, `|`, `&`, `&&`, `||`, and newlines. Text in quotes, a `#`
  comment, or a heredoc body is not a command, and a `<<EOF` inside quotes or a comment opens no
  heredoc.
- A command that was moved to the background has not finished, so it does not count.

A **prompt that names new work** is a prompt typed by a person whose tickets and PRs are all new:
earlier prompts named work, and this prompt names only references that none of them named.

| Reference | Counts as | Rule |
|---|---|---|
| `ENG-12` | A ticket | Only under a prefix the current git branch names (`alice/eng-42-fix` names `ENG`) or that a Linear (`/issue/`) or Jira (`/browse/`) URL in any prompt named. So `UTF-8` then `UTF-16` is never new work. |
| `PR #12`, `pr 12`, `issue #12`, `pull request 12` | A PR or issue | Case-insensitive. |
| `.../pull/12`, `.../issues/12` | A PR or issue | Any URL. |
| `#12` | Nothing | A bare number does not count. |

Outside a git repo only URLs name prefixes. The branch is read with a five-second timeout, and
only when the prompt holds a ticket-shaped token.

**Background work** is a subagent with status `pending`, `running`, or `waiting`, or a background
`Bash` or `Monitor` task that has not reported back. A `<task-notification>` prompt that carries the
task id marks it done, and so does a `TaskStop` or `KillShell` call that was not denied. Task ids
are validated against `^[A-Za-z0-9_-]+$`. If the agent list cannot be read, the plugin assumes background work is running.
Background work survives a clear and reports in the fresh session (seen with background `Bash` on
2.1.299; subagents were not tested). Its results would reach a session that has only the note, not the
conversation that started the work, so background work turns a strong signal into a weak one.

### What each mode does

| Signal | `off` | `ask` | `act` |
|---|---|---|---|
| Strong, finished task | Log only | Band: Hand off and clear, Not now | Hand off |
| Strong, prompt names new work | Log only | Hold the prompt and refill the box (only a prompt typed in this terminal; one from the bridge or an SDK client runs at once, and the turn it starts can still raise the band). Band: Hand off and send it, Send here. Enter again sends it here. | Drop the prompt, hand off, resend it in the fresh session |
| Weak, background work running | Log only | Band: Compact, Not now. No handoff button. | Compact |
| Weak, otherwise | Log only | Band: Compact, Hand off and clear, Not now | Compact |

A weak signal is acted on at the end of a turn. A prompt that names new work while the signal is
weak only logs.

Special cases:

- **Unattended prompts.** A prompt from a scheduled task, routine, or `/loop` acts on a strong
  signal in every mode except `off`, and ignores a weak signal. That covers the prompt itself and
  the end of the turn it started.
  A scheduled prompt a handoff held and sends again, in the fresh session or back in this one, is
  still treated this way: `prompt.submit` takes no origin, so the plugin marks the turn itself.
  It is also submitted under the plugin's name, not as a person's words, because nobody typed it.
- **Non-interactive runs.** Under `claude -p` or the SDK the plugin only logs. The process can exit
  before a handoff ends, and a held prompt would be lost.
- **Prompts never held.** A prompt that carries context or attachments (only its text can be
  resent), a prompt typed while a turn is running, a prompt from a plugin or another session (only
  the person origins `composer`, `bridge`, `sdk`, and `scheduled-trigger` count), and any prompt
  that arrives while a compaction is pending.
- **Turns started by something other than a person.** A peer prompt or a finished background
  task is not held, and a finished task is still marked done. This is deliberate and holds through
  the delivery too: they do not come from the person, so they have no place in the order of the
  person's prompts. A peer prompt or task notification can therefore run ahead of the held
  prompts. If it starts a turn while the handoff is pending, the handoff waits for that turn to end before it clears (step 3).
- **Prompts sent during a handoff.** A person prompt that arrives while the note is written, while
  the handoff waits for a turn, or while the session is compacted before the clear is held, so
  `/clear` never runs inside its turn.
  - Held: after the clear it is sent in the fresh session, after the note.
  - Held through the delivery: a prompt that arrives in the fresh session before the note and the
    held prompts have been delivered is held as well. It is sent after them, in arrival order, each on its own
    (not joined to the earlier prompts), and follows the same rule if its delivery fails. The drop
    says it is held.
  - Grouped by sender: prompts from the same kind of sender (a person, or a scheduled trigger) are
    joined with a blank line, in the order they arrived, and sent as one. Each kind follows its own
    rule if delivery fails. When the note has to be sent as a prompt, a scheduled handoff's note
    carries the scheduled prompts, and the person's prompts follow it as a separate prompt.
  - Repeats of the carried prompt: a prompt is dropped as a duplicate only when its text matches the
    prompt the handoff is already carrying (say, "Hand off and send it" sent again). The drop says
    the repeat was not added. Every other prompt is kept, so two identical prompts sent on purpose
    are both sent.
  - On failure: if the handoff fails, a prompt typed at this terminal goes back in the box and any
    other is submitted here, whichever kind of sender started the handoff. Prompts are held while
    this happens, as they are during the delivery: one that arrives meanwhile is put back after
    them, one at a time in the order it arrived, the same way. It never enters ahead of them, but one
    of them left in the prompt box waits for Enter, so a later prompt can run first.
  - Refused: a prompt with attachments or context can't be held, because it can't be sent again. It
    is dropped with a short toast and is not sent in the fresh session. A prompt typed at this
    terminal is put back in the prompt box, or shown in the transcript if the box can't take it. A
    prompt from the bridge, the SDK, or a scheduled trigger is shown in the transcript only: its
    sender is not at the terminal, and the engine offers no way to answer them except the drop
    reason, so the box is left to the person typing in it. After the handoff, send it again and add
    the attachments or context again.
- **The session ends before the handoff clears.** This covers the note being written, the wait for a
  turn, and the compaction. The handoff's own `/clear` ends the session too, and that is not counted.
  - You typed `/clear`: the handoff runs no second clear. The note (with the turn-after-note line, if
    it applies) and the held prompts go into the fresh session you made, as they would after the
    handoff's own clear, and the record is `cleared`.
  - Any other end (`/resume` and so on): the handoff stops. Nothing is cleared and no note is added.
    A toast and a transcript line say the handoff stopped because the session ended and no note was
    carried over, held prompts go back as they do on any failure, and a `none` record with reason
    `session_ended` is written.
- **One at a time.** A handoff or compaction is claimed when it is scheduled, not when it starts. A
  turn that ends while one is pending is not evaluated, and a second Compact press is ignored.

### The band

The band draws above the prompt from a typed atom. It states the context in thousands, says that
accuracy drops as context grows, and varies its wording for a held prompt, a finished task,
background work, or plain size. In `ask` mode a dim hint line says how to answer and that `handoffMode` `act` does this
without asking. It yields to a survey. A band that cannot be taken down does not stop later turns
from being evaluated.

- The band is shaded and its buttons are drawn plain, like the built-in "Heads up" survey:
  `c: Compact`, `h: Hand off and clear`, `0: Not now`. Hand off is `h`, Compact is `c`, Send here is
  `s`, and Not now is `0`. A held-prompt band has `h: Hand off and send it` and `s: Send here`, and no
  `0`.
- Only Not now is a digit. A bare digit typed into an empty prompt presses a band button, so a digit
  on an action would start a handoff when you type `1` to answer one of Claude's numbered
  questions. Typing `0` into an empty prompt dismisses. The letters work once the band has the
  keyboard: press ctrl+x Tab, or click a button (fullscreen). The held-prompt band never takes `0`,
  because the box holds the prompt.
- The recommended button is the first one on every band. It has `autoFocus` and
  `variant="primary"`, so ctrl+x Tab then Enter runs it. A plain terminal button draws the same with
  or without `variant`, so the recommendation shows as the button focus lands on and as the action
  the hint line names, not as a highlight. A desktop surface draws it as the primary button.
- The dim hint line is per band and says ctrl+x Tab is required, for example "ctrl+x Tab, then Enter
  to compact or h to hand off. 0 to dismiss." In `ask` mode it ends by saying `handoffMode` `act`
  does this without asking.
- The band stays up while a turn runs. A press that hands off, sends or compacts, made during a
  turn, is held: a toast says so, the band stays up, and the choice runs once when that turn ends
  (however it ends), so a `/clear` or compaction never lands mid-turn. Not now has no such hazard
  and runs at once. The first held press wins; further presses before it runs are ignored. The held
  press runs in place of the end-of-turn evaluation, so a new offer never replaces a choice you made.
  If a handoff or compaction is already pending when it would run (for example `/handoff` ran
  mid-turn), a toast says so and the press is dropped. Ending the session drops a held press.
- The first press wins in the same instant: a second press, Not now included, is dropped until the
  first settles. A held press for a prompt that is no longer held says so and takes the band down.
- Background work is checked again when a press runs. If work started since the band was drawn and
  the press would clear (Hand off and clear, Hand off and send it), nothing is cleared: a toast says
  the work's results would reach a fresh session without this conversation and that typing `/handoff` hands off anyway, the band is redrawn in its busy shape (Compact and Not now, or
  Send here alone for a held prompt), and a `none` record with reason `background_busy` is written. The record's signal is `weak`, which is what
  a busy session classifies as. A band that was taken down or replaced since the press is not redrawn.
  A turn that ends interrupted or in error likewise refreshes a standing band's busy state.
- The decision record of a press is the one the button always writes (`point` `button`), written when
  it runs, with `is_background_busy` and `cache_read_tokens` read at that moment.
- The band comes down when you press a button that runs, when the turn-end evaluation offers
  nothing, or when you press Enter again on a held prompt. A task notification or your next
  prompt no longer takes it down.
- A band still up when the plugin starts again comes down when `session.start` fires. A setting
  changed in `/config` fires `session.start` (seen twice live on 2.1.299). `/reload-plugins` does not
  (see Compatibility below).
- Pressing Send here or Hand off and send it takes the held prompt out of the box and leaves any
  draft typed beside it.

### Backoff

After Not now, after each compaction, and after a failed or vetoed compaction, the plugin does not
show the weak band or compact again until the context grows another 50,000 tokens. The growth is
measured from the first context the plugin measures after a successful compaction. It is not
measured from the compaction's `tokensAfter`, which has come in well below the next turn's real
context. The engine does not document what `tokensAfter` counts. It may leave out what Claude Code
re-attaches after a compaction. Until that first measurement exists, the plugin holds with
`tokensAfter`, or with the size before the compaction when it reported no size. After a failed or
vetoed compaction, the growth is measured from the size before it. A strong signal is not held back.

If `handoffContextTokens` is at or below the context a compaction leaves behind, the backoff is what
stops a compaction on every turn: the plugin compacts every 50,000 tokens past that floor. See
[Choosing `handoffContextTokens`](#choosing-handoffcontexttokens).

### When something fails

- **The fork returns no answer, or anything throws before the clear.** Nothing is cleared. A toast
  and a transcript line say no handoff was written and the session is unchanged. When Claude has
  not finished a reply in the session yet (a new session before its first turn ends, right after a
  `/clear`, or a resume that starts the conversation afresh), they say there is nothing to hand off
  yet and to type `/handoff` again once Claude has replied. A held prompt goes back in the box
  when someone is at the prompt. When nobody is, or the box will not take it, the prompt is
  submitted in the unchanged session.
- **`/clear` throws after the fork succeeded.** The session is unchanged, or compacted but not
  cleared when `compactBeforeClear` is on and the compaction worked. A toast and a transcript
  line say which and that typing `/handoff` tries again. The prompt is handled the same way. A
  scheduled prompt still runs.
- **The append is refused after the clear.** The handoff exists nowhere else, so it is submitted as
  a prompt, joined to any held scheduled prompt of a scheduled handoff. Held prompts from a person
  follow it as separate prompts, so the model reads them as the person's own words. If that submit
  is refused too, the note goes in the prompt box, or in the transcript when the handoff did not
  start at this terminal. The person's prompts are held back after it rather than run in a session
  that has no note.
- **The prompt cannot be sent after the clear, or Send here cannot send it.** When someone is at
  the prompt, it goes back in the box, after the handoff note when the note is in the box too. A box that
  already holds it as a whole line is left alone.
- **Prompt text in the engine's debug log.** A prompt or note kept in the transcript, and a refused
  remote prompt, are written with `$.ui.log`. The engine also copies every `$.ui.log` line, up to
  10000 characters, into Claude Code's own local debug log. The decision log never gets this text.
  This is accepted: the debug log stays on your machine, and the text already shows in the
  transcript.
- **A prompt can be neither sent nor put in the prompt box.** It is written to the transcript (not
  the decision log), so it can be copied back. A scheduled prompt stays joined to a scheduled
  handoff's note when the append was refused. The
  notice names what it holds: the prompt, the handoff note, or both. It says the prompt box was
  tried only when it was: for text that was typed at this terminal, or a note started there that
  carries no prompt from elsewhere.
- **Two triggers at once.** The first to claim the handoff wins. The other prompt is not dropped.
- **The decision log cannot be written.** The failure goes to the debug log and the turn goes on.

## Settings

Set these in `/config`.

| Setting | Type | Default | What it does |
|---|---|---|---|
| `handoffMode` | `off`, `ask`, `act` | `off` | See [Modes](#modes). |
| `handoffContextTokens` | number, 80,000 to 2,000,000 | `150000` | The context size at which a signal becomes strong or weak. A fresh session starts near 48,000 tokens. Keep it above the post-compaction floor: see [Choosing `handoffContextTokens`](#choosing-handoffcontexttokens). |
| `compactBeforeClear` | boolean | `false` | Compact the old session before clearing, so resuming it later costs less. It costs one compaction per handoff. **When it is on, `claude --resume <old id>` reopens the compacted transcript, not the full one.** |
| `continueAfterHandoff` | boolean | `false` | After a handoff that did not follow a strong signal (a band press mid-work, or a typed `/handoff`), submit one prompt in the fresh session so Claude carries on from the note. Does nothing while the plugin runs in `off`. See [Continuing after a handoff](#continuing-after-a-handoff). |

### Choosing `handoffContextTokens`

The threshold has to sit above the context a compaction leaves behind, with at least the 50,000-token
[backoff](#backoff) of headroom. Past that, the choice is a cost trade-off.

**The floor.** The floor is the first context the plugin measures after a compaction. It is what a
session starts from every time: the summary, plus what Claude Code attaches to a session (tool and
skill listings, MCP instructions, `CLAUDE.md`). A `compacted` record carries the last floor the plugin
had measured as `trigger_values.floor_tokens`. The first compaction of a session has none, and later
ones do.

A floor at or above `handoffContextTokens` means the setting is too low. A compaction cannot bring the
context under the threshold, so every weak signal compacts again as soon as the backoff releases,
which is every 50,000 tokens past the floor. To find those records:

```sh
jq -c 'select(.action == "compacted" and (.trigger_values.floor_tokens // 0) >= .trigger_values.threshold)' \
  "${THRIFT_HOME:-$HOME/.claude/thrift}/decisions.jsonl"
```

To read your floor without waiting for such a record, take `context_tokens` from the first record after
each `compacted` one in the same session:

```sh
jq -s 'group_by(.session_id)[] | . as $s | range(0; length - 1)
  | select($s[.].action == "compacted") | $s[. + 1].trigger_values.context_tokens' \
  "${THRIFT_HOME:-$HOME/.claude/thrift}/decisions.jsonl"
```

The next record's `context_tokens` is measured at the end of the next turn, not right after the
compaction, so it can overstate the floor slightly.

Do not read the floor from `tokensAfter`. It has come in lower than the context the next turn measures.

**The trade-off.** Every request re-reads the whole context from the prompt cache, so a larger context
makes each request more expensive. Every compaction costs a summarization call over the whole context, the
summary it writes, and a re-write of the floor to the prompt cache. A higher threshold makes each
request more expensive and compactions rarer. A lower one does the reverse.

**A starting point.** Let F be the floor, g the context growth per request, r the price of a cache
read relative to a fresh input token, and K the cost of one compaction. Measure F, g and K in input
tokens. With the threshold at F + D, the cost per request is about

```
r·F + r·D/2 + K·g/D
```

The first term is the floor, the second is the average extra context between compactions, and the
third is the compaction cost spread over the requests between compactions. This is lowest at

```
D = sqrt(2·K·g / r)
```

Work out K for your own floor. With the threshold at T, a compaction costs about

```
K ≈ 2·F + (summary tokens × output price ÷ input price) + 0.05·T
```

- `2·F` is the re-write of the floor to the 1-hour prompt cache, at 2 times the input price.
- A summary of about 13,000 tokens at 5 times the input price is about 65,000.
- `0.05·T` is the summarization call reading the context from the cache.

Worked example, from measured Opus 5.5 sessions: F is about 165,000, g about 1,900, r is 0.05 (a cache
read costs 5% of the input price), and T about 340,000. That gives K of about 330,000 + 65,000 +
17,000, or about 400,000. Then D is about 175,000 and the threshold about 340,000. Within the example,
thresholds from 300,000 to 400,000 are within about 2.5% of the minimum per-request cost, 250,000 costs
about 14% more, and 200,000 costs about 1.8 times as much. These figures come from a few sessions and
one model, so treat them as an estimate and compute your own.

To estimate g, take the growth in `context_tokens` between two records of one session and divide it by
the number of model requests in between. The log does not count requests, so this one comes from your
own usage.

**Caveats.**

- A threshold of 300,000 to 340,000 assumes the 1,000,000-token context window. In a 200,000-token
  window it does not fit.
- The weights are API prices. Subscription rate limits may weight tokens differently.
- Answer quality can drift in very long contexts. That argues for the low end of the flat region.
- The threshold has to fit inside the model's context window, below the point where Claude Code
  compacts on its own.
- A smaller floor helps every request: fewer connected MCP servers, and a shorter `CLAUDE.md` and
  skill listing.

### Continuing after a handoff

Normally the fresh session holds the note and waits for you. With `continueAfterHandoff` on, the
plugin submits one short prompt in the fresh session, `Continue from the handoff note.`, so Claude
picks the work up where the note leaves it. The prompt is the plugin's own (plugin origin), not
yours, and it is submitted in a later tick, after the note and after any prompts held during the
handoff.

The setting needs the plugin to run in `ask` or `act`. While it runs in `off` (the `handoffMode`
setting, or a fallback that holds it there), nothing continues, a typed `/handoff` included, and
the `cleared` record reads `continued: off`.

Otherwise it continues only when all of these hold. When one does not, it submits nothing and the
`cleared` record says which (`continue_skip`).

- **The handoff did not follow a strong signal.** A `weak` signal continues: the work was not at a
  stopping point. It is what the plugin gives when a turn ends without the task finishing, and
  also when a task finished but background work was still running. Pressing Hand off on a band
  raised weak continues. A typed `/handoff` carries no signal (`none`) and also continues: you
  chose to move on. After a `strong` signal (a finished task with nothing running, or a prompt that
  names new work) the fresh session waits for you, because you are at a natural stopping point. A
  band raised strong shows weak while background work runs, then goes back to strong once it ends,
  and a handoff pressed from it is still strong and does not continue. A handoff the plugin starts
  on its own (in `act` mode, or from a scheduled trigger) always follows a strong signal, so it
  never continues.
- **The note was appended.** A note that was `submitted` already started a turn. One left in the
  prompt box or not carried needs you to act first.
- **No prompt started a turn.** A held or late prompt that was submitted in the fresh session
  already started one. So did a prompt you sent yourself if its turn is running when the plugin
  checks, straight before it submits.
- **The session is still the fresh one.** The plugin reads the session id right after the clear and
  again straight before submitting. If you `/resume` or `/clear` in between, or the id cannot be
  read, it does not submit there.

A refused submit (a hook beneath the plugin drops it, or the engine throws) is logged as
`submit_failed`, goes to the debug log, and the handoff finishes as usual.

## API for other plugins

`handoff` adds a `thrift` noun to `$`, so a plugin that coordinates several workers can ask how many
to run. It answers in every `handoffMode`, `off` included: the advisor is a query, not an action.

### `$.thrift.advise`

```ts
$.thrift.advise({ current: number, ceilingPercent?: number, min?: number, max?: number, step?: number })
  // -> Promise<{ workers: number, reason: 'step_up' | 'step_down' | 'hold' | 'ceiling' | 'ceiling_reset_unknown' | 'unknown',
  //              governing?: { kind: string, percentUsed: number, pace: number }, measuredAt?: string }>
```

| Argument | Default | Meaning |
|---|---|---|
| `current` | none | How many workers the caller runs now. The advisor keeps no count: the caller's ramp state is its own, so nothing here has to survive a `/clear` or a restart. |
| `ceilingPercent` | `80` | A window at or past this `percentUsed` stops new starts. Capped at `100`: an exceeded `spend_limit` can read past 100, and a higher ceiling would never stop on it. |
| `min` | `1` | The fewest workers a ramp down or a hold leaves. An unknown answer keeps `current` (capped at `max`), so a `current` below `min` stays below it. |
| `max` | `4` | The most workers a ramp up reaches. |
| `step` | `1` | How far one answer moves the count. |

An unrecognized key, such as `ceiling`, is ignored, so the default applies. An argument that is not a finite non-negative integer is replaced by its default, and `min` above
`max` is read as `min = max`.

The advisor reads `$.session.usage().rateLimits` at the moment of the call and answers by these rules:

- **Pace** is `percentUsed` minus the percent of the window already elapsed, for windows with a
  known length (`five_hour`, 5 hours; `seven_day`, 7 days), taken from `resetsAt`. The window with
  the highest pace governs and is named in `governing`.
- **Ceiling.** Any window at or past `ceilingPercent` answers `workers: 0` with reason `ceiling`. A kind
  the advisor does not recognize, and `spend_limit`, count toward the ceiling but have no pace. A
  window whose `resetsAt` is at or before now has reset, so it is not over the ceiling. A window
  over the ceiling with no usable `resetsAt` answers `ceiling_reset_unknown`: nothing says when it will
  clear.
- **Unknown.** An empty `rateLimits` (headless sessions, and accounts that report none), or a
  reading whose last `session.measure` push is more than 5 minutes old, answers
  `min(current, max)` with reason `unknown`. Unknown never raises the count: a `current` below `min`
  stays where it is, and only `max` lowers it. A non-empty reading with no push recorded yet (none
  has come, or the plugin restarted) counts as received at the first call that sees it, so it goes
  stale 5 minutes later unless a push arrives. Later calls do not move that time, and an empty
  reading does not set it. The ceiling is checked first, so a stale reading over the ceiling still
  stops new starts.
- **Ramp.** Pace below zero answers `current + step` (`step_up`). Pace above zero answers
  `current - step` (`step_down`). Pace of zero, or no window with a pace, holds `current` (`hold`).
  Every ramp or hold answer is clamped to `[min, max]`, so a `current` outside the range comes back
  inside it.

`measuredAt` is the time of the last `session.measure` push, as an ISO 8601 string, when one has been
seen. A `/clear` does not reset it.

Every call that `handoff` answers writes one decision record with `component: "handoff"`, `mode: "active"` and
`action: "concurrency_advice"`. Its `trigger_values` hold `current` (the argument as read), `workers`, `reason`,
and, when a window governed, `governing_kind` and `governing_pace`. Scalars only. When the hook itself
fails, the engine.create default answers and no record is written; a debug line says why.

A worked example, from a coordinator that decides how many workers to start after each one finishes:

```ts
async function workersToRun($, running: number): Promise<number> {
  try {
    const advice = await $.thrift.advise({ current: running, max: 6 })
    return advice.workers
  } catch {
    return running // handoff is not loaded: keep what you have
  }
}
```

Spell the call as `$.thrift.advise(...)` where it is made. `claude plugin validate` refuses the noun
passed or read as a value. With `handoff` not loaded, the call throws a `TypeError`, which the
`catch` takes. The engine does not generate types for a dependency, so a consumer copies the
`Thrift*` types from `types/index.d.ts` to see `$.thrift`.

If `handoff`'s own hook for the call fails, the noun answers its default,
`{ workers: min(current, max), reason: "unknown" }`, so a failure never raises the count.

### `$.thrift.setNextTask` and `$.thrift.clearNextTask`

```ts
$.thrift.setNextTask({ text: string }) // -> Promise<{ accepted: boolean, replaced: boolean }>
$.thrift.clearNextTask()               // -> Promise<{ cleared: boolean }>
```

After a handoff's `/clear`, `handoff` submits "Continue from the handoff note." into the fresh session
(`continueAfterHandoff`). A coordinator that moves from one item to the next sets the task it wants
instead, and `handoff` submits that text in place of the continue prompt.

- **One pending task.** A second `setNextTask` replaces the first and answers `replaced: true`. Text that
  is empty or only whitespace is refused with `accepted: false`, and the pending task stays as it was.
  `clearNextTask` drops the pending task and answers `cleared: true`, or `cleared: false` when none was
  pending.
- **Same gate.** The task goes through the continue decision that the continue prompt does: it needs
  `continueAfterHandoff` on, a mode other than `off`, a weak or no signal, an appended note, a handoff
  clear (not a `/clear` you typed), and the fresh session still the one the note went to. It is submitted
  with the plugin's origin and framing, as the continue prompt is.
- **Cleared only on success.** The task is dropped when its submit succeeds. A skipped or failed continue
  leaves it pending for the next handoff.
- **Outlives the `/clear`.** The pending task is session state that the end-of-session reset leaves alone.
  It is lost when the plugin restarts.
- **Never logged.** The text reaches no `decisions.jsonl` record and no debug line. A `cleared` record
  carries `next_task` instead (see the [decision log](#decision-log)), and only when a task was pending.

If `handoff`'s own hook for a call fails, the noun answers its default, `{ accepted: false, replaced: false }`
or `{ cleared: false }`.

### Fan-out: subagents are background work

A coordinator that fans out to subagents does not have to tell `handoff`. A subagent whose status is
`pending`, `running` or `waiting` counts as background work (`hooks/background-busy.tsx`; see
[Background work](#signals)). With background work running, a handoff compacts the session and never
clears it, because the subagents' results would reach a session that holds only the note. The test
file `test/thrift-advise.test.ts` holds the fan-out contract, one test per status.

## Decision log

One JSON object per line, one per evaluation, in `$THRIFT_HOME/decisions.jsonl` (default
`~/.claude/thrift/decisions.jsonl`). `THRIFT_HOME` must be an absolute path: a relative one, or one
that starts with `~`, would resolve against the session's working directory, so the plugin ignores it,
writes a debug line, and uses the default (or writes no log when `HOME` is not set either). The file is readable by its owner only, whether the plugin
created it or it already existed (each write sets the mode). Evaluations
that decide nothing are logged too, so you can compute a trigger rate. Prompt text never goes in
the log, and nothing from it is written into the session.

```json
{"ts":"2026-10-08T20:49:10.438Z","session_id":"abc","component":"handoff","mode":"active","action":"cleared","engine_version":"2.1.295","trigger_values":{"point":"turn-end","signal":"strong","context_tokens":200000,"threshold":150000,"is_background_busy":false,"setting":"act","cache_read_tokens":180000,"note":"appended","cleared_by":"handoff","continued":"skipped","continue_skip":"strong_signal","held_groups":0,"held_unattended":false,"handoff_unattended":false,"held_other_delivery":"none","effective_mode":"act"}}
```

A check rebuilds this line through the code that writes the log and fails if the two differ in key order, names, or types. It copies every value from the line into the rebuild, so it does not compare values: a value the code would never write passes. It also cannot tell that an optional field was left out of the sample.

| Field | Values |
|---|---|
| `ts` | ISO 8601 UTC |
| `session_id` | The session the decision is about. A `cleared` record, and any record a handoff writes after the wait (an abandon, a failed or vetoed compaction), carries the id of the session the handoff started in, even if the session changed meanwhile. |
| `component` | Always `handoff` |
| `mode` | `shadow` only when `action` is `none` and the plugin ran in `off` when the decision was made, otherwise `active`. The plugin runs in `off` when the setting is `off` and also when a fallback holds it there: a development or unrecognized Claude Code build, a non-interactive session, or the start of a session before Claude Code reports it started, including right after a `/config` change. `trigger_values.setting` still shows what you configured, and `trigger_values.effective_mode` shows the mode the plugin ran in when the decision was made. A record for `/handoff` or for a band button press is always `active`, because you asked for it. A press on a band shown before a `/config` change can arrive while the plugin runs in `off`, before the `session.start` that follows: the record still says `active`, and `trigger_values.effective_mode` says `off`. A press right after `/reload-plugins` logged `active` with `effective_mode` `ask` on 2.1.299, because the plugin kept its mode. |
| `action` | `none`, `advised` (a band was shown), `cleared`, `compacted`, `untested_engine`, or `concurrency_advice` (a call to `$.thrift.advise`; see [API for other plugins](#api-for-other-plugins)) |
| `engine_version` | The Claude Code release (`base`), or the full version when there is no `base`. A change in behavior shows up as a split between versions. |
| `trigger_values.point` | `turn-end`, `prompt`, `command`, `button`, or `session-start` |
| `trigger_values.signal` | `none`, `weak`, or `strong` |
| `trigger_values.context_tokens` | The context size when the decision was made |
| `trigger_values.threshold` | `handoffContextTokens` |
| `trigger_values.is_background_busy` | Whether background work was running |
| `trigger_values.setting` | The configured `handoffMode`. The plugin may run as `off` anyway (see Compatibility); `effective_mode` shows the mode it ran in |
| `trigger_values.effective_mode` | The mode the plugin ran in when the decision was made: `off`, `ask`, or `act`. Every record a handoff writes (a `cleared` record, an abandon, a failed or vetoed compaction) carries the mode from when the handoff began, so a `/handoff` that starts before Claude Code reports the session started keeps `off` even though its record is written after. It equals `setting` unless a fallback held the plugin at `off`: a development or unrecognized Claude Code build, a non-interactive session, or the start of a session before Claude Code reports it started, including right after a `/config` change. When `setting` is already `off`, the two match even under a fallback. Present on every record. On a `/handoff` or band button record, where `mode` is always `active`, this is the field that shows a fallback. |
| `trigger_values.cache_read_tokens` | Cache-read tokens of the turn the decision was made at, read at that moment (including the end of a turn that did not finish with an answer) |
| `trigger_values.floor_tokens` | Present only on a `compacted` record, and only when a floor is known: the first context the plugin measured after the previous compaction in this session. A number, in tokens. A session's first compaction has none |
| `trigger_values.reason` | Present when it explains a `none`, or on a `cleared` record when `session_moved`: `backoff`, `compaction_vetoed`, `compaction_failed`, `no_handoff_written`, `handoff_failed`, `clear_failed`, `session_ended` (the session ended before the handoff cleared and you did not type `/clear`; or a `/resume` you typed started running before the handoff queued its clear, so the handoff stops and never clears the session you resumed), `band_failed`, `not_now`, `send_here`, `session_moved` (on a `cleared` record: the note was appended or submitted to a session transcript (the only two deliveries that put it in one) and you were no longer in that session when the note was announced. Either a `/resume` moved you first, or a `/resume` you typed after the handoff queued its clear was held and replayed right after that clear: the note goes to the fresh session and you land in the session you resumed. If that replay fails, or returns without leaving the fresh session (a bare `/resume` opens a picker you can cancel), you stay in it and no move is recorded; only a changed session id counts. A replay that does not return within 5 seconds is not waited for, and the session id check decides. Either way, the line says which session holds the note and no toast shows; the record keeps `note`, `cleared_by` and the other delivery fields. A note that went to the prompt box or was not carried never records it, whatever session you are in: those get the usual `in_box` or `not_carried` line), or `background_busy` (a press or a handoff that would clear was refused because background work is running; a typed `/handoff` is never refused) |
| `trigger_values.fork_reason` | Present only on a `no_handoff_written` record: `nothing-to-fork` when Claude had not finished a reply in the session to fork (a new session before its first turn ends, right after a `/clear`, or a resume that starts the conversation afresh). Absent for every other reason the fork wrote no note |
| `trigger_values.note` | Present on a `cleared` record: how the handoff note reached the fresh session. `appended` (added to the session), `submitted` (sent as a prompt after the append was refused), `in_box` (left in the prompt box, unsent until you press Enter), or `not_carried` (nothing could carry it) |
| `trigger_values.cleared_by` | Present only on a `cleared` record: who ran the clear. `handoff` (the handoff's own `/clear` ran first) or `person` (a `/clear` you typed ran before the handoff's own clear: either before it was issued, so the note went into the fresh session you made and no second clear ran, or queued or still running when the handoff issued its clear but finishing first). The plugin tells which ran first by which clear returned first, not by the order the commands arrived in. A `/clear` that ran after the handoff's own still reads `handoff`. `person` means any clear this plugin did not issue: one from another plugin or a scheduled `/clear` counts too |
| `trigger_values.second_clear` | Present, as `true`, only on a `cleared` record with `cleared_by: person` when the handoff's own `/clear` ran too, after the one that ran first. Absent when only one clear ran: the person's clear came before the handoff issued its own, so no second clear ran |
| `trigger_values.delivery_session_id` | Present only on a `cleared` record with `reason: session_moved`: the id of the session the note was appended or submitted to (the only two deliveries that put it in a transcript), which a `/resume` had left by the time the note was announced. `claude --resume <id>` opens it |
| `trigger_values.clear_skipped` | Present only as `turn_running`, on the `none` record (`reason` `compaction_failed`) that ends a handoff whose own clear was skipped: the compaction before the clear (`compactBeforeClear`) failed while a turn was running, which is what a command you typed during the wait does when it runs the moment the turn ends. The handoff does not retry and does not clear, since clearing a transcript that was never compacted saves nothing; the note is not delivered, and the line says to type `/handoff` again. The plugin sees the turn, not who started it, so another turn that is running when the compaction fails reads the same. This record is the only `compaction_failed` record of that handoff: the failed compaction writes none of its own, and the record carries `held_groups`, `held_restore` and the other fields of a record that ends a handoff. If you also typed `/clear`, the `cleared` record with `cleared_by: person` ends the handoff instead and this field is absent |
| `trigger_values.compacted_before_clear` | Present, as `true`, only on the record that ends a handoff (a `cleared` record, or the `none` record of an abandon) when `compactBeforeClear` was on and the compaction before the clear worked. It tells a `background_busy`, `clear_failed`, or `session_ended` record that left the session compacted from one that left it unchanged. A vetoed or failed compaction writes its own `none` record and leaves this off. A compaction in act mode outside a handoff writes a `compacted` record instead |
| `trigger_values.late_turn` | Present, as `true`, only on a `cleared` record, when a turn started in the old session after the handoff queued its `/clear` and before that clear ended the session. A prompt the engine had queued ahead of the `/clear` ran first. The note then ends with the "A turn ran in the previous session" line. Absent when no such turn started |
| `trigger_values.continued` | Present only on a `cleared` record: what `continueAfterHandoff` did. `submitted` (the continue prompt was submitted in the fresh session), `skipped` (it was on but a condition did not hold; see `continue_skip`), or `off` (the setting is off, or the plugin ran in `off`) |
| `trigger_values.continue_skip` | Present only when `continued` is `skipped`: `strong_signal` (the handoff followed a strong signal), `note_not_appended`, `held_prompt_sent` (a held, late, or newly sent prompt started a turn first), `session_moved` (a `/resume` moved you to another session before the continue prompt), `session_unknown` (a session id could not be read, so a move could not be told), `cleared_by_person` (you typed the `/clear` that ran first, so the continue prompt is not sent into the session you made), or `submit_failed` |
| `trigger_values.next_task` | Present only on a `cleared` record, and only when a task from `$.thrift.setNextTask` was pending: `submitted` (it was submitted in place of the continue prompt) or `pending` (the continue was skipped or failed, or `continueAfterHandoff` is off, so it waits for the next handoff). Absent when no task was pending. Never the task text |
| `trigger_values.held_groups` | Present only on a `cleared` record and on the `none` record that ends a handoff (reason `no_handoff_written`, `handoff_failed`, `session_ended`, `clear_failed`, `background_busy` from a handoff, or `compaction_failed` with `clear_skipped`). A refused press carries none, and neither does a `compaction_vetoed` or `compaction_failed` record written mid-handoff, which a handoff that goes on to clear writes. How many groups of prompts the handoff held, counting the prompt it carries: `0`, `1`, or `2` (one from a person, one from a scheduled trigger). It holds prompts from when it is scheduled until the note, every held prompt, and every prompt that arrived while those were delivered have been delivered (submitted, put in the prompt box, or written to the transcript). A prompt that arrived during the delivery counts toward the group of its origin. A handoff that is abandoned (including one whose `/clear` failed) holds prompts until they, and every prompt that arrived while they were put back, are back. A prompt sent after that is not counted. A count, never prompt text |
| `trigger_values.held_unattended` | Present exactly when `held_groups` is: `true` when one of the held groups came from a scheduled trigger (including a scheduled prompt the handoff carries), `false` otherwise |
| `trigger_values.handoff_unattended` | Present exactly when `held_groups` is: `true` when the handoff began from a scheduled trigger, `false` when a person began it. When the note is not appended, a scheduled handoff's note carries the held scheduled group; an attended handoff's note carries none |
| `trigger_values.held_other_delivery` | Present only on a `cleared` record. How the held groups the note did not carry, and any prompt that arrived during the delivery, were delivered in the fresh session. An appended note carries no group, and neither does an attended handoff's note, so every held group is sent separately; a scheduled handoff's note that is not appended carries the scheduled group, so only the other group is. Each group, and each prompt that arrived during the delivery, is submitted first; if that fails, one typed at this terminal is put in the prompt box. A person's prompt is not submitted when `note` is `in_box` or `not_carried`: it is held back after the note, so it reads `in_box` or `not_carried` here by design, not because a submit failed. A failed submit or box fill goes to the debug log with its reason. `submitted` (entered into the session), `in_box` (left in the prompt box, unsent), `not_carried` (neither worked, so the prompt was written to the transcript), or `none` (nothing was sent separately). With more than one, the worst outcome across all of them: `not_carried`, then `in_box`, then `submitted`. Never prompt text |
| `trigger_values.held_restore` | Present only on the `none` record that ends a handoff, the same records that carry `held_groups`. How the held groups were put back when the handoff was abandoned. A group typed at this terminal goes back in the prompt box first; if that fails, or the group came from the bridge, the SDK, or a scheduled trigger (or mixes them with prompts typed here), it is submitted. A prompt that arrived while the groups were put back is put back after them in the same way and counts here and in `held_groups`. `in_box` (back in the prompt box), `submitted` (entered into the session), `not_carried` (neither worked, so the prompt was written to the transcript), or `none` (no group was held). With more than one, the worst outcome across all of them: `not_carried`, then `in_box`, then `submitted`. The record is written after the groups are put back. Never prompt text |
| `trigger_values.leftover_strips` | Present only when greater than 0, on the records that carry `held_groups`: a `cleared` record and the `none` record that ends a handoff. How many held prompts typed at this terminal had the text Claude Code left in the box taken off their front (`five`, then `fivesix`, is held as `six`), counted over that handoff. A strip can be wrong: see the hold-time clear above. A count, never prompt text |

A prompt is evaluated, and so logged, only when it names new work.

To see whether it helped, compare `cache_read_tokens` per turn in `off` shadow records against the
turns after a `cleared` record.

### Advise records

A call to `$.thrift.advise` writes a record of its own, with `action: "concurrency_advice"`. It shares `ts`,
`session_id`, `component`, `mode` (always `active`) and `engine_version` with the table above, but
its `trigger_values` hold only the fields below (named here without the `trigger_values.` prefix).
The rows above that say "present on every record" (`effective_mode`, `setting`, and the rest) are
for handoff evaluations, not advise records.

If the session start did not set `engine_version`, the call reads it for this record only:
handoff's own records keep `unknown` after a failed session-start read. If that read fails too, the
field stays `unknown` and the debug log says why.

| Field | Values |
|---|---|
| `current` | The `current` argument as read: a value that was not a finite non-negative integer shows as `0` |
| `workers` | The count the call answered |
| `reason` | `step_up`, `step_down`, `hold`, `ceiling`, `ceiling_reset_unknown`, or `unknown` |
| `governing_kind` | Present only when a window governed: its kind |
| `governing_pace` | Present only when a window governed: its pace, in percentage points |

## Compatibility

The plugin API is early access and changes between Claude Code releases, so an update can break a
plugin without any error. Four layers guard against that:

1. **CI.** Every pull request runs `claude plugin validate`, `tsc -p`, and `claude plugin test`
   against a pinned Claude Code build and against `latest`. Only the pinned build blocks a change.
   A weekly run of `latest` opens an issue titled `Claude Code <version> breaks handoff`.
2. **Engine assumptions.** Behavior the types do not state is pinned in
   `test/engine-assumptions.test.ts`, one test per assumption, with the build it was last confirmed
   on. The engine mocks live in `test/mocks.ts` and `test/helpers.ts` installs them, so a broken
   assumption is fixed in one place.
3. **A runtime fallback.** Every release build is trusted, at any version, including builds newer
   than the one CI pinned. At session start, if `$.session.version()` reports a `base` that is not
   exactly `MAJOR.MINOR.PATCH` (a development build such as `2.1.295-dev`, a malformed version) or
   is missing, the plugin acts as `off` for the session and logs `untested_engine` once. It says
   nothing in the session: no toast, no transcript line. The gate fails closed: the plugin acts as `off` until `session.start` has confirmed a release build and
   an interactive run, so after a restart of the plugin it stays `off` until `session.start` has run.
   The engine's declarations say `session.start` fires once per fresh load of a plugin (never for a
   `/clear`). On 2.1.299 a setting changed in `/config` fired it and started the plugin's state over
   (a handoff right after one recorded `context_tokens: 0`), but `/reload-plugins` did not: the
   plugin kept its state and mode. Editing a file under `--plugin-dir` does not reload the plugin; the
   change waits for `/reload-plugins`.
   While this fallback holds an interactive session at `off`, `/handoff` still works, because you
   asked for it at a moment you chose. A session with no prompt (`-p`, the SDK) never registers `/handoff`.
4. **`engine_version` on every log record.**

| Release | Tested through Claude Code |
|---|---|
| 0.1.0 | 2.1.302 |
| 0.2.0 | 2.1.302 |

The table records the build CI pinned for each release. The plugin no longer compares the running
build against it.

## What has been verified live

Most of this is covered by tests against the engine's own test kit. These were also watched in real
sessions, by hand on Claude Code 2.1.299 and with `scripts/live/live.sh` on 2.1.299 through 2.1.302
(see issue #43 and PRs #62, #65, #66, #73 and #93 for the runs). An item without a version was seen
by hand on 2.1.299:

- `/handoff` is registered again after a handoff's clear: one menu entry, one dispatch, one record.
- A prompt typed during the note is sent after the note in the fresh session. Several are held in
  order and joined with blank lines (`held-prompt-box`, 2.1.299; the hand run joined them wrongly,
  #56). `held-prompt-origin` (2.1.301 and 2.1.302) checks that the fresh session's transcript has
  them as one submit marked `asUser`, and that the pane shows no "The handoff plugin sent a message"
  frame.
- A person-origin held prompt leaves the box once it is delivered (`held-prompt-box`, 2.1.299).
- A prompt the engine queued during a handoff (a peer's, during the compaction) runs in the old
  session, so the plugin reports it as a late turn (`peer-during-compaction`, 2.1.299).
- `/clear` typed while a handoff waits runs first: the `cleared` record has `cleared_by: person`
  (also `clear-resume-during-handoff`, 2.1.302), and the note lands in the fresh session.
- `/clear` typed during the `compactBeforeClear` compaction does not stop the handoff's own clear.
  Both clears run, the `cleared` record has `cleared_by: handoff` and `compacted_before_clear:
  true`, and the note lands in the final session. It leaves an empty session in the resume list.
  The order varies: the 2.1.299 hand run and the first 2.1.302 harness run put the person's clear
  after the handoff's, but one run on 2.1.302 put it about 75 ms ahead (the person's clear reached the hook at .936, four
  milliseconds after the handoff queued its own at .932; issue #43, "Run A"). Until #89 the record read `handoff` either way; it now reads `person` when the person's clear returned first. The typed command was
  sent before the compaction finished: the new arrival check in `clear-resume-during-handoff`
  passed for both the `/clear` and the `/resume` on 2.1.302 (PR #101; issue #43, "Post-refactor
  live runs").
- `/clear` or `/resume` typed during the compaction or the wait (`clear-resume-during-handoff`, 28
  checks, 2.1.302; issue #43, "#67 scenarios" and "Run A"): exactly one record ends the handoff,
  it names the session the handoff started in with `effective_mode: ask`, no `handoff_failed`
  record is written, and the session ends once per clear or resume that ran. In the wait cases
  the compaction can still fail (#89, listed under
  [What has not been verified](#what-has-not-been-verified)).
- After an abandoned handoff the held prompts return to the box in typing order, before a draft that
  is still unsent, and the draft is not sent (`restore-order-after-abandon`, 4 checks, 2.1.302;
  issue #43, "#67 scenarios"). It passed twice more on the refactored plugin (PR #101; issue #43,
  "Post-refactor live runs").
- The handoff's own `/clear` carries the origin `handoff`. The engine skips the plugin's own
  `command.run` hook for it with a re-entry line, while other plugins' hooks still see it. A
  person's `/clear` does reach the hook, with a composer origin; `session.end` fires inside its
  `next(e)`, and core's result carries `ref` (2.1.302, `--plugin-dir`; issue #43, "Run A").
- The plugin's own `$.prompt.submit` does not pass through its own `prompt.submit` hook (issue #43,
  the 2026-10-14 hand run).
- No turn with an `agentId` starts during the pre-clear compaction (two handoffs), and none of the
  run's four `cleared` records carries `late_turn` (2.1.302, one run; issue #43, "Run A").
- The band draws `h: Hand off and clear`, and ctrl+x Tab then `h` presses it and starts the
  handoff (`busy-abandon`, 2.1.302).
- The waiting status shows ("Handoff note written. The handoff continues when the current turn
  ends. Your prompts stay held.") and wraps cleanly at about 90 columns. `busy-abandon` (2.1.302)
  sees it too.
- A busy abandon after `compactBeforeClear` (`busy-abandon`, 2.1.302): a `none` record with
  `background_busy` and `compacted_before_clear: true`, no `cleared` record, the held prompt back in
  the box, and `claude --resume <old id>` (run with `-p`) reopens the old session compacted.
- Background `Bash` survives a clear and reports in the fresh session (2.1.299).
- The decision-log writer exits 0 on macOS.

## What has not been verified

These need a live terminal and have not been watched yet:

- How the band renders (its `subtle` shading, the labels other than `h: Hand off and clear`, whether
  the colour reads well in light and dark themes), that `0` in an empty prompt, ctrl+x Tab then Enter
  or a letter other than `h`, and a click each press a button, and that each button other than Hand
  off and clear does what its label says.
- How the band lays out in a narrow terminal (around 40 columns), in fullscreen and on the main
  screen: that the buttons wrap onto new rows rather than clip, and that the message and hint lines
  wrap. The waiting status was seen at about 90 columns only, never at 60.
- A press that waited colliding with a prompt queued mid-turn: the queued prompt may start the next
  turn before the scheduled clear or compaction runs. A queued peer prompt was seen running before a
  queued `/clear`, but not after a press.
- That `turn.start` and `turn.complete` bracket every model turn, so a press made mid-turn is held and
  then released.
- That `claude --resume <old id>` reopens the old session after a handoff that cleared. It was seen
  only after a busy abandon, and only with `-p`.
- Three behaviors seen on 2.1.302 that are open as #89, so not verified as intended. After a
  `/resume` typed during a handoff, the "Handed off" line and toast show in the resumed session,
  while the note lands in the transcript of the fresh session the person left. A `/clear` or
  `/resume` typed during the wait is queued and runs the moment the turn ends, so the compaction
  met a turn in flight and logged `compaction_failed` in 3 of 5 wait-case handoffs. After a
  `/resume` the handoff still cleared, uncompacted; after a `/clear` the person's clear won. A
  typed `/clear` that ran ahead of the handoff's own was still credited to the handoff (fixed in #89:
  `cleared_by` is now `person` then). Also fixed in #89: after a `/resume` the handed-off line and toast
  stay out of the resumed session (`reason: session_moved`), a compaction that met a turn in flight skips
  the handoff's clear (`clear_skipped: turn_running`), and the continue prompt is skipped after the
  person's clear (`continue_skip: cleared_by_person`). Only the tests confirm these. The live scenario
  `clear-resume-during-handoff` passed its 28 checks at 68e3468. The delivery fixes since then (7fc078b, dda3c6c, fc8387a) are
  covered by unit tests and have not been re-run live. The scenario prints the clear order and the
  `/resume` path rather than judging them, and it checks only the invariants: the "Handed off." line stays out of the
  resumed pane, and `clear_skipped: turn_running` carries no note. Not confirmed live: that `cleared_by` names the clear
  that ran first, that `continue_skip: cleared_by_person` follows a person's clear, and that the note lands in the session
  `delivery_session_id` names.
- Anything with a bridge or SDK client, such as a prompt refused for its attachment, a remote
  prompt held through an abandon, and what the sender sees as the drop reason. The harness cannot
  stand in for a client.
- Whether the handoff's own clear keeps the origin name `handoff` when the plugin is installed from
  the marketplace rather than loaded with `--plugin-dir`.
- Subagents: a background agent running when `/handoff` is typed, a band press while only a
  subagent runs, a foreground agent during the wait, and a teammate's turns (#94). A scheduled
  prompt that fires during a handoff and keeps its unattended turn (#95).
- That the advisor's call count is `1 + the advisor entries` in `serverToolUses`, and that
  `$.session.usage().context.tokens` is not a step behind the step's own total.
- Whether the appended note shows in the fresh session's transcript, or only in its context. If it
  does not show, a "note loaded" line would be needed; none is written yet.
- That `ask` mode refills the box with a prompt it holds. A held prompt was seen back in the box
  after a busy abandon in `ask` mode only.
- `continueAfterHandoff` (#102): that the continue prompt starts a turn in the fresh session after
  a band press on a weak signal or a typed `/handoff`, that the id check catches a `/resume` or `/clear` made right after
  the clear, that the turn check catches a prompt you send just before the continue prompt goes (it needs the engine to
  start that turn before the plugin's next clock tick), and that the turn it starts is treated as the plugin's, not yours. It is covered by the
  test kit only.
- That a draft typed beside a held prompt survives its delivery (#56).
- The paths that need a refused submit or fill: a second held group refused, `fill` returning
  `isFilled: false`, and both refused. Only the test kit covers them; a live session cannot force
  a refusal.
- A prompt typed, or an image prompt sent, while an abandon restores its held prompts. The restore
  takes about 17 ms, too short for a tmux keystroke, and tmux cannot attach an image, so only the
  test kit covers it.
- A `/handoff` typed before `session.start`.
- That `/handoff` in a session with no reply yet shows the "Nothing to hand off yet" message (#54).
- That the status line (writing, then waiting) comes down after the clear, and that no `handoff:` appears twice in a
  transcript line or toast.
- That a background shell makes the band offer Compact instead of a handoff, and that background
  subagents behave like background `Bash` across a clear.

## Development

```sh
claude plugin validate plugins/handoff
tsc -p plugins/handoff
claude plugin test plugins/handoff
```

`claude plugin test` measures no coverage. Review enforces it: every exported function and every
branch in `hooks/` has a test whose name says which.

A restart of the plugin in the middle of a handoff starts fresh state. On 2.1.299 a setting changed
in `/config` restarted it (a handoff right after one recorded `context_tokens: 0`); `/reload-plugins` kept the
plugin's state, and a code change waits for `/reload-plugins`. The handoff already running keeps the old state: its
prompts are no longer held, `/clear` can land inside a turn, and it waits forever if it was waiting
for a turn to end. This needs a restart while a handoff runs, from the note being written until its
prompts are delivered, and it is not guarded. After one, run `/handoff` again.

| File | What it holds |
|---|---|
| `hooks/register.tsx` | Engine wiring. A function that takes `$` is a top-level function of this file, or a `function` declaration in a module it imports (a `const` arrow in another module is refused). |
| `hooks/engine-log.tsx` | `debug` and `logFailure`: the debug-log line and the guard for background work, shared by the modules that take `$` |
| `hooks/band-controller.tsx` | The band: the offer atom, putting it up and taking it down, its buttons and what a press does (its `PressActions`, built in `register.tsx`, reach the handoff and the compaction without importing `handoff-run.tsx`, which imports this module), and drawing it |
| `hooks/handoff-run.tsx` | A handoff's run: claiming it (`scheduleHandoff`), writing the note, waiting for the clear window, and abandoning with a reason |
| `hooks/lifecycle-hooks.tsx` | `registerLifecycleHooks`: the `session.start`, `/clear`, `/resume` and `session.end` hooks, and the engine version read at start |
| `hooks/fresh-session-continuation.tsx` | `continueInFreshSession`: after the clear, delivering the note, the held prompts and the continue prompt in the fresh session, and writing the record |
| `hooks/handoff-delivery.tsx` | Delivering a handoff's prompts: submitting a held prompt (`submitEntered`), waiting for a promise to settle within a timeout (`settlesWithin`), delivering the note (`deliverNote`), sending the held groups and the late arrivals after it (`sendHeldGroups`, `sendLateArrivals`), and putting them back when the handoff fails (`restoreHeldGroups`, `restoreLateArrivals`) |
| `hooks/compaction.tsx` | `scheduleCompaction`: the compaction a weak signal or the Compact button asks for, and its record |
| `hooks/handoff-command.tsx` | `startHandoffCommand`: the reply to `/handoff` |
| `hooks/command-registration.tsx` | `registerHandoffCommand`, run at session start and again after a clear |
| `hooks/announcement.tsx` | `announce`: a message in the transcript and as a toast |
| `hooks/prompt-box.tsx` | The prompt box: filling it with a prompt (`refillBox`, `returnToBox`), taking out the copy the engine kept (`emptySentPromptFromBox`, `emptyBoxIfHolding`, `clearBoxCopyWhileHeld`), and the transcript notice for a prompt that cannot go there (`keepInTranscript`) |
| `hooks/handoff-hold.tsx` | What happens to a prompt that arrives while a handoff is pending (`decideDuringHandoff`): dropping a repeat of a carried prompt, refusing one with attachments or context, or holding it |
| `hooks/box-leftover.ts` | The text the engine keeps in the prompt box after dropping a prompt, remembered until a clear confirms the box is empty (`noteBoxLeftover`, `noteBoxCleared`, `forgetBoxLeftover`), and stripping it from the next prompt (`typedAfterBoxLeftover`, `noteLeftoverStrip`) |
| `hooks/signals.ts` | Pure signal logic: setting parsers (`asMode`, `asThreshold`), context size (`contextFromStep`, `formatTokens`), classification (`classify`), the band's buttons (`bandButtons`), the mode table (`respond`), and the busy-refusal trigger (`busyRefusalTrigger`) |
| `hooks/turn-end-plan.ts` | What a turn's end calls for: the signal and the plan from `planTurnEnd` (advise, compact, hand off, back off, or nothing), and the back-off window (`isBackedOff`) |
| `hooks/prompt-plan.ts` | What a submitted prompt calls for: prompt origins (`isPersonOrigin`, `isComposerOrigin`, `isUnattendedOrigin`), the sender named in a message (`senderLabel`), attachments or context (`carriesExtras`), what to do with one that arrives during a handoff (`planPromptDuringHandoff`), whether one can be held (`canHoldPrompt`), and the plan for new work (`planNewWorkPrompt`) |
| `hooks/tool-call-tracking.ts` | What a tool call tells the state: background tasks that start or stop, and a finished task (`noteToolCall`) |
| `hooks/command-parse.ts` | The shell lexer: command segments with heredocs skipped (`commandSegments`), its quoting step (`readQuotingStep`), and `finishesTask` |
| `hooks/work-refs.ts` | Work-reference parsing: branch and URL ticket prefixes (`branchTicketPrefixes`, `ticketUrlPrefixes`), ticket-shaped tokens (`hasTicketShapedToken`), ticket and pull request references (`workRefs`), and new-work detection (`namesNewWork`) |
| `hooks/engine-version.ts` | The release-format check for the engine version |
| `hooks/decision-record.ts` | The log record and the log location |
| `hooks/handoff-note.ts` | `HANDOFF_PROMPT`, the handoff message, `NoteDelivery` (`appended`, `submitted`, `in_box`, `not_carried`) and `Carried` (the same without `appended`), the message the person sees for each delivery, and the grouping of held prompts |
| `hooks/held-delivery.ts` | `GroupDelivery` and `worstDelivery`: the worst outcome among the held groups sent or put back, as one value |
| `hooks/band-text.ts` | The band's wording |
| `hooks/tasks.ts` | Background task id helpers |
| `hooks/session-state.ts` | The per-session state object: its types (`SessionState`, `HandoffHold`, `HeldPrompt`), `createState`, `resetForNewSession`, and the setters on the whole object (`claimPending`, `noteCacheReads`, `settlePostCompactionContext`) |
| `hooks/handoff-hold-state.ts` | The `HandoffHold` lifecycle: starting it (`beginHandoffHold`), holding a prompt that arrives (`addHeldPrompt`, `takeHeldPrompts`), sending (`beginSending`, `takeLateArrivalsOrEndSending`), releasing what the handoff carried (`releaseCarried`, `releaseCarriedGroup`), and ending it (`endHandoff`) |
| `hooks/clear-stage.ts` | The stages around the clear: the outcome before it (`preClearOutcome`), the handoff's own clear (`beginOwnClear`, `markOwnClearReturned`), a clear someone else ran (`recordForeignClear`, `recordForeignClearDone`, `whenForeignClearsSettled`), who cleared (`clearedByFor`), and a `/resume` held while the handoff's clear is queued, then replayed once that clear returns (`shouldHoldResume`, `holdResume`, `takeHeldResumes`) |
| `hooks/turn-state.ts` | The turns: main and subagent turns starting and ending (`startMainTurn`, `endMainTurn`, `startSubagentTurn`, `endSubagentTurn`), prompts resubmitted after one (`queueResubmittedPrompt`), the note window (`beginNoteWindow`), and waiting for a turn to end (`waitForTurnEnd`, `releaseTurnEndWaiter`) |
| `hooks/concurrency-advice.ts` | Pure rules of `$.thrift.advise`: argument defaults (`normalizeAdviceArgs`), `clampWorkers`, and the answer from a reading (`adviseConcurrency`) |
| `hooks/thrift-noun.tsx` | `registerThriftNoun`: the `engine.create` step that adds `$.thrift` with fail-safe defaults, handoff's `thrift.advise`, `thrift.setNextTask` and `thrift.clearNextTask` hooks, and the `session.measure` hook that records the time of the last push |
| `hooks/next-task.ts` | Pure rules of the next-task seam: `setNextTask`, `clearNextTask`, and `settleSubmittedNextTask` (drops the task a successful submit used) |
| `hooks/record-writer.tsx` | `writeRecord` and `writeAdviseRecord`: appending a record to the decision log |
| `types/index.d.ts` | The band's atom (an `Offer`, or a status line while writing the note or waiting for a turn), and the `Thrift*` types of `$.thrift` |

#!/usr/bin/env bash
# #246: reread in act mode answers a repeat Read with a stub that the engine accepts. One session
# reads a 120-line file, runs a no-op Bash command, and reads the file again. The second Read must not
# be a tool error ("does not match its output shape"; the screen draws "Read 1 file · 1 failed"), and its decision record is dedupe/exact_repeat.

REREAD_ACT_STUB='.action == "dedupe" and .trigger_values.reason == "exact_repeat"
  and .mode == "active" and .trigger_values.effective_mode == "act"'

scenario_run() {
  local file="$LIVE_RUN/probe/long.txt"
  mkdir -p -- "$LIVE_RUN/probe"
  reread_make_long_file "$file"
  reread_prepare act
  REREAD_EXTRA_TOOLS=',Bash(true)' reread_start a

  reread_step a "$(reread_read_prompt "$file" '')"
  reread_step a 'Call the Bash tool with the command: true. Reply with only: done'
  reread_step a "$(reread_read_prompt "$file" ' again, even though you read it before')"

  reread_show_step_records 'the second Read, after a no-op Bash'
  show_log a "$REREAD_SHAPE_REFUSAL" 6
  show_pane a 'at the end' 14
  check 'the repeat is a dedupe/exact_repeat in act' 'no active act dedupe/exact_repeat record' \
    reread_step_has "$REREAD_ACT_STUB"
  reread_check_no_refusal a 'the second Read'
}

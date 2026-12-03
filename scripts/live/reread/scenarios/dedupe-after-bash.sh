#!/usr/bin/env bash
# #246: reread in act mode answers a repeat Read with a stub that the engine accepts. One session
# reads a 120-line file, runs a no-op Bash command, and reads the file again. The second Read must not
# be a tool error ("does not match its output shape"; the screen draws "Read 1 file · 1 failed"), and its decision record is dedupe/exact_repeat.

REREAD_SHAPE_REFUSAL='does not match its output shape'
# The screen's mark of a failed tool call: the plugin's own old stub drew "Read 1 file · 1 failed".
REREAD_FAILED_READ='Read 1 file · 1 failed'
REREAD_ACT_STUB='.action == "dedupe" and .trigger_values.reason == "exact_repeat"
  and .mode == "active" and .trigger_values.effective_mode == "act"'

# reread_log_lacks <name> <regex>: the debug log can be read and has no match.
reread_log_lacks() { [[ -f "$(debug_log_of "$1")" ]] && ! log_has "$1" "$2"; }

reread_make_long_file() {
  local file=$1 number
  : >"$file"
  for number in $(seq 1 120); do
    printf 'line %d of the 120-line file, kept long enough to outweigh a stub\n' "$number" >>"$file"
  done
}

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
  check 'the second Read is not a tool error' \
    "the debug log shows the engine refusing the result ($REREAD_SHAPE_REFUSAL)" \
    reread_log_lacks a "$REREAD_SHAPE_REFUSAL"
  check 'the screen shows no failed Read and no shape refusal' 'the pane shows a failed Read' \
    reread_pane_lacks a "$REREAD_SHAPE_REFUSAL|$REREAD_FAILED_READ"
}

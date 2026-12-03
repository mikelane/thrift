#!/usr/bin/env bash
# #249: a file a Bash command changed is read in full and logged as pass/changed. One session reads a
# 120-line file in full (no stub since, so the override rule cannot fire), appends a line with Bash,
# and reads it again. The size/mtime/hash check must run: the record is pass/changed, never
# override/override_after_stub, and the Read is not a tool error.

REREAD_SHAPE_REFUSAL='does not match its output shape'
REREAD_FAILED_READ='Read 1 file · 1 failed'
REREAD_CHANGED_PASS='.action == "pass" and .trigger_values.reason == "changed"
  and .mode == "active" and .trigger_values.effective_mode == "act"'
REREAD_ANY_OVERRIDE='.trigger_values.reason == "override_after_stub"'
REREAD_ANY_STUB='.action == "dedupe"'

# reread_log_lacks <name> <regex>: the debug log can be read and has no match.
reread_log_lacks() { [[ -f "$(debug_log_of "$1")" ]] && ! log_has "$1" "$2"; }
reread_step_lacks() { ! reread_step_has "$1"; }
file_ends_with_line() { [[ "$(tail -n 1 -- "$1")" == "$2" ]]; }

scenario_run() {
  local file="$LIVE_RUN/probe/long.txt"
  local appended_line=appended-by-bash
  local append_command="$LIVE_RUN/append-line.sh"
  mkdir -p -- "$LIVE_RUN/probe"
  reread_make_long_file "$file"
  printf '#!/bin/sh\necho %s >> %s\n' "$appended_line" "$file" >"$append_command"
  chmod +x "$append_command"
  reread_prepare act
  REREAD_EXTRA_TOOLS=",Bash($append_command)" reread_start a

  reread_step a "$(reread_read_prompt "$file" '')"
  reread_step a "Call the Bash tool with exactly this command: $append_command. Reply with only: done"
  reread_step a "$(reread_read_prompt "$file" ' again, even though you read it before')"

  reread_show_step_records 'the second Read, after a Bash append'
  show_log a "$REREAD_SHAPE_REFUSAL" 6
  show_pane a 'at the end' 14
  check 'the Bash command appended a line to the file' 'the file does not end with the appended line' \
    file_ends_with_line "$file" "$appended_line"
  check 'the changed file is a pass/changed in act' 'no active act pass/changed record for the second Read' \
    reread_step_has "$REREAD_CHANGED_PASS"
  check 'no record of the second Read is override_after_stub' 'the second Read was an override_after_stub' \
    reread_step_lacks "$REREAD_ANY_OVERRIDE"
  check 'the second Read is not a stub' 'the second Read was answered with a dedupe' \
    reread_step_lacks "$REREAD_ANY_STUB"
  check 'the second Read is not a tool error' \
    "the debug log shows the engine refusing the result ($REREAD_SHAPE_REFUSAL)" \
    reread_log_lacks a "$REREAD_SHAPE_REFUSAL"
  check 'the screen shows no failed Read and no shape refusal' 'the pane shows a failed Read' \
    reread_pane_lacks a "$REREAD_SHAPE_REFUSAL|$REREAD_FAILED_READ"
}

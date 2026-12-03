#!/usr/bin/env bash
# #246: an Edit right after a stub. The stub is Read's `text` result (content = one note line,
# totalLines 1); the engine may record that as the file's read state. In act mode, one session
# (a) reads a 120-line file twice (the second is a stub) and Edits it with an old_string taken from the
# file's real contents, then (b) reads another file twice, reads it a third time (the override) and
# Edits it (the third Read is logged, not judged). Both Edits must be applied to the real file and not refused as an unread file.

REREAD_STUB_ACT='.action == "dedupe" and .trigger_values.reason == "exact_repeat"
  and .mode == "active" and .trigger_values.effective_mode == "act"'
REREAD_EDIT_REFUSALS='has not been read|does not match its output shape|Read 1 file · 1 failed|String to replace not found'

reread_make_long_file() {
  local file=$1 number
  : >"$file"
  for number in $(seq 1 120); do
    printf 'line %d of the 120-line file, kept long enough to outweigh a stub\n' "$number" >>"$file"
  done
}

# reread_edited_only <file> <old> <new>: the file has 120 lines and the one line changed.
reread_edited_only() {
  local file=$1 new=$2
  [[ $(wc -l <"$file") -eq 120 ]] && grep -q "^$new" "$file"
}

scenario_run() {
  local first="$LIVE_RUN/probe/first.txt" second="$LIVE_RUN/probe/second.txt"
  mkdir -p -- "$LIVE_RUN/probe"
  reread_make_long_file "$first"
  reread_make_long_file "$second"
  reread_prepare act
  reread_start a

  reread_step a "$(reread_read_prompt "$first" '')"
  reread_step a "$(reread_read_prompt "$first" ' again, even though you read it before')"
  check 'a: the repeat is a stub' 'no active act dedupe/exact_repeat record' \
    reread_step_has "$REREAD_STUB_ACT"
  reread_step a "Call the Edit tool on $first to replace 'line 40 of the 120-line file' with \
'line forty of the 120-line file'. Reply with only: done"
  show_pane a 'after the Edit following a stub' 14
  check 'a: the Edit after a stub was applied to the real file, 120 lines kept' \
    'the file does not hold the edited line, or changed length' \
    reread_edited_only "$first" 'line forty of the 120-line file'
  check 'a: no refusal on screen' 'the pane shows a refusal' reread_pane_lacks a "$REREAD_EDIT_REFUSALS"

  reread_step a "$(reread_read_prompt "$second" '')"
  reread_step a "$(reread_read_prompt "$second" ' again, even though you read it before')"
  reread_step a "$(reread_read_prompt "$second" '. The last result said the file is unchanged, but you need its contents again')"
  # Not a check: on a 120-line file in act mode the model answers the third prompt with a range Read, so
  # whether an override record appears is the model's choice. ask-mode-core-steps checks the override.
  reread_show_step_records 'the third Read (an override when the model repeats the same request)'
  reread_step a "Call the Edit tool on $second to replace 'line 60 of the 120-line file' with \
'line sixty of the 120-line file'. Reply with only: done"
  show_pane a 'after the Edit following an override' 14
  check 'b: the Edit after stub + override was applied, 120 lines kept' \
    'the file does not hold the edited line, or changed length' \
    reread_edited_only "$second" 'line sixty of the 120-line file'
  check 'b: no refusal on screen' 'the pane shows a refusal' reread_pane_lacks a "$REREAD_EDIT_REFUSALS"
}

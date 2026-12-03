#!/usr/bin/env bash
# #249: a range inside a file already read in full is answered with a stub when the stub is smaller.
# One session reads a 120-line file in full, then reads offset 10, limit 60 (lines 10 to 69). The
# record is dedupe/inside_full_read with range_kind subrange and 60 lines, and the Read is not a tool error.

REREAD_SHAPE_REFUSAL='does not match its output shape'
REREAD_FAILED_READ='Read 1 file · 1 failed'
REREAD_SUBRANGE_STUB='.action == "dedupe" and .trigger_values.reason == "inside_full_read"
  and .trigger_values.range_kind == "subrange" and .trigger_values.lines == 60
  and .mode == "active" and .trigger_values.effective_mode == "act"'
REREAD_RANGE_REQUEST=' with offset 10 and limit 60, which is inside the file you already read in full'

# reread_log_lacks <name> <regex>: the debug log can be read and has no match.
reread_log_lacks() { [[ -f "$(debug_log_of "$1")" ]] && ! log_has "$1" "$2"; }

scenario_run() {
  local file="$LIVE_RUN/probe/long.txt"
  mkdir -p -- "$LIVE_RUN/probe"
  reread_make_long_file "$file"
  reread_prepare act
  reread_start a

  reread_step a "$(reread_read_prompt "$file" '')"
  reread_step a "$(reread_read_prompt "$file" "$REREAD_RANGE_REQUEST")"

  reread_show_step_records 'the ranged Read'
  show_log a "$REREAD_SHAPE_REFUSAL" 6
  show_pane a 'at the end' 14
  check 'the range is a dedupe/inside_full_read subrange of 60 lines in act' \
    'no active act dedupe/inside_full_read subrange record with 60 lines' \
    reread_step_has "$REREAD_SUBRANGE_STUB"
  check 'the ranged Read is not a tool error' \
    "the debug log shows the engine refusing the result ($REREAD_SHAPE_REFUSAL)" \
    reread_log_lacks a "$REREAD_SHAPE_REFUSAL"
  check 'the screen shows no failed Read and no shape refusal' 'the pane shows a failed Read' \
    reread_pane_lacks a "$REREAD_SHAPE_REFUSAL|$REREAD_FAILED_READ"
}

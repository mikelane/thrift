# Changelog

## [0.5.0](https://github.com/mikelane/thrift/compare/handoff-v0.4.0...handoff-v0.5.0) (2026-11-30)


### Features

* **handoff:** add the next-task seam on $.thrift ([#239](https://github.com/mikelane/thrift/issues/239)) ([8dd3907](https://github.com/mikelane/thrift/commit/8dd39070ded590d1b55a7bd0cfe39d552ccd7c80))

## [0.4.0](https://github.com/mikelane/thrift/compare/handoff-v0.3.8...handoff-v0.4.0) (2026-11-29)


### Features

* **handoff:** add $.thrift.advise concurrency advisor ([#235](https://github.com/mikelane/thrift/issues/235)) ([eaa1d5a](https://github.com/mikelane/thrift/commit/eaa1d5a5578494000b01433c9efc9cd8d0c54def))

## [0.3.8](https://github.com/mikelane/thrift/compare/handoff-v0.3.7...handoff-v0.3.8) (2026-11-26)


### Bug Fixes

* drop the plugin name from debug lines, which the engine already adds ([#203](https://github.com/mikelane/thrift/issues/203)) ([9d47a4e](https://github.com/mikelane/thrift/commit/9d47a4e391d9699221051395a45b6d5d594b7207))

## [0.3.7](https://github.com/mikelane/thrift/compare/handoff-v0.3.6...handoff-v0.3.7) (2026-11-26)


### Bug Fixes

* **handoff:** bound the held /resume replay wait and count only a changed session as moved ([#197](https://github.com/mikelane/thrift/issues/197)) ([4ea3a0f](https://github.com/mikelane/thrift/commit/4ea3a0fb48a104472545de2d6fa84aaa6bd2b070))

## [0.3.6](https://github.com/mikelane/thrift/compare/handoff-v0.3.5...handoff-v0.3.6) (2026-11-26)


### Bug Fixes

* **handoff:** tell the model a carried scheduled prompt is the person's own task ([#194](https://github.com/mikelane/thrift/issues/194)) ([13290a4](https://github.com/mikelane/thrift/commit/13290a474be15bc63baa70179db09d4673276409))

## [0.3.5](https://github.com/mikelane/thrift/compare/handoff-v0.3.4...handoff-v0.3.5) (2026-11-26)


### Bug Fixes

* **handoff:** wait for a person's running /clear before delivering the note ([#192](https://github.com/mikelane/thrift/issues/192)) ([35810be](https://github.com/mikelane/thrift/commit/35810bed5f034644a36714ad5128cced974866e2))

## [0.3.4](https://github.com/mikelane/thrift/compare/handoff-v0.3.3...handoff-v0.3.4) (2026-11-25)


### Bug Fixes

* **handoff:** keep the handoff's clear out of a session the person resumed ([#188](https://github.com/mikelane/thrift/issues/188)) ([464c23c](https://github.com/mikelane/thrift/commit/464c23c2bb6f4ab0f6eb4d14bac4e0f589f933dd))

## [0.3.3](https://github.com/mikelane/thrift/compare/handoff-v0.3.2...handoff-v0.3.3) (2026-11-23)


### Bug Fixes

* **handoff:** settle a /clear or /resume that races a handoff ([#179](https://github.com/mikelane/thrift/issues/179)) ([b0524ec](https://github.com/mikelane/thrift/commit/b0524ec2433fd5882aae9376adda4240758ebc5d))

## [0.3.2](https://github.com/mikelane/thrift/compare/handoff-v0.3.1...handoff-v0.3.2) (2026-11-16)


### Bug Fixes

* **handoff:** anchor the post-compaction backoff on measured context ([#142](https://github.com/mikelane/thrift/issues/142)) ([569abd5](https://github.com/mikelane/thrift/commit/569abd56f17a265f9a42887b5180fc4768459212))

## [0.3.1](https://github.com/mikelane/thrift/compare/handoff-v0.3.0...handoff-v0.3.1) (2026-10-27)


### Bug Fixes

* **handoff:** trust newer Claude Code releases, drop the startup notice ([#126](https://github.com/mikelane/thrift/issues/126)) ([60fca00](https://github.com/mikelane/thrift/commit/60fca003001430b20779882f5e4a7af0a31972d9))

## [0.3.0](https://github.com/mikelane/thrift/compare/handoff-v0.2.0...handoff-v0.3.0) (2026-10-18)


### Features

* **handoff:** continue on the note after a mid-work handoff ([#105](https://github.com/mikelane/thrift/issues/105)) ([6976e7a](https://github.com/mikelane/thrift/commit/6976e7af0992e5e210a255176e84e68b7006e83e))

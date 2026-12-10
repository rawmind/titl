#!/bin/bash
set -euo pipefail

from=$1
to=$2

without_own_version() {
  git show "$1" | awk '/^name = "titl"$/ { own = 1 } own && /^version = / { own = 0; next } { print }'
}

helper() {
  git ls-tree -r "$1" -- helper .cargo | awk -F '\t' '$2 !~ /^helper\/Cargo\.(toml|lock)$/'
  without_own_version "$1:helper/Cargo.toml"
  without_own_version "$1:helper/Cargo.lock"
}

before=$(helper "$from")
after=$(helper "$to")
if [ "$before" = "$after" ]; then echo unchanged; else echo changed; fi

#!/bin/sh
set -eu

root_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

node "$root_dir/embed-documentation.mjs"

package_plugin() {
  package_id=$1
  package_dir="$root_dir/$package_id"
  output_file="$root_dir/$package_id.vetra-plugin"
  temporary_file="$root_dir/.$package_id.vetra-plugin.tmp"
  rm -f "$temporary_file"
  (
    cd "$package_dir"
    find manifest.json README.md docs assets web backend LICENSE -type f 2>/dev/null | LC_ALL=C sort | zip -X -q "$temporary_file" -@
  )
  mv "$temporary_file" "$output_file"
}

package_ids=$(node -p 'Object.keys(require(process.argv[1])).join("\n")' "$root_dir/desktop-protocols.json")
for package_id in $package_ids; do
  package_plugin "$package_id"
done

for archive in "$root_dir"/*.vetra-plugin; do
  name=${archive##*/}
  if ! printf '%s\n' "$package_ids" | grep -Fxq -- "${name%.vetra-plugin}"; then
    rm -f "$archive"
  fi
done

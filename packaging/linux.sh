#!/usr/bin/env bash
set -euo pipefail

version=${1:?Pass the AgentDock version}
appimagetool=${2:?Pass the path to the appimagetool AppImage}
repo=$(cd -- "$(dirname -- "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
dist="$repo/dist"
deb="$work/deb"
appdir="$work/AgentDock.AppDir"
simple_name=agentdock

mkdir -p "$dist" "$deb/DEBIAN"
install -Dm755 "$repo/backend/target/release/agentdock" "$deb/usr/bin/agentdock"
install -Dm644 "$repo/packaging/agentdock.desktop" "$deb/usr/share/applications/agentdock.desktop"
install -Dm644 "$repo/packaging/agentdock.png" "$deb/usr/share/icons/hicolor/256x256/apps/agentdock.png"
install -Dm644 "$repo/LICENSE" "$deb/usr/share/doc/agentdock/copyright"
cat > "$deb/DEBIAN/control" <<EOF
Package: $simple_name
Version: $version
Architecture: amd64
Maintainer: meradarius299
Section: devel
Priority: optional
Depends: libc6 (>= 2.35), libgcc-s1, libstdc++6, git, xdg-utils
Homepage: https://github.com/meradarius299/AgentDock-IDE
Description: Local coding-agent workspace with Git diff review
 Run coding agents on files in a local Git repository and approve their diffs.
EOF
dpkg-deb --root-owner-group --build "$deb" "$dist/agentdock-linux-amd64.deb"

mkdir -p "$appdir"
cp -a "$deb/usr" "$appdir/"
ln -s usr/share/icons/hicolor/256x256/apps/agentdock.png "$appdir/agentdock.png"
ln -s agentdock.png "$appdir/.DirIcon"
ln -s usr/share/applications/agentdock.desktop "$appdir/agentdock.desktop"
cat > "$appdir/AppRun" <<'EOF'
#!/bin/sh
here=$(dirname -- "$0")
exec "$here/usr/bin/agentdock" --open "$@"
EOF
chmod +x "$appdir/AppRun"

# Reuse the pinned tool's runtime so the build needs no second runtime download.
runtime_size=$("$appimagetool" --appimage-offset)
head -c "$runtime_size" "$appimagetool" > "$work/runtime"
ARCH=x86_64 "$appimagetool" --appimage-extract-and-run --no-appstream \
  --runtime-file "$work/runtime" "$appdir" "$dist/AgentDock-linux-x86_64.AppImage"

rpmbuild -bb --define "_topdir $work/rpmbuild" --define "project_dir $repo" \
  --define "agentdock_version $version" "$repo/packaging/agentdock.spec"
install -m644 "$work/rpmbuild/RPMS/x86_64/agentdock-$version-1.x86_64.rpm" \
  "$dist/agentdock-$version-1.x86_64.rpm"

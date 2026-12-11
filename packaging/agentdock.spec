Name:           agentdock
Version:        %{agentdock_version}
Release:        1
Summary:        Local coding-agent workspace with Git diff review
License:        MIT
URL:            https://github.com/meradarius299/AgentDock-IDE
Requires:       git, xdg-utils
ExclusiveArch:  x86_64

%global debug_package %{nil}
%global _build_id_links none

%description
Run coding agents on files in a local Git repository and approve their diffs.

%install
install -Dm755 "%{project_dir}/backend/target/release/agentdock" "%{buildroot}%{_bindir}/agentdock"
install -Dm644 "%{project_dir}/packaging/agentdock.desktop" "%{buildroot}%{_datadir}/applications/agentdock.desktop"
install -Dm644 "%{project_dir}/packaging/agentdock.png" "%{buildroot}%{_datadir}/icons/hicolor/256x256/apps/agentdock.png"
install -Dm644 "%{project_dir}/LICENSE" "%{buildroot}%{_datadir}/licenses/agentdock/LICENSE"

%files
%{_bindir}/agentdock
%{_datadir}/applications/agentdock.desktop
%{_datadir}/icons/hicolor/256x256/apps/agentdock.png
%license %{_datadir}/licenses/agentdock/LICENSE

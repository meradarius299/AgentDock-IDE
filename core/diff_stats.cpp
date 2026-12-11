#include <cstddef>
#include <string_view>

extern "C" void agentdock_count_changes(
    const char* data, std::size_t length, std::size_t* added, std::size_t* removed
) {
    std::string_view remaining(data, length);
    bool in_hunk = false;
    *added = 0;
    *removed = 0;

    while (!remaining.empty()) {
        const auto newline = remaining.find('\n');
        const auto line = remaining.substr(0, newline);
        if (line.starts_with("diff --git ")) {
            in_hunk = false;
        } else if (line.starts_with("@@ ")) {
            in_hunk = true;
        } else if (in_hunk && line.starts_with('+')) {
            ++*added;
        } else if (in_hunk && line.starts_with('-')) {
            ++*removed;
        }

        if (newline == std::string_view::npos) {
            break;
        }
        remaining.remove_prefix(newline + 1);
    }
}

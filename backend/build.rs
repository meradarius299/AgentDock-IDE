fn main() {
    println!("cargo:rerun-if-changed=../core/diff_stats.cpp");
    cc::Build::new()
        .cpp(true)
        .std("c++23")
        .file("../core/diff_stats.cpp")
        .compile("agentdock_core");
}

fn main() {
    println!("cargo:rerun-if-changed=../core/diff_stats.cpp");
    let standard = if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        "c++latest"
    } else {
        "c++23"
    };
    cc::Build::new()
        .cpp(true)
        .std(standard)
        .file("../core/diff_stats.cpp")
        .compile("agentdock_core");
}

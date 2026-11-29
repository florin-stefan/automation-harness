import Foundation

struct LocalRun {
    let status: Int32
    let log: String
    let report: String
    let folder: URL
}

struct Runner {
    let resources: URL
    let support: URL
    let fm = FileManager.default

    func process(_ tool: URL, _ args: [String], at cwd: URL, env: [String:String]) throws -> (Int32, String) {
        let task = Process()
        task.executableURL = tool
        task.currentDirectoryURL = cwd
        task.arguments = args
        task.environment = env
        let pipe = Pipe()
        task.standardOutput = pipe
        task.standardError = pipe
        try task.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        return (task.terminationStatus, String(decoding: data.suffix(32000), as: UTF8.self))
    }

    func runtime() throws -> URL {
        let id = try String(contentsOf: resources.appendingPathComponent("runtime-id"), encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let target = support.appendingPathComponent("runtime-" + id)
        if fm.fileExists(atPath: target.path) { return target }
        try fm.createDirectory(at: support, withIntermediateDirectories: true)
        let temp = support.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: temp, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: temp) }
        let unpack = try process(URL(fileURLWithPath:"/usr/bin/tar"),
            ["-xf", resources.appendingPathComponent("runtime.tgz").path, "-C", temp.path], at: support, env: [:])
        guard unpack.0 == 0 else { throw HarnessError("Could not prepare bundled browser. " + unpack.1) }
        do { try fm.moveItem(at: temp, to: target) }
        catch { if !fm.fileExists(atPath: target.path) { throw error } }
        return target
    }

    private func zapRuntime() throws -> URL {
        let target = support.appendingPathComponent("zap-2.17.0-java21.0.13")
        if fm.fileExists(atPath: target.path) { return target }
        let staging = support.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: staging, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: staging) }
        let zap = resources.appendingPathComponent("ZAP_2.17.0_Crossplatform.zip")
        let java = resources.appendingPathComponent("OpenJDK21U-jre_aarch64_mac_hotspot_21.0.13_9.tar.gz")
        let unzip = try process(URL(fileURLWithPath: "/usr/bin/ditto"), ["-x", "-k", zap.path, staging.path], at: staging, env: [:])
        guard unzip.0 == 0 else { throw HarnessError("Could not unpack ZAP. " + unzip.1) }
        let untar = try process(URL(fileURLWithPath: "/usr/bin/tar"), ["-xf", java.path], at: staging, env: [:])
        guard untar.0 == 0 else { throw HarnessError("Could not unpack Java for ZAP. " + untar.1) }
        try fm.moveItem(at: staging.appendingPathComponent("ZAP_2.17.0"), to: staging.appendingPathComponent("app"))
        try fm.moveItem(at: staging.appendingPathComponent("jdk-21.0.13+9-jre"), to: staging.appendingPathComponent("jre"))
        do { try fm.moveItem(at: staging, to: target) }
        catch { if !fm.fileExists(atPath: target.path) { throw error } }
        return target
    }

    func run(project: URL, kind: ProjectKind, action: String, approvedSource: String? = nil) throws -> LocalRun {
        guard let title = kind.catalog(project)[action] else { throw HarnessError("Unknown check.") }
        let id = UUID()
        let startedAt = Date()
        let output = projectRuns(project).appendingPathComponent(id.uuidString)
        try fm.createDirectory(at: output, withIntermediateDirectories: true)
        let result: LocalRun
        do {
            result = try runCheck(project: project, kind: kind, action: action, approvedSource: approvedSource, output: output)
        } catch {
            result = LocalRun(status: -1, log: error.localizedDescription, report: "runner.log", folder: output)
        }
        try result.log.write(to: output.appendingPathComponent("runner.log"), atomically: true, encoding: .utf8)
        let outcome: RunRecord.Outcome = switch result.status {
        case 0: .passed
        case 1: .failed
        default: .error
        }
        let record = RunRecord(id: id, action: action, title: title, startedAt: startedAt, outcome: outcome, report: result.report)
        try JSONEncoder().encode(record).write(to: output.appendingPathComponent("run.json"), options: .atomic)
        return result
    }

    private func runCheck(project: URL, kind: ProjectKind, action: String, approvedSource: String?, output: URL) throws -> LocalRun {
        let rt = try runtime()
        var env = ["HOME":fm.homeDirectoryForCurrentUser.path, "PATH":rt.path + ":/usr/bin:/bin",
            "TMPDIR":NSTemporaryDirectory(), "PLAYWRIGHT_BROWSERS_PATH":rt.appendingPathComponent("browsers").path,
            "QA_DESKTOP_OUTPUT":output.path, "CI":"1", "LANG":"en_US.UTF-8"]
        let args: [String]
        var report = action == "k6-smoke" ? "k6-report.html" : "report.json"
        if action == "zap-passive" {
            report = "zap-report.html"
            env["QA_ZAP_HOME"] = try zapRuntime().path
        }
        let authored = ProjectKind.authoredName(action)
        if authored {
            let file = project.appendingPathComponent(action)
            guard try file.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true else { throw HarnessError("The selected test is a symbolic link.") }
            let bytes = try Data(contentsOf: file)
            if let approvedSource, bytes != Data(approvedSource.utf8) { throw HarnessError("The approved file changed. Review it again.") }
            try bytes.write(to: output.appendingPathComponent(action), options: .withoutOverwriting)
            report = "html/index.html"
        }
        switch kind {
        case .package(let pkg):
            if pkg.needsInstall && !fm.fileExists(atPath: project.appendingPathComponent("node_modules").path) && !fm.fileExists(atPath: project.appendingPathComponent(".pnp.cjs").path) {
                // Workspace installs may hoist dependencies into a parent directory.
                var ancestor = project.deletingLastPathComponent()
                while ancestor.path != "/" && !fm.fileExists(atPath: ancestor.appendingPathComponent("node_modules").path) { ancestor = ancestor.deletingLastPathComponent() }
                if ancestor.path == "/" { throw HarnessError("Install project dependencies with " + pkg.manager + " install, then run the check again.") }
            }
            env["PATH"] = [rt.path, "/opt/homebrew/bin", "/usr/local/bin", fm.homeDirectoryForCurrentUser.appendingPathComponent(".bun/bin").path, fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/pnpm").path, ProcessInfo.processInfo.environment["PATH"] ?? "/usr/bin:/bin"].joined(separator: ":")
            let nvm = fm.homeDirectoryForCurrentUser.appendingPathComponent(".nvm/versions/node")
            let versions = (try? fm.contentsOfDirectory(atPath: nvm.path)) ?? []
            for version in versions.sorted(by: { $0.compare($1, options: .numeric) == .orderedDescending }) {
                env["PATH", default: ""] += ":" + nvm.appendingPathComponent(version + "/bin").path
            }
            if !authored && pkg.start == nil && ["page","a11y"].contains(action) {
                args = [rt.appendingPathComponent("Example/qa/site.mjs").path, project.path, action, output.path]
                break
            }
            args = [rt.appendingPathComponent("Example/qa/package-run.mjs").path, action, pkg.manager, pkg.start ?? "", pkg.startBody, pkg.playwrightConfig ?? "", output.path]

        case .site where authored, .harness where authored:
            args = [rt.appendingPathComponent("Example/qa/package-run.mjs").path, action, "", "", "", "", output.path]
            if case .harness = kind { env["QA_PROFILE_PILOT"] = "1" }
        case .site: args = [rt.appendingPathComponent("Example/qa/site.mjs").path, project.path, action, output.path]
        case .harness:
            report = "good/html/index.html"
            guard fm.fileExists(atPath: project.appendingPathComponent("qa/node_modules/@playwright/test/cli.js").path) else {
                throw HarnessError("Project dependencies are missing. Run npm ci in the project's qa folder, or open the bundled example.")
            }
            args = [project.appendingPathComponent("qa/scripts/qa.mjs").path, "run", action]
        }
        let (status, log) = try process(rt.appendingPathComponent("node"), args, at: project, env: env)
        return LocalRun(status: status, log: log, report: report, folder: output)
    }
}

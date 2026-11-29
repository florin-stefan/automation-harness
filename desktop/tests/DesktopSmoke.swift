import Foundation

final class MockProvider: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let unauthorized = request.value(forHTTPHeaderField: "Authorization") == "Bearer invalid"
        let unsupported = request.value(forHTTPHeaderField: "Authorization") == "Bearer unexpected"
        let multiple = request.value(forHTTPHeaderField: "Authorization") == "Bearer multiple"
        var choice = unsupported ? "unrecognised" : (multiple ? "script.test:unit\na11y" : "a11y")
        if request.value(forHTTPHeaderField: "Authorization") == "Bearer k6" { choice = "k6-smoke" }
        if request.value(forHTTPHeaderField: "Authorization") == "Bearer zap" { choice = "zap-passive" }
        if request.value(forHTTPHeaderField: "Authorization") == "Bearer author" || request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture" {
            // URLSession may deliver the request body as a stream to URLProtocol.
            var data = request.httpBody ?? Data()
            if let stream = request.httpBodyStream {
                stream.open()
                defer { stream.close() }
                var chunk = [UInt8](repeating: 0, count: 4096)
                while true {
                    let n = stream.read(&chunk, maxLength: chunk.count)
                    if n <= 0 { break }
                    data.append(chunk, count: n)
                }
            }
            let body = try! JSONSerialization.jsonObject(with: data) as! [String:Any]
            if (body["instructions"] as! String).contains("Propose one") {
                let input = body["input"] as! String
                if request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture" {
                    precondition(input.contains("fixtures") && input.contains("account") && input.contains("playwright.config.ts"))
                    choice = #"{"title":"Private dashboard fixture","fixture":"fixtures/account","steps":[{"op":"visible","by":"role","role":"heading","name":"Private dashboard with fixture"}]}"#
                } else {
                    precondition(input.contains("index.html"))
                    choice = #"{"title":"Account heading appears","steps":[{"op":"visible","by":"role","role":"heading","name":"Account"}]}"#
                }
            } else { choice = "unsupported" }
        }
        let reply = try! JSONSerialization.data(withJSONObject: ["output":[["type":"message","content":[["type":"output_text","text":choice]]]]])
        let response = HTTPURLResponse(url: request.url!, statusCode: unauthorized ? 401 : 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: reply)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@main
struct DesktopSmoke {
    static func main() async throws {
        let fm = FileManager.default
        let temp = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: temp, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: temp) }
        let app = URL(fileURLWithPath: CommandLine.arguments[1])
        let engine = Runner(resources: app.appendingPathComponent("Contents/Resources"), support: temp.appendingPathComponent("support"))
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockProvider.self]
        let router = Router(session: URLSession(configuration: config))
        for key in ["invalid", "unexpected"] {
            do {
                _ = try await router.choose("Run a check", kind: .site, key: key)
                fatalError("Invalid response accepted")
            } catch let error as HarnessError {
                print("Rejected:", error.message)
            }
        }
        let action = try await router.choose("Check accessibility", kind: .site, key: "test")
        precondition(action == ["a11y"])
        let site = temp.appendingPathComponent("My site")
        try fm.createDirectory(at: site, withIntermediateDirectories: false)
        let index = site.appendingPathComponent("index.html")
        for valid in [true, false] {
            let label = valid ? #" aria-label="Name""# : ""
            try "<!doctype html><html lang='en'><title>Account</title><main><h1>Account</h1><input\(label)></main></html>".write(to: index, atomically: true, encoding: .utf8)
            let result = try engine.run(project: site, kind: ProjectKind.discover(site), action: action[0])
            print(result.log)
            guard valid ? result.status == 0 : result.status == 1 && result.log.contains("label") else { throw HarnessError("Unexpected site result") }
        }
        let missing = try await router.choose("Verify the Account heading", kind: .site, key: "author", project: site)
        precondition(missing.isEmpty)
        let draft = try await router.draft("Verify the Account heading", project: site, kind: .site, key: "author")
        precondition(draft.files.contains("index.html"))
        let testFile = site.appendingPathComponent(draft.filename)
        precondition(!fm.fileExists(atPath: testFile.path) && draft.diff.contains("+  await expect("))
        try draft.save()
        do { try draft.save(); fatalError("Replaced existing file") } catch {}
        let approved = try engine.run(project: site, kind: .site, action: draft.filename, approvedSource: draft.source)
        guard approved.status == 0 && fm.fileExists(atPath: approved.folder.appendingPathComponent(approved.report).path) else { throw HarnessError(approved.log) }
        try "<html><h1>Settings</h1></html>".write(to: index, atomically: true, encoding: .utf8)
        let regression = try engine.run(project: site, kind: .site, action: draft.filename)
        guard regression.status == 1 && regression.log.contains("toBeVisible") else { throw HarnessError(regression.log) }
        print("Authored spec passed on Account and caught the changed heading.")
        let reopened = Runner(resources: engine.resources, support: engine.support)
        let alias = temp.appendingPathComponent("Alias")
        try fm.createSymbolicLink(at: alias, withDestinationURL: site)
        let history = try reopened.history(for: alias)
        let attempts = history.filter { $0.action == draft.filename }
        precondition(attempts.map(\.outcome) == [.failed, .passed])
        precondition(reopened.evidence(for: attempts[0], project: alias).lastPathComponent == "index.html")
        let unrelated = try reopened.history(for: temp)
        precondition(unrelated.isEmpty)
        try "<html><h1>Account</h1></html>".write(to: index, atomically: true, encoding: .utf8)
        let rerun = try reopened.run(project: alias, kind: .site, action: attempts[0].action)
        let updated = try reopened.history(for: site).filter { $0.action == draft.filename }
        precondition(rerun.status == 0 && updated.map(\.outcome) == [.passed, .failed, .passed])
        print("Project history persisted across reopen and kept the failed attempt after rerun.")
        // Vite-like repositories often contain index.html alongside package.json.
        // Run a script and the home page check against the live server, then verify cleanup.
        let manifest = #"{"scripts":{"dev":"node server.cjs","test:unit":"node -e \"console.log('unit passed')\"","deploy":"exit 42"}}"#
        try manifest.write(to: site.appendingPathComponent("package.json"), atomically: true, encoding: .utf8)
        let server = """
        require('node:http').createServer((req,res) => {
          res.setHeader('Content-Type','text/html');
          res.end('<html lang="en"><title>Live app</title><main><h1>Live app</h1></main></html>');
        }).listen(process.env.PORT,'127.0.0.1');
        """
        try server.write(to: site.appendingPathComponent("server.cjs"), atomically: true, encoding: .utf8)
        let kind = try ProjectKind.discover(site)
        guard case .package(let pkg) = kind, pkg.start == "dev", kind.checks["script.test:unit"] != nil,
              kind.checks["script.deploy"] == nil else { throw HarnessError("Incorrect package discovery") }
        let liveRecipe = try JSONDecoder().decode(BrowserRecipe.self, from: Data(#"{"title":"Live app heading","steps":[{"op":"visible","by":"role","role":"heading","name":"Live app"}]}"#.utf8))
        let liveDraft = try liveRecipe.proposal(project: site, evidence: [], profile: false)
        try liveDraft.save()
        let liveRun = try engine.run(project: site, kind: kind, action: liveDraft.filename, approvedSource: liveDraft.source)
        guard liveRun.status == 0 else { throw HarnessError(liveRun.log) }
        let actions = try await router.choose("Run unit tests and accessibility", kind: kind, key: "multiple")
        precondition(actions == ["script.test:unit", "a11y"])
        let unit = try engine.run(project: site, kind: kind, action: "script.test:unit")
        guard unit.status == 0 && unit.log.contains("unit passed") else { throw HarnessError(unit.log) }
        let selected = try await router.choose("Scan the running app for accessibility issues", kind: kind, key: "test")
        let web = try engine.run(project: site, kind: kind, action: selected[0])
        print(web.log)
        guard web.status == 0 else { throw HarnessError(web.log) }
        struct PageReport: Decodable { var title: String; var target: URL }
        let data = try Data(contentsOf: web.folder.appendingPathComponent(web.report))
        let live = try JSONDecoder().decode(PageReport.self, from: data)
        guard live.title == "Live app" else { throw HarnessError("Checked static HTML instead of dev server") }
        do {
            _ = try await URLSession.shared.data(from: live.target)
            throw HarnessError("Server survived run")
        } catch is URLError {}
        let performance = try await router.choose("Run a k6 smoke check on my local dev server", kind: kind, key: "k6")
        precondition(performance == ["k6-smoke"])
        let performanceAction = performance[0]
        struct PerformanceSummary: Decodable {
            let target: URL
            let requests: Int
            let outcome: String
        }
        for unhealthy in [false, true] {
            let source = unhealthy ? server.replacingOccurrences(of: "res.setHeader", with: "res.statusCode = 503; res.setHeader") : server
            try source.write(to: site.appendingPathComponent("server.cjs"), atomically: true, encoding: .utf8)
            let result = try engine.run(project: site, kind: kind, action: performanceAction)
            print(result.log)
            let expected = unhealthy ? "Failed" : "Passed"
            guard result.status == (unhealthy ? 1 : 0) else { throw HarnessError(result.log) }
            let metrics = try Data(contentsOf: result.folder.appendingPathComponent("k6-summary.json"))
            let summary = try JSONDecoder().decode(PerformanceSummary.self, from: metrics)
            precondition(summary.requests == 5 && summary.outcome == expected)
            let record = try engine.history(for: site).first!
            let report = engine.evidence(for: record, project: site)
            precondition(record.action == performanceAction && record.outcome.rawValue == expected && report.lastPathComponent == "k6-report.html")
            let html = try String(contentsOf: report, encoding: .utf8)
            precondition(html.contains(expected) && html.contains("p95"))
            do {
                _ = try await URLSession.shared.data(from: summary.target)
                throw HarnessError("Performance dev server survived the check")
            } catch is URLError {}
        }
        print("k6 passed healthy traffic, failed HTTP 503, and saved both reports in history.")
        if CommandLine.arguments.count > 2 {
            let repo = URL(fileURLWithPath: CommandLine.arguments[2])
            let found = try ProjectKind.discover(repo)
            for action in ["script.test:unit", "page", "playwright"] {
                let result = try engine.run(project: repo, kind: found, action: action)
                print(result.log)
                guard result.status == 0 else { throw HarnessError("External project failed " + action) }
            }
            let zap = try await router.choose("Run our local Playwright tests through ZAP passively", kind: found, key: "zap")
            precondition(zap == ["zap-passive"])
            struct ZapResult: Decodable {
                struct Finding: Decodable { let rule: String }
                let status: String
                let findings: [Finding]
            }
            let passive = try engine.run(project: repo, kind: found, action: zap[0])
            print(passive.log)
            let findings = try JSONDecoder().decode(ZapResult.self, from: Data(contentsOf: passive.folder.appendingPathComponent("zap-findings.json")))
            let recorded = try engine.history(for: repo).first!
            guard passive.status == 0, findings.status == "Completed", findings.findings.contains(where: { $0.rule == "10038" }),
                  engine.evidence(for: recorded, project: repo).lastPathComponent == "zap-report.html" else { throw HarnessError(passive.log) }

            let offline = temp.appendingPathComponent("No traffic")
            try fm.createDirectory(at: offline, withIntermediateDirectories: false)
            try fm.createSymbolicLink(at: offline.appendingPathComponent("node_modules"), withDestinationURL: repo.appendingPathComponent("node_modules"))
            try "{}".write(to: offline.appendingPathComponent("package.json"), atomically: true, encoding: .utf8)
            try "module.exports = { testMatch: 'local.spec.cjs' };".write(to: offline.appendingPathComponent("playwright.config.cjs"), atomically: true, encoding: .utf8)
            try "require('@playwright/test').test('no network', () => {});".write(to: offline.appendingPathComponent("local.spec.cjs"), atomically: true, encoding: .utf8)
            let empty = try engine.run(project: offline, kind: ProjectKind.discover(offline), action: zap[0])
            let incomplete = try JSONDecoder().decode(ZapResult.self, from: Data(contentsOf: empty.folder.appendingPathComponent("zap-findings.json")))
            guard empty.status == 2, incomplete.status == "Incomplete", incomplete.findings.isEmpty else {
                throw HarnessError(empty.log)
            }
            print("ZAP captured the missing CSP header, saved the report, and marked an empty capture incomplete.")

        }
        if CommandLine.arguments.count > 3 {
            let repo = URL(fileURLWithPath: CommandLine.arguments[3], isDirectory: true)
            let found = try ProjectKind.discover(repo)
            let draft = try await router.draft("Check the signed-in dashboard", project: repo, kind: found, key: "fixture")
            precondition(draft.diff.contains("fixtures") && draft.diff.contains("account"))
            try draft.save()
            defer { try? fm.removeItem(at: repo.appendingPathComponent(draft.filename)) }
            let result = try engine.run(project: repo, kind: found, action: draft.filename, approvedSource: draft.source)
            print(result.log)
            guard result.status == 0, result.log.contains("[setup]"), result.log.contains("[signed-in]"),
                  !result.log.contains("[guest]"),
                  fm.fileExists(atPath: result.folder.appendingPathComponent(result.report).path) else {
                throw HarnessError("Authenticated authoring failed: " + result.log)
            }
        }
        let demo = try engine.runtime().appendingPathComponent("Example")
        let profileRecipe = try JSONDecoder().decode(BrowserRecipe.self, from: Data(#"{"title":"Editing shows seeded display name","steps":[{"op":"click","by":"role","role":"button","name":"Edit profile"},{"op":"value","by":"label","name":"Display name","value":"Before"}]}"#.utf8))
        let profileDraft = try profileRecipe.proposal(project: demo, evidence: [], profile: true)
        try profileDraft.save()
        let profileRun = try engine.run(project: demo, kind: .harness, action: profileDraft.filename, approvedSource: profileDraft.source)
        guard profileRun.status == 0 else { throw HarnessError(profileRun.log) }
        let pilot = try engine.run(project: demo, kind: ProjectKind.discover(demo), action: "pr")
        print(pilot.log)
        guard pilot.status == 0, fm.fileExists(atPath: pilot.folder.appendingPathComponent("good/html/index.html").path) else { throw HarnessError("Example failed") }
    }
}

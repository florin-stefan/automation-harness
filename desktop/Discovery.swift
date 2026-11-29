import Foundation

struct WebPackage {
    let manager: String
    let start: String?
    let startBody: String
    let scripts: [String: String]
    let playwrightConfig: String?
    let needsInstall: Bool
    let staticEntry: Bool

    static func discover(_ folder: URL) throws -> WebPackage? {
        let fm = FileManager.default
        func exists(_ file: String) -> Bool { fm.fileExists(atPath: folder.appendingPathComponent(file).path) }
        guard exists("package.json") else { return nil }
        struct Manifest: Decodable {
            var scripts: [String: String]?
            var packageManager: String?
            var dependencies: [String: String]?
            var devDependencies: [String: String]?
        }
        let pkg: Manifest
        do { pkg = try JSONDecoder().decode(Manifest.self, from: Data(contentsOf: folder.appendingPathComponent("package.json"))) }
        catch { throw HarnessError("Could not read package.json in \(folder.lastPathComponent). Check that it contains valid package metadata.") }
        let scripts = pkg.scripts ?? [:]
        let start = ["dev", "start", "serve"].first { scripts[$0]?.isEmpty == false }
        let locks = [("pnpm-lock.yaml","pnpm"), ("yarn.lock","yarn"), ("bun.lock","bun"), ("bun.lockb","bun"), ("package-lock.json","npm")]
        var manager = pkg.packageManager?.components(separatedBy: "@").first ?? locks.first(where: { exists($0.0) })?.1 ?? "npm"
        if pkg.packageManager == nil && !locks.contains(where: { exists($0.0) }) {
            var parent = folder.deletingLastPathComponent()
            while parent.path != "/" {
                let manifestURL = parent.appendingPathComponent("package.json")
                let parentData = try? Data(contentsOf: manifestURL)
                let metadata = parentData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String:Any] }
                if metadata?["workspaces"] != nil || fm.fileExists(atPath: parent.appendingPathComponent("pnpm-workspace.yaml").path) {
                    manager = (metadata?["packageManager"] as? String)?.components(separatedBy: "@").first
                        ?? locks.first { fm.fileExists(atPath: parent.appendingPathComponent($0.0).path) }?.1 ?? "npm"
                    break
                }
                parent = parent.deletingLastPathComponent()
            }
        }
        let known = Set(["test","lint","typecheck","type-check","check","test:unit","test:integration","test:e2e","e2e","test:api","test:ui","test:a11y","test:smoke","test:ci","check:types"])
        let checks = scripts.filter { name, body in
            let parts = name.split(separator: ":")
            let namedCheck = name.range(of: #"^(test|check|lint)(?::[a-zA-Z0-9_-]+)+$"#, options: .regularExpression) != nil
            let interactive = parts.contains { ["watch", "interactive", "fix", "update", "ui"].contains($0.lowercased()) } && name != "test:ui"
            return (known.contains(name) || namedCheck) && !interactive && !body.isEmpty && !body.contains("no test specified")
        }
        let config = ["ts","js","mts","mjs","cts","cjs"].map { "playwright.config." + $0 }.first(where: exists)
        guard start != nil || !checks.isEmpty || config != nil else { return nil }
        guard ["npm","pnpm","yarn","bun"].contains(manager) else { throw HarnessError("Unsupported package manager: " + manager) }
        return WebPackage(manager: manager, start: start, startBody: start.flatMap { scripts[$0] } ?? "",
                          scripts: checks, playwrightConfig: config,
                          needsInstall: !(pkg.dependencies ?? [:]).isEmpty || !(pkg.devDependencies ?? [:]).isEmpty, staticEntry: exists("index.html"))
    }

    var checks: [String:String] {
        var menu = Dictionary(uniqueKeysWithValues: scripts.keys.map { ("script." + $0, manager + " run " + $0) })
        if let config = playwrightConfig {
            menu["playwright"] = "Playwright tests · " + config
            menu["zap-passive"] = "ZAP passive check · observe local Playwright traffic"
        }
        if start != nil || staticEntry {
            menu["page"] = "Home page loads and has visible text"
            menu["a11y"] = "Home page accessibility scan"
        }
        if start != nil { menu["k6-smoke"] = "k6 performance smoke · five GET requests to the local home page" }
        return menu
    }

    var details: String {
        guard let start else { return "Package manager: \(manager) · Project checks use their own setup." }
        return "Start: \(manager) run \(start)  ·  \(startBody)\nHome page checks start a temporary local server."
    }
}

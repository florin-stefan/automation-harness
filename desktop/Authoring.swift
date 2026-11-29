import Foundation
import CryptoKit

// Send UI evidence from source files, rather than complete files or configuration values.
struct FixtureHint: Codable {
    let example: String
    let module: String
}

struct UIEvidence: Codable {
    let file: String
    let fragments: [String]

    static func inspect(_ project: URL, request: String) throws -> (ui: [Self], fixtures: [FixtureHint]) {
        let fm = FileManager.default
        let root = project.standardizedFileURL.resolvingSymlinksInPath()
        let skip: Set<String> = ["node_modules","artifacts","build","dist","vendor","coverage","Pods","test-results","playwright-report"]
        let keys: [URLResourceKey] = [.isDirectoryKey,.isSymbolicLinkKey,.isRegularFileKey,.fileSizeKey]
        guard let files = fm.enumerator(at: root, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles,.skipsPackageDescendants]) else {
            throw HarnessError("Could not inspect this folder.")
        }
        let pattern = try NSRegularExpression(pattern: #"(?i)(?:<(?:button|label|input|a|h[1-6]|option|dialog|form|select|textarea|p|span|title|strong|div)\b[^>\n]{0,180}>[^<\n]{0,100}|(?:test|it)\(\s*['"][^'"\n]{1,120}['"]|(?:getBy(?:Role|Label|Text|TestId)|toHaveText|toHaveValue)\([^\n)]{1,130}\)|(?:path|href)\s*[:=]\s*["']/[a-z0-9/_-]{0,100}["'])"#)
        let fixtureImport = try NSRegularExpression(pattern: #"import\s*\{\s*(?:[\w, ]*,\s*)?test(?:\s*,[\w, ]*)?\s*\}\s*from\s*['"](\.{1,2}/[a-zA-Z0-9._/-]+)['"]"#)
        var fixtures: [FixtureHint] = []
        let terms = Set(request.lowercased().split { !$0.isLetter }.filter { $0.count > 2 }.map(String.init))
        var results: [(Int, Self)] = []
        var inspected = 0
        for case let url as URL in files {
            guard let attrs = try? url.resourceValues(forKeys: Set(keys)), attrs.isSymbolicLink != true,
                  !skip.contains(url.lastPathComponent), files.level <= 9 else { files.skipDescendants(); continue }
            guard attrs.isRegularFile == true, (attrs.fileSize ?? .max) < 350_000,
                  ["html","tsx","jsx","ts","js","vue","svelte","mjs","cjs","astro"].contains(url.pathExtension.lowercased()) else { continue }
            inspected += 1
            if inspected > 1500 { break }
            guard let code = try? String(contentsOf: url, encoding: .utf8) else { continue }
            let ns = code as NSString
            let file = url.pathComponents.suffix(files.level).joined(separator: "/")
            if (file.contains(".spec.") || file.contains(".test.")), fixtures.count < 12,
               let match = fixtureImport.firstMatch(in: code, range: NSRange(location: 0, length: ns.length)) {
                let imported = ns.substring(with: match.range(at: 1))
                let module = url.deletingLastPathComponent().appendingPathComponent(imported).standardizedFileURL.resolvingSymlinksInPath()
                let prefix = root.path + "/"
                if module.path.hasPrefix(prefix) {
                    let relative = String(module.path.dropFirst(prefix.count))
                    if !fixtures.contains(where: { $0.module == relative }),
                       ["", ".ts", ".js", ".mts", ".cts", "/index.ts", "/index.js"].contains(where: {
                           fm.fileExists(atPath: module.path + $0)
                       }) {
                        fixtures.append(FixtureHint(example: file, module: relative))
                    }
                }
            }
            let matches = pattern.matches(in: code, range: NSRange(location: 0, length: ns.length))
            var seen = Set<String>()
            let fragments = matches.map { ns.substring(with: $0.range) }
                .filter { fragment in
                    let lower = fragment.lowercased()
                    return !["password","token","secret","api_key","authorization","type=\"hidden\"","value="].contains(where: lower.contains) && seen.insert(fragment).inserted
                }.sorted { score($0, terms) > score($1, terms) }.prefix(18)
            if !fragments.isEmpty {
                let evidence = Self(file: file, fragments: Array(fragments))
                results.append((score(file + " " + fragments.joined(separator: " "), terms), evidence))
            }
        }
        let selected = results.sorted { $0.0 == $1.0 ? $0.1.file < $1.1.file : $0.0 > $1.0 }.prefix(10).map(\.1)
        return (selected, fixtures)
    }
    private static func score(_ text: String, _ terms: Set<String>) -> Int {
        let lower = text.lowercased()
        return terms.filter(lower.contains).count
    }
}

struct Proposal: Identifiable {
    let id = UUID()
    let project: URL
    let filename: String
    let source: String
    let files: [String]
    let setup: String?
    var diff: String {
        let lines = source.dropLast().components(separatedBy: "\n")
        return "--- /dev/null\n+++ b/\(filename)\n@@ -0,0 +1,\(lines.count) @@\n" + lines.map { "+" + $0 }.joined(separator: "\n")
    }
    func save() throws {
        // A competing creation, including a symlink at this name, must never overwrite a file.
        try Data(source.utf8).write(to: project.appendingPathComponent(filename), options: .withoutOverwriting)
    }
}

struct BrowserRecipe: Decodable {
    struct Step: Decodable { let op: String; let by: String?; let name: String?; let role: String?; let value: String? }
    let title: String
    let steps: [Step]
    let fixture: String?

    func proposal(project: URL, evidence: [UIEvidence], profile: Bool, config: String? = nil, fixtures: [FixtureHint] = []) throws -> Proposal {
        let invalid = HarnessError("The proposed test needs a supported browser interaction and a concrete final assertion. Refine the request.")
        guard !title.isEmpty, title.count <= 160, (1...18).contains(steps.count),
              let last = steps.last, ["visible","text","value","focused","hidden"].contains(last.op) else { throw invalid }
        func literal(_ string: String?) throws -> String {
            guard let s = string, !s.isEmpty, s.count <= 250, !s.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else { throw invalid }
            return String(decoding: try JSONEncoder().encode(s), as: UTF8.self)
        }
        var lines = ["const { test, expect } = require('@playwright/test');", ""]
        if let config {
            lines = ["// Runs with " + config + ".", "import { expect } from '@playwright/test';", "import { test } from '@playwright/test';", ""]
            if let fixture {
                guard let selected = fixtures.first(where: { $0.module == fixture }) else {
                    throw HarnessError("The proposed fixture could not be found in the repository.")
                }
                lines[2] = "import { test } from " + (try literal("./" + selected.module)) + ";"
            }
        } else if profile {
            lines += ["test.beforeEach(async ({ page }) => {", "  const seed = await page.request.post('/seed');", "  expect(seed.status()).toBe(201);",
                      "  const { id } = await seed.json();", "  const login = await page.request.post('/session', { data: { id } });", "  expect(login.ok()).toBeTruthy();", "});", ""]
        }
        lines += ["test(" + (try literal(title)) + ", async ({ page }) => {", "  await page.goto('/');"]
        if steps.first?.op == "goto" || fixture != nil { lines.removeLast() }
        for step in steps {
            if step.op == "reload" { lines.append("  await page.reload();"); continue }
            if step.op == "goto" {
                guard let route = step.value, route.range(of: #"^/(?:[a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]*$"#, options: .regularExpression) != nil else { throw invalid }
                lines.append("  await page.goto(" + (try literal(route)) + ");"); continue
            }
            if step.op == "key" {
                guard ["Tab","Escape","Enter","Shift+Tab","Space","ArrowDown","ArrowUp"].contains(step.value ?? "") else { throw invalid }
                lines.append("  await page.keyboard.press(" + (try literal(step.value)) + ");"); continue
            }
            let name = step.by == "role" && (step.name ?? "").isEmpty ? "\"\"" : try literal(step.name)
            let loc: String
            switch step.by {
            case "role":
                guard ["heading","button","link","textbox","dialog","checkbox","combobox","option","tab","status","alert","radio","menuitem"].contains(step.role ?? "") else { throw invalid }
                loc = "page.getByRole(" + (try literal(step.role)) + ", { name: " + name + ", exact: true })"
            case "label": loc = "page.getByLabel(" + name + ", { exact: true })"
            case "text": loc = "page.getByText(" + name + ", { exact: true })"
            case "testId": loc = "page.getByTestId(" + name + ")"
            default: throw invalid
            }
            let expression: String
            switch step.op {
            case "click": expression = loc + ".click()"
            case "fill": expression = loc + ".fill(" + (try literal(step.value)) + ")"
            case "visible": expression = "expect(" + loc + ").toBeVisible()"
            case "hidden": expression = "expect(" + loc + ").toBeHidden()"
            case "focused": expression = "expect(" + loc + ").toBeFocused()"
            case "value": expression = "expect(" + loc + ").toHaveValue(" + (try literal(step.value)) + ")"
            case "text": expression = "expect(" + loc + ").toHaveText(" + (try literal(step.value)) + ")"
            default: throw invalid
            }
            lines.append("  await " + expression + ";")
        }
        lines += ["});",""]
        let source = lines.joined(separator: "\n")
        let slug = title.lowercased().components(separatedBy: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyz0123456789").inverted).filter { !$0.isEmpty }.joined(separator:"-").prefix(50)
        let digest = SHA256.hash(data: Data(source.utf8)).prefix(4).map { String(format:"%02x",$0) }.joined()
        let suffix = config == nil ? "cjs" : "ts"
        let setup = config.map { name in
            fixture.map { "Playwright setup: " + name + " · Fixture: " + $0 } ?? "Playwright setup: " + name
        }
        return Proposal(project: project, filename: "qa-authored-\(slug)-\(digest).spec.\(suffix)", source: source, files: evidence.map(\.file), setup: setup)
    }
}

extension ProjectKind {
    func catalog(_ project: URL?) -> [String:String] {
        var result = checks
        guard let project, let entries = try? FileManager.default.contentsOfDirectory(atPath: project.path) else { return result }
        for file in entries where Self.authoredName(file) {
            result[file] = "Authored · " + String(file.dropFirst(12).components(separatedBy: ".spec.")[0].dropLast(9)).replacingOccurrences(of: "-", with: " ")
        }
        return result
    }
    static func authoredName(_ s: String) -> Bool {
        s.range(of: #"^qa-authored-[a-z0-9-]{0,50}-[a-f0-9]{8}\.spec\.(?:cjs|ts)$"#, options: .regularExpression) != nil
    }
}

import Foundation

struct SlashInvocation {
    let name: String
    let argument: String

    init?(_ input: String) {
        guard input.hasPrefix("/") else { return nil }
        let body = input.dropFirst()
        let nameEnd = body.firstIndex(where: \.isWhitespace) ?? body.endIndex
        name = String(body[..<nameEnd])
        argument = body[nameEnd...].trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func identifies(_ command: CheckCommand) -> Bool {
        name.caseInsensitiveCompare(command.name) == .orderedSame
    }
}

struct CheckCommand: Identifiable {
    let id: String
    let name: String
    let title: String
    let detail: String
    let icon: String
    var instructions: String? = nil

    var trigger: String { "/" + name }

    private static let argumentPlaceholder = "{{args}}"
    var requiresArgument: Bool { instructions?.contains(Self.argumentPlaceholder) == true }

    func request(argument: String) -> String? {
        guard let instructions else { return nil }
        if requiresArgument {
            guard !argument.isEmpty else { return nil }
            return instructions.replacingOccurrences(of: Self.argumentPlaceholder, with: argument)
        }
        return argument.isEmpty ? instructions : instructions + "\n\nCommand argument: " + argument
    }

    func matches(_ query: String) -> Bool {
        query.isEmpty || [name, title, detail].contains { $0.localizedCaseInsensitiveContains(query) }
    }
}

extension ProjectKind {
    func commands(for project: URL?) -> [CheckCommand] {
        catalog(project).map { id, description in
            var detail = description
            let entry: (String, String, String)
            switch id {
            case "pr": entry = ("test", "Run all checks", "checklist")
            case "smoke": entry = ("smoke", "Functional smoke", "bolt")
            case "ui": entry = ("ui", "Browser tests", "macwindow")
            case "api": entry = ("api", "API tests", "arrow.left.arrow.right")
            case "page": entry = ("page", "Page smoke", "globe")
            case "visual": entry = ("visual", "Visual comparison", "photo")
            case "a11y": entry = ("accessibility", "Accessibility", "accessibility")
            case "playwright":
                entry = ("playwright", "Playwright suite", "checklist")
                detail = "Runs the repository’s Playwright config, projects, and setup."
            case "k6-smoke":
                entry = ("performance", "Performance smoke", "gauge.with.dots.needle.33percent")
                detail = "Starts the local server and uses k6 to make five GET requests to /."
            case "zap-passive":
                entry = ("security", "Passive security", "shield")
                detail = "Runs Playwright through ZAP Safe Mode and reports captured localhost HTTP findings."
            default:
                if id.hasPrefix("script.") {
                    let script = String(id.dropFirst("script.".count))
                    entry = (script, script.replacingOccurrences(of: ":", with: " · "), "terminal")
                } else {
                    let stem = id.components(separatedBy: ".spec.")[0].dropFirst("qa-authored-".count)
                    entry = ("saved:" + stem, String(description.dropFirst("Authored · ".count)), "doc.text")
                }
            }
            return CheckCommand(id: id, name: entry.0, title: entry.1, detail: detail, icon: entry.2)
        }.sorted { lhs, rhs in
            let group = { (id: String) in ProjectKind.authoredName(id) ? 2 : id.hasPrefix("script.") ? 1 : 0 }
            return group(lhs.id) == group(rhs.id) ? lhs.name < rhs.name : group(lhs.id) < group(rhs.id)
        }
    }
}

struct SavedCommand: Codable, Identifiable {
    var id = UUID()
    var name: String
    var instructions: String
    var isLocal = false

    private enum CodingKeys: String, CodingKey { case id, name, instructions }

    static let filename = ".qa-harness-commands.json"
    static let namePattern = #"^[a-z][a-z0-9-]{0,39}$"#

    var command: CheckCommand {
        CheckCommand(id: id.uuidString, name: name, title: "Saved instructions",
                     detail: instructions, icon: "bookmark", instructions: instructions)
    }
}

extension Runner {
    private func localCommandsFile(for project: URL) -> URL {
        projectRuns(project).appendingPathComponent("commands.json")
    }

    private func repositoryCommandsFile(for project: URL) -> URL {
        project.appendingPathComponent(SavedCommand.filename)
    }

    private func readCommands(_ url: URL) throws -> [SavedCommand] {
        do {
            let values = try url.resourceValues(forKeys: [.isSymbolicLinkKey, .isRegularFileKey])
            guard values.isSymbolicLink != true, values.isRegularFile == true else {
                throw HarnessError(url.lastPathComponent + " must be a regular file.")
            }
            let commands = try JSONDecoder().decode([SavedCommand].self, from: Data(contentsOf: url))
            guard Set(commands.map(\.id)).count == commands.count, Set(commands.map(\.name)).count == commands.count,
                  commands.allSatisfy({ command in
                      command.name.range(of: SavedCommand.namePattern, options: .regularExpression) != nil
                      && !command.instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                  }) else { throw HarnessError("Invalid or duplicate entries in " + url.lastPathComponent + ".") }
            return commands
        } catch let error as NSError where error.domain == NSCocoaErrorDomain &&
            (error.code == CocoaError.Code.fileReadNoSuchFile.rawValue || error.code == CocoaError.Code.fileNoSuchFile.rawValue) {
            return []
        } catch is DecodingError {
            throw HarnessError("Could not read " + url.lastPathComponent + " as a list of project commands.")
        }
    }

    func savedCommands(for project: URL) throws -> [SavedCommand] {
        let shared = try readCommands(repositoryCommandsFile(for: project))
        let ids = Set(shared.map(\.id))
        let names = Set(shared.map(\.name))
        let local = try readCommands(localCommandsFile(for: project))
            .filter { !ids.contains($0.id) && !names.contains($0.name) }
            .map { command in
                var local = command
                local.isLocal = true
                return local
            }
        return (shared + local).sorted { $0.name < $1.name }
    }

    func saveCommand(_ draft: SavedCommand, for project: URL, reserved: Set<String>) throws -> [SavedCommand] {
        let typed = draft.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let name = typed.hasPrefix("/") ? String(typed.dropFirst()) : typed
        guard name.range(of: SavedCommand.namePattern, options: .regularExpression) != nil else {
            throw HarnessError("Use a name starting with a letter, with up to 40 letters, numbers, or hyphens.")
        }
        let instructions = draft.instructions.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !instructions.isEmpty else { throw HarnessError("Enter instructions for this command.") }
        guard !reserved.contains(name),
              try !savedCommands(for: project).contains(where: { $0.id != draft.id && $0.name == name }) else {
            throw HarnessError("The command /" + name + " is already in use.")
        }
        let repoFile = repositoryCommandsFile(for: project)
        var shared = try readCommands(repoFile).filter { $0.id != draft.id }
        shared.append(SavedCommand(id: draft.id, name: name, instructions: instructions))
        try writeCommands(shared, to: repoFile)
        try removeLocalCommand(draft.id, for: project)
        return try savedCommands(for: project)
    }

    func removeCommand(_ id: UUID, from project: URL) throws -> [SavedCommand] {
        let repoFile = repositoryCommandsFile(for: project)
        let shared = try readCommands(repoFile)
        try removeLocalCommand(id, for: project)
        if shared.contains(where: { $0.id == id }) {
            try writeCommands(shared.filter { $0.id != id }, to: repoFile)
        }
        return try savedCommands(for: project)
    }

    private func removeLocalCommand(_ id: UUID, for project: URL) throws {
        let file = localCommandsFile(for: project)
        let local = try readCommands(file)
        if local.contains(where: { $0.id == id }) {
            try writeCommands(local.filter { $0.id != id }, to: file)
        }
    }

    private func writeCommands(_ commands: [SavedCommand], to file: URL) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        var data = try encoder.encode(commands.sorted { $0.name < $1.name })
        data.append(0x0a)
        try data.write(to: file, options: .atomic)
    }
}

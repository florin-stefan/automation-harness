import SwiftUI
import AppKit

@main
struct HarnessApp: App {
    var body: some Scene {
        Window("QA Harness", id: "workspace") { Workspace().frame(minWidth: 780, minHeight: 510) }
            .defaultSize(width: 920, height: 620)
    }
}

final class WorkspaceState: ObservableObject {
    @Published var project: URL?
    @Published var kind: ProjectKind?
    @Published var keySheet = false
    @Published var key = ""
    @Published var keyMessage = ""
    @Published var prompt = ""
    @Published var status = "Open a project to see its checks."
    @Published var log = ""
    @Published var busy = false
    @Published var evidence: URL?
    @Published var proposal: Proposal?
    @Published var history: [RunRecord] = []
    @Published var historyError: String?
    @Published var historySheet = false
    @Published var savedCommands: [SavedCommand] = []
    @Published var commandSettings = false
    @Published var commandError: String?
    @Published var commandBrowser = false
    @Published var commandIndex = 0
    @Published var closedCommand: String?
    @Published var reports: [URL] = []
}

struct Workspace: View {
    @StateObject private var state = WorkspaceState()
    @FocusState private var composerFocused: Bool
    @AppStorage("lastProject") private var lastProject = ""
    private let runner = Runner(resources: Bundle.main.resourceURL!,
        support: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("QA Harness"))

    private func refreshHistory(_ project: URL) {
        do {
            state.history = try runner.history(for: project)
            state.historyError = nil
        } catch {
            state.history = []
            state.historyError = error.localizedDescription
        }
    }

    private func refreshCommands(_ project: URL) {
        do {
            state.savedCommands = try runner.savedCommands(for: project)
            state.commandError = nil
        } catch {
            state.savedCommands = []
            state.commandError = error.localizedDescription
        }
    }

    private func manageCommands() {
        if let project = state.project { refreshCommands(project) }
        state.commandBrowser = false
        state.commandSettings = true
    }

    private func select(_ folder: URL) {
        do {
            let found = try ProjectKind.discover(folder)
            state.project = folder; state.kind = found; lastProject = folder.path
            refreshHistory(folder)
            refreshCommands(folder)
            state.commandBrowser = false; state.commandIndex = 0; state.prompt = ""
            state.status = "Ready"; state.log = ""; state.evidence = nil; state.reports = []
        } catch {
            state.project = nil; state.kind = nil; lastProject = ""; state.status = error.localizedDescription
            state.history = []; state.historyError = nil
            state.savedCommands = []; state.commandError = nil
            state.log = ""; state.evidence = nil; state.reports = []
        }
    }

    private func openFolder() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false; panel.canChooseDirectories = true; panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url { select(url) }
    }

    private func execute(_ chosen: String? = nil, approval: Proposal? = nil, request: String? = nil) {
        guard let project = state.project, let kind = state.kind, !state.busy else { return }
        state.busy = true; state.evidence = nil; state.reports = []; state.log = ""
        state.status = chosen == nil ? "Choosing a check…" : "Starting check…"
        Task { @MainActor in
            defer { state.busy = false }
            do {
                let actions: [String]
                if let approval {
                    guard approval.project == project else { throw HarnessError("The selected project changed.") }
                    try approval.save()
                    actions = [approval.filename]
                } else if let chosen { actions = [chosen] }
                else {
                    guard let saved = try Vault.read() else {
                        state.keyMessage = "Save your OpenAI API key, then run your request."; state.keySheet = true
                        throw HarnessError("An API key is needed for plain-language requests.")
                    }
                    actions = try await Router().choose(request ?? state.prompt, kind: kind, key: saved, project: project)
                    if actions.isEmpty {
                        state.status = "Inspecting the repository and drafting a test…"
                        state.proposal = try await Router().draft(request ?? state.prompt, project: project, kind: kind, key: saved)
                        state.status = "Review the proposed test."
                        return
                    }
                }
                var failures = 0
                var errors = 0
                for action in actions {
                    let title = kind.catalog(project)[action] ?? action
                    state.status = "Running · " + title
                    let engine = runner
                    let result = try await Task.detached { try engine.run(project: project, kind: kind, action: action, approvedSource: approval?.source) }.value
                    refreshHistory(project)
                    state.evidence = result.folder
                    state.log += title + "\n" + result.log + "\n"
                    let file = result.folder.appendingPathComponent(result.report)
                    if FileManager.default.fileExists(atPath: file.path) { state.reports.append(file) }
                    if result.status == 1 { failures += 1 }
                    if result.status != 0 && result.status != 1 { errors += 1 }
                }
                state.status = errors > 0 ? "Completed · \(failures) failed, \(errors) run errors" : failures == 0 ? "Passed · " + actions.compactMap { kind.catalog(project)[$0] }.joined(separator: ", ")
                    : "Failed · \(failures) of \(actions.count) checks"

            } catch { state.status = error.localizedDescription }
        }
    }

    private let accent = Color(red: 0.76, green: 0.93, blue: 0.56)
    private let canvas = Color(red: 0.067, green: 0.080, blue: 0.095)
    private let panel = Color(red: 0.102, green: 0.120, blue: 0.139)
    private let border = Color.white.opacity(0.10)

    private var input: String { state.prompt.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var builtInCommands: [CheckCommand] { state.kind?.commands(for: state.project) ?? [] }
    private var commands: [CheckCommand] {
        let reserved = Set(builtInCommands.map { $0.name.lowercased() })
        let custom = state.savedCommands.filter { !reserved.contains($0.name) }.map(\.command)
        return custom + builtInCommands
    }
    private var showingCommands: Bool { !state.busy && state.project != nil && (state.commandBrowser || (input.hasPrefix("/") && state.closedCommand != input)) }
    private var invocation: SlashInvocation? { SlashInvocation(input) }
    private var exactCommand: CheckCommand? {
        guard let invocation else { return nil }
        return commands.first(where: invocation.identifies)
    }
    private var matches: [CheckCommand] {
        if let invocation, !invocation.argument.isEmpty { return exactCommand.map { [$0] } ?? [] }
        return commands.filter { $0.matches(invocation?.name ?? "") }
    }
    private var canSubmit: Bool {
        if state.busy || state.project == nil { return false }
        if let invocation, !invocation.argument.isEmpty {
            return exactCommand?.instructions != nil
        }
        return showingCommands ? !matches.isEmpty : !input.isEmpty
    }

    private func submit() {
        if let exactCommand {
            run(exactCommand)
        } else if showingCommands, matches.indices.contains(state.commandIndex) {
            run(matches[state.commandIndex])
        } else if invocation == nil && !input.isEmpty {
            execute()
        }
    }

    private func run(_ command: CheckCommand) {
        let argument = invocation?.identifies(command) == true ? invocation?.argument ?? "" : ""
        state.commandBrowser = false
        if command.instructions != nil {
            guard let request = command.request(argument: argument) else {
                state.prompt = command.trigger + " "
                state.status = "Add an argument after " + command.trigger + "."
                composerFocused = true
                return
            }
            let commandLine = argument.isEmpty ? command.trigger : command.trigger + " " + argument
            state.prompt = commandLine
            state.closedCommand = commandLine
            execute(request: request)
        } else if argument.isEmpty {
            state.prompt = ""
            execute(command.id)
        }
    }

    private func stepCommand(_ offset: Int) -> KeyPress.Result {
        guard showingCommands, !matches.isEmpty else { return .ignored }
        state.commandIndex = (state.commandIndex + offset + matches.count) % matches.count
        return .handled
    }

    private func openExample() {
        state.busy = true
        state.status = "Preparing the example…"
        let engine = runner
        Task { @MainActor in
            defer { state.busy = false }
            do { select(try await Task.detached { try engine.runtime().appendingPathComponent("Example") }.value) }
            catch { state.status = error.localizedDescription }
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            Image(systemName: "checkmark.seal.fill").font(.title2).foregroundStyle(accent)
                .accessibilityHidden(true)
            Text("QA Harness").font(.system(size: 15, weight: .semibold))
            Spacer()
            Button(action: openFolder) { Label("Open project", systemImage: "folder") }
                .keyboardShortcut("o")
            Button {
                if let project = state.project { refreshHistory(project); state.historySheet = true }
            } label: { Label("History", systemImage: "clock.arrow.circlepath") }
                .disabled(state.project == nil)
            Menu {
                Button("Project commands…", action: manageCommands).disabled(state.project == nil)
                Button("Open profile example", action: openExample)
                Button("OpenAI API key…") { state.keyMessage = ""; state.keySheet = true }
            } label: { Image(systemName: "gearshape").accessibilityLabel("Settings") }
            .fixedSize()
        }
        .buttonStyle(.bordered)
        .controlSize(.regular)
        .disabled(state.busy)
        .padding(.horizontal, 26).padding(.vertical, 14)
        .background(panel)
        .overlay(alignment: .bottom) { Divider() }
    }

    private var commandPicker: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Commands").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                Spacer()
                Button(action: manageCommands) { Label("Project commands…", systemImage: "plus") }
                    .buttonStyle(.plain).foregroundStyle(accent)
            }.padding(.horizontal, 12).padding(.top, 10)
            if matches.isEmpty {
                Text("No matching command").foregroundStyle(.secondary).padding(12)
            } else {
                ScrollViewReader { scroll in
                    ScrollView {
                        VStack(spacing: 2) {
                            ForEach(Array(matches.enumerated()), id: \.element.id) { index, command in
                                Button { run(command) } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: command.icon).foregroundStyle(accent).frame(width: 22)
                                        VStack(alignment: .leading, spacing: 3) {
                                            HStack {
                                                Text(command.title).fontWeight(.semibold)
                                                Text(command.trigger + (command.requiresArgument ? " <argument>" : "")).font(.system(.caption, design: .monospaced)).foregroundStyle(accent)
                                            }
                                            Text(command.detail).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                                        }
                                        Spacer()
                                        if index == state.commandIndex { Image(systemName: "return").foregroundStyle(.secondary) }
                                    }
                                    .padding(.horizontal, 12).padding(.vertical, 7)
                                    .background(index == state.commandIndex ? Color.white.opacity(0.08) : Color.clear,
                                                in: RoundedRectangle(cornerRadius: 8))
                                    .contentShape(Rectangle())
                                }.buttonStyle(.plain).id(index)
                            }
                        }.padding(.horizontal, 6)
                    }.frame(height: min(218, CGFloat(matches.count) * 48))
                    .onChange(of: state.commandIndex) { _, index in scroll.scrollTo(index) }
                }
            }
        }.padding(.bottom, 7)
            .background(panel, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(border) }
    }

    private var composer: some View {
        VStack(spacing: 8) {
            if showingCommands { commandPicker }
            VStack(alignment: .leading, spacing: 9) {
                TextField("Describe a check or type /", text: $state.prompt, axis: .vertical)
                    .textFieldStyle(.plain).font(.system(size: 16)).lineLimit(2...4)
                    .focused($composerFocused)
                    .disabled(state.busy || state.project == nil)
                    .onKeyPress(.upArrow) { stepCommand(-1) }
                    .onKeyPress(.downArrow) { stepCommand(1) }
                    .onKeyPress(.escape) {
                        guard showingCommands else { return .ignored }
                        state.commandBrowser = false
                        if input.hasPrefix("/") { state.prompt = "" }
                        return .handled
                    }
                    .onKeyPress(keys: [.return], phases: .down) { key in
                        guard !key.modifiers.contains(.shift), !state.busy else { return .ignored }
                        guard canSubmit else { return .handled }
                        submit()
                        return .handled
                    }
                    .onChange(of: state.prompt) { _, value in
                        state.commandIndex = 0
                        state.commandBrowser = false
                        if value != state.closedCommand { state.closedCommand = nil }
                    }
                HStack {
                    Button {
                        if showingCommands {
                            state.commandBrowser = false
                            if input.hasPrefix("/") { state.prompt = "" }
                        } else { state.commandBrowser = true }
                        state.commandIndex = 0
                        composerFocused = true
                    } label: { Label("Commands", systemImage: "slash.circle") }
                    .disabled(state.busy || state.project == nil)
                    Spacer()
                    Button { submit() } label: { Label("Run", systemImage: "arrow.right") }
                        .buttonStyle(.borderedProminent).tint(accent).foregroundStyle(canvas)
                        .disabled(!canSubmit)
                }.buttonStyle(.bordered)
            }.padding(13)
                .background(panel, in: RoundedRectangle(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(composerFocused ? accent.opacity(0.52) : border) }
        }
    }

    private var reportActions: some View {
        HStack {
            if state.reports.count == 1, let report = state.reports.first {
                Button("Open report") { NSWorkspace.shared.open(report) }
            } else if state.reports.count > 1 {
                Menu("Reports") { ForEach(Array(state.reports.enumerated()), id: \.offset) { index, url in
                    Button("Report " + String(index + 1)) { NSWorkspace.shared.open(url) }
                } }
            }
            if let evidence = state.evidence { Button("Show run files") { NSWorkspace.shared.open(evidence) } }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(state.project?.lastPathComponent ?? "Open a project")
                        .font(.system(size: 32, weight: .semibold))
                    if let project = state.project {
                        Text(project.path).font(.system(.caption, design: .monospaced))
                            .foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                    }
                    if case .package(let package) = state.kind, let start = package.start {
                        Text(package.manager + " run " + start).font(.system(.caption, design: .monospaced)).foregroundStyle(accent)
                            .help(package.startBody)
                    }
                }
                if state.project == nil {
                    Text(state.status).foregroundStyle(.secondary).textSelection(.enabled)
                    Button("Open profile example", action: openExample).disabled(state.busy)
                    Spacer()
                } else {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 8) {
                            if state.busy { ProgressView().controlSize(.small) }
                            else if state.status.hasPrefix("Passed") { Image(systemName: "checkmark.circle.fill").foregroundStyle(accent) }
                            else if state.status.hasPrefix("Failed") { Image(systemName: "xmark.circle.fill").foregroundStyle(.orange) }
                            Text(state.status).font(.headline).textSelection(.enabled)
                        }
                        ScrollView {
                            Text(state.log).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        reportActions
                    }.frame(minHeight: 64, maxHeight: .infinity)
                }
                composer
            }.padding(.horizontal, 26).padding(.vertical, 20)
                .frame(maxWidth: 1020).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(canvas)
        .preferredColorScheme(.dark)
        .tint(accent)
        .onAppear { if !lastProject.isEmpty { select(URL(fileURLWithPath: lastProject)) } }
        .sheet(isPresented: $state.commandSettings) {
            if let project = state.project {
                CommandEditor(
                    project: project,
                    commands: $state.savedCommands,
                    loadError: state.commandError,
                    save: { draft in
                        let reserved = Set(builtInCommands.map { $0.name.lowercased() })
                        state.savedCommands = try runner.saveCommand(draft, for: project, reserved: reserved)
                    },
                    remove: { id in state.savedCommands = try runner.removeCommand(id, from: project) }
                )
            }
        }
        .sheet(isPresented: $state.historySheet) {
            if let project = state.project, let kind = state.kind {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Run history").font(.title2.bold())
                    Text(project.path).font(.caption).textSelection(.enabled)
                    if let error = state.historyError {
                        Text("Could not load run history. " + error)
                        Spacer()
                    } else if state.history.isEmpty {
                        Text("Recorded runs will appear here.").foregroundStyle(.secondary)
                        Spacer()
                    } else {
                        let checks = kind.catalog(project)
                        List(state.history) { record in
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(record.title).font(.headline)
                                    Text(record.startedAt.formatted(date: .abbreviated, time: .shortened))
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text(record.outcome.rawValue)
                                let file = runner.evidence(for: record, project: project)
                                let log = file.lastPathComponent == "runner.log"
                                Button(log ? "Open log" : "Open report") { NSWorkspace.shared.open(file) }
                                    .disabled(!FileManager.default.fileExists(atPath: file.path))
                                if record.outcome != .passed {
                                    Button("Rerun") {
                                        state.historySheet = false
                                        execute(record.action)
                                    }
                                    .disabled(checks[record.action] == nil)
                                    .help(checks[record.action] == nil ? "This check is no longer available." : "Run this check against the current checkout.")
                                }
                            }.buttonStyle(.bordered)
                        }
                    }
                    HStack {
                        Spacer()
                        Button("Done") { state.historySheet = false }.keyboardShortcut(.cancelAction)
                    }
                }.padding(20).frame(width: 720, height: 460)
            }
        }
        .sheet(item: $state.proposal, onDismiss: {
            if state.status == "Review the proposed test." { state.status = "Proposal discarded." }
        }) { draft in
            VStack(alignment: .leading, spacing: 12) {
                Text("Review proposed test").font(.title2.bold())
                Text(draft.project.path).font(.caption).textSelection(.enabled)
                if let setup = draft.setup { Text(setup).font(.callout).textSelection(.enabled) }
                Text("Inspected " + draft.files.joined(separator: ", ")).font(.caption).foregroundStyle(.secondary)
                Divider()
                ScrollView([.vertical,.horizontal]) {
                    Text(draft.diff).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                HStack {
                    Spacer()
                    Button("Discard") { state.proposal = nil }
                    Button("Approve and run") {
                        state.proposal = nil
                        execute(approval: draft)
                    }.buttonStyle(.borderedProminent)
                }
            }.padding(20).frame(width: 720, height: 470)
        }
        .sheet(isPresented: $state.keySheet, onDismiss: { state.key = "" }) {
            VStack(alignment: .leading, spacing: 14) {
                Text("OpenAI API key").font(.title2.bold())
                Text("Your key is stored in macOS Keychain. Plain-language requests send your question and check names to OpenAI. To draft a missing check, the app also sends selected UI and test fragments with their relative file paths.")
                SecureField("Enter or replace key", text: $state.key).textFieldStyle(.roundedBorder)
                if !state.keyMessage.isEmpty { Text(state.keyMessage).font(.callout) }
                HStack {
                    Button("Remove key") {
                        do { try Vault.remove(); state.key = ""; state.keyMessage = "Key removed." }
                        catch { state.keyMessage = error.localizedDescription }
                    }
                    Spacer(); Button("Close") { state.keySheet = false }
                    Button("Save key") {
                        do { try Vault.save(state.key.trimmingCharacters(in: .whitespacesAndNewlines)); state.keySheet = false; state.status = "API key saved." }
                        catch { state.keyMessage = error.localizedDescription }
                    }.disabled(state.key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }.padding(24).frame(width: 420)
        }
    }
}

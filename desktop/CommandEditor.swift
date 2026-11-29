import SwiftUI

struct CommandEditor: View {
    let project: URL
    @Binding var commands: [SavedCommand]
    let loadError: String?
    let save: (SavedCommand) throws -> Void
    let remove: (UUID) throws -> Void

    @Environment(\.dismiss) private var dismiss
    @StateObject private var state = EditorState()

    private final class EditorState: ObservableObject {
        @Published var draft = SavedCommand(name: "", instructions: "")
        @Published var error: String?
        @Published var confirmRemoval = false
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 5) {
                Text("Project commands").font(.title2.bold())
                Text(project.path).font(.caption.monospaced()).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.middle)
            }
            HStack(alignment: .top, spacing: 18) {
                VStack(alignment: .leading, spacing: 8) {
                    Button("New command", systemImage: "plus") {
                        state.draft = SavedCommand(name: "", instructions: "")
                        state.error = nil
                    }
                    List(commands) { command in
                        Button {
                            state.draft = command
                            state.error = nil
                        } label: {
                            HStack {
                                Text("/" + command.name)
                                if command.isLocal { Text("Local").font(.caption).foregroundStyle(.secondary) }
                            }
                        }.buttonStyle(.borderless)
                    }
                }.frame(width: 170)
                VStack(alignment: .leading, spacing: 8) {
                    Text("Name").font(.headline)
                    TextField("checkout", text: $state.draft.name)
                        .textFieldStyle(.roundedBorder)
                        .accessibilityLabel("Command name")
                    Text("Instructions").font(.headline)
                    TextEditor(text: $state.draft.instructions)
                        .font(.body)
                        .scrollContentBackground(.hidden)
                        .padding(6)
                        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 7))
                        .overlay { RoundedRectangle(cornerRadius: 7).strokeBorder(.secondary.opacity(0.30)) }
                        .accessibilityLabel("Command instructions")
                    Text("Use {{args}} to insert the text after the command, such as guest in /checkout guest.")
                        .font(.caption).foregroundStyle(.secondary)
                    Text("Commit " + SavedCommand.filename + " to share these commands.")
                        .font(.caption).foregroundStyle(.secondary)
                    if let error = loadError ?? state.error {
                        Text(error).font(.callout).foregroundStyle(.orange).textSelection(.enabled)
                    }
                }
            }
            HStack {
                if commands.contains(where: { $0.id == state.draft.id }) {
                    Button("Delete…", role: .destructive) { state.confirmRemoval = true }
                }
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
                Button(state.draft.isLocal ? "Share in repo" : "Save to repo") {
                    do {
                        try save(state.draft)
                        if let saved = commands.first(where: { $0.id == state.draft.id }) { state.draft = saved }
                        dismiss()
                    } catch { state.error = error.localizedDescription }
                }
                .buttonStyle(.borderedProminent)
                .disabled(loadError != nil || state.draft.name.isEmpty || state.draft.instructions.isEmpty)
            }
        }
        .padding(22).frame(width: 650, height: 410)
        .confirmationDialog("Delete /" + state.draft.name + "?", isPresented: $state.confirmRemoval, titleVisibility: .visible) {
            Button("Delete command", role: .destructive) {
                do {
                    try remove(state.draft.id)
                    state.draft = SavedCommand(name: "", instructions: "")
                    state.error = nil
                } catch { state.error = error.localizedDescription }
            }
        }
    }
}

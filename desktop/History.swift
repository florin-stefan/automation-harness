import Foundation
import CryptoKit

struct RunRecord: Codable, Identifiable {
    enum Outcome: String, Codable {
        case passed = "Passed"
        case failed = "Failed"
        case error = "Run error"
    }

    let id: UUID
    let action: String
    let title: String
    let startedAt: Date
    let outcome: Outcome
    let report: String
}

extension Runner {
    func projectRuns(_ project: URL) -> URL {
        let path = project.standardizedFileURL.resolvingSymlinksInPath().path
        let key = SHA256.hash(data: Data(path.utf8)).map { String(format: "%02x", $0) }.joined()
        return support.appendingPathComponent("History").appendingPathComponent(key)
    }

    func history(for project: URL) throws -> [RunRecord] {
        let folder = projectRuns(project)
        guard fm.fileExists(atPath: folder.path) else { return [] }
        return try fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .compactMap { directory -> RunRecord? in
                guard let id = UUID(uuidString: directory.lastPathComponent),
                      let data = try? Data(contentsOf: directory.appendingPathComponent("run.json")),
                      let entry = try? JSONDecoder().decode(RunRecord.self, from: data),
                      entry.id == id else { return nil }
                return entry
            }
            .sorted { $0.startedAt > $1.startedAt }
    }

    func evidence(for record: RunRecord, project: URL) -> URL {
        let folder = projectRuns(project).appendingPathComponent(record.id.uuidString)
        let report = folder.appendingPathComponent(record.report)
        if fm.fileExists(atPath: report.path) { return report }
        if fm.fileExists(atPath: folder.appendingPathComponent("report.json").path) {
            return folder.appendingPathComponent("report.json")
        }
        return folder.appendingPathComponent("runner.log")
    }
}
